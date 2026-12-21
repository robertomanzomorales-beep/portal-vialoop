"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireUser } from "@/lib/auth";
import { reconcilePlanSales } from "@/lib/subscription-sales";
import { InvalidRenewalPayment } from "@/lib/renewal-lifecycle";
import type { Prisma } from "@/generated/prisma/client";
import { CycleConflict, syncSubscriptionCycle } from "@/lib/subscription-renewals";

type SubscriptionStatus =
  | "ACTIVE"
  | "PENDING"
  | "SUSPENDED"
  | "CANCELLED"
  | "EXPIRED";

type BillingCycle =
  | "MONTHLY"
  | "SEMIANNUAL"
  | "ANNUAL";

const allowedStatuses: SubscriptionStatus[] = [
  "ACTIVE",
  "PENDING",
  "SUSPENDED",
  "CANCELLED",
  "EXPIRED",
];

const allowedBillingCycles: BillingCycle[] = [
  "MONTHLY",
  "SEMIANNUAL",
  "ANNUAL",
];

function getRequiredString(
  formData: FormData,
  field: string,
  label: string,
) {
  const value = formData.get(field);

  if (
    typeof value !== "string" ||
    value.trim().length === 0
  ) {
    throw new Error(`${label} es obligatorio.`);
  }

  return value.trim();
}

function getOptionalString(
  formData: FormData,
  field: string,
) {
  const value = formData.get(field);

  if (typeof value !== "string") {
    return null;
  }

  const normalizedValue = value.trim();

  return normalizedValue.length > 0
    ? normalizedValue
    : null;
}

function parseAmount(
  formData: FormData,
  field: string,
  label: string,
) {
  const rawValue = getRequiredString(
    formData,
    field,
    label,
  )
    .replace(/\s/g, "")
    .replace(/\./g, "")
    .replace(",", ".")
    .replace(/[^0-9.-]/g, "");

  const value = Number(rawValue);

  if (
    !Number.isFinite(value) ||
    value <= 0
  ) {
    throw new Error(
      `${label} debe ser un monto mayor que cero.`,
    );
  }

  return Math.round(value);
}

function parseNonNegativeInteger(
  formData: FormData,
  field: string,
  label: string,
) {
  const rawValue = getRequiredString(
    formData,
    field,
    label,
  );

  const value = Number(rawValue);

  if (
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new Error(
      `${label} debe ser un número entero igual o mayor que cero.`,
    );
  }

  return value;
}

function parseRequiredDate(
  formData: FormData,
  field: string,
  label: string,
) {
  const value = getRequiredString(
    formData,
    field,
    label,
  );

  const date = new Date(
    `${value}T12:00:00.000Z`,
  );

  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(
      `${label} no es una fecha válida.`,
    );
  }

  return date;
}

function parseOptionalDate(
  formData: FormData,
  field: string,
) {
  const value = getOptionalString(
    formData,
    field,
  );

  if (!value) {
    return null;
  }

  const date = new Date(
    `${value}T12:00:00.000Z`,
  );

  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(
      "Una de las fechas ingresadas no es válida.",
    );
  }

  return date;
}

function getStatus(
  formData: FormData,
): SubscriptionStatus {
  const value = getRequiredString(
    formData,
    "status",
    "El estado",
  );

  if (
    !allowedStatuses.includes(
      value as SubscriptionStatus,
    )
  ) {
    throw new Error(
      "El estado seleccionado no es válido.",
    );
  }

  return value as SubscriptionStatus;
}

function getBillingCycle(
  formData: FormData,
): BillingCycle {
  const value = getRequiredString(
    formData,
    "billingCycle",
    "El ciclo de cobro",
  );

  if (
    !allowedBillingCycles.includes(
      value as BillingCycle,
    )
  ) {
    throw new Error(
      "El ciclo de cobro seleccionado no es válido.",
    );
  }

  return value as BillingCycle;
}

function validateDates({
  startsAt,
  renewsAt,
  endsAt,
}: {
  startsAt: Date;
  renewsAt: Date | null;
  endsAt: Date | null;
}) {
  if (
    renewsAt &&
    renewsAt < startsAt
  ) {
    throw new Error(
      "La próxima renovación no puede ser anterior al inicio de la suscripción.",
    );
  }

  if (
    endsAt &&
    endsAt < startsAt
  ) {
    throw new Error(
      "La fecha de término no puede ser anterior al inicio de la suscripción.",
    );
  }

  if (
    renewsAt &&
    endsAt &&
    renewsAt > endsAt
  ) {
    throw new Error(
      "La próxima renovación no puede ser posterior a la fecha de término.",
    );
  }
}

function getStatusLabel(
  status: string,
) {
  const labels: Record<string, string> = {
    ACTIVE: "Activa",
    PENDING: "Pendiente",
    SUSPENDED: "Suspendida",
    CANCELLED: "Cancelada",
    EXPIRED: "Vencida",
  };

  return labels[status] ?? status;
}

function getBillingCycleLabel(
  cycle: string,
) {
  const labels: Record<string, string> = {
    MONTHLY: "Mensual",
    SEMIANNUAL: "Semestral",
    ANNUAL: "Anual",
  };

  return labels[cycle] ?? cycle;
}

async function validateRelations({
  clientId,
  projectId,
  planId,
  requireActivePlan,
}: {
  clientId: string;
  projectId: string | null;
  planId: string;
  requireActivePlan: boolean;
}) {
  const [client, project, plan] =
    await Promise.all([
      prisma.client.findUnique({
        where: {
          id: clientId,
        },
        select: {
          id: true,
          businessName: true,
        },
      }),

      projectId
        ? prisma.project.findUnique({
            where: {
              id: projectId,
            },
            select: {
              id: true,
              clientId: true,
              name: true,
              domain: true,
            },
          })
        : Promise.resolve(null),

      prisma.plan.findUnique({
        where: {
          id: planId,
        },
        select: {
          id: true,
          name: true,
          active: true,
        },
      }),
    ]);

  if (!client) {
    throw new Error(
      "El cliente seleccionado no existe.",
    );
  }

  if (!plan) {
    throw new Error(
      "El plan seleccionado no existe.",
    );
  }

  if (
    requireActivePlan &&
    !plan.active
  ) {
    throw new Error(
      "El plan seleccionado está inactivo y no puede utilizarse en una nueva suscripción.",
    );
  }

  if (projectId && !project) throw new Error("No se encontró el proyecto seleccionado.");

  if (
    project &&
    project.clientId !== client.id
  ) {
    throw new Error(
      "El proyecto seleccionado no pertenece al cliente indicado.",
    );
  }

  return {
    client,
    project,
    plan,
  };
}

async function preventDuplicateSubscription(
  tx: Prisma.TransactionClient,
  clientId: string,
  projectId: string | null,
  planId: string,
  subscriptionId?: string,
) {
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId} FOR UPDATE`;
  const duplicate = await tx.subscription.findFirst({
    where: {
      id: subscriptionId ? { not: subscriptionId } : undefined,
      clientId, projectId, planId,
      status: { in: ["ACTIVE", "PENDING", "SUSPENDED"] },
    },
    select: { id: true },
  });
  if (duplicate) throw new CycleConflict("duplicada");
}

function handleCycleError(error: unknown, url: string): never {
  if (error instanceof CycleConflict) {
    redirect(`${url}?error=${encodeURIComponent(error.message)}`);
  }
  throw error;
}

export async function createSubscription(
  formData: FormData,
) {
  const user = await requireUser();
  const clientId = getRequiredString(
    formData,
    "clientId",
    "El cliente",
  );

  const projectId = getOptionalString(
    formData,
    "projectId",
  );

  const planId = getRequiredString(
    formData,
    "planId",
    "El plan",
  );

  const status = getStatus(formData);

  const billingCycle =
    getBillingCycle(formData);

  const agreedPrice = parseAmount(
    formData,
    "agreedPrice",
    "El precio acordado",
  );

  const requestsUsed =
    parseNonNegativeInteger(
      formData,
      "requestsUsed",
      "Las solicitudes utilizadas",
    );

  const startsAt = parseRequiredDate(
    formData,
    "startsAt",
    "La fecha de inicio",
  );

  const renewsAt = parseOptionalDate(formData, "renewsAt") ?? (status === "ACTIVE" ? startsAt : null);

  const endsAt = parseOptionalDate(
    formData,
    "endsAt",
  );

  const notes = getOptionalString(
    formData,
    "notes",
  );

  validateDates({
    startsAt,
    renewsAt,
    endsAt,
  });

  const {
    client,
    project,
    plan,
  } = await validateRelations({
    clientId,
    projectId,
    planId,
    requireActivePlan: true,
  });

  const subscription =
    await prisma.$transaction(
      async (transaction) => {
        await preventDuplicateSubscription(transaction, clientId, projectId, planId);
        const createdSubscription =
          await transaction.subscription.create({
            data: {
              clientId,
              projectId,
              planId,
              status,
              billingCycle,
              agreedPrice,
              requestsUsed,
              startsAt,
              renewsAt,
              endsAt,
              notes,
            },
          });

        await transaction.activityLog.create({
          data: {
            clientId,
            projectId,
            userId: user.id,
            action: "SUBSCRIPTION_CREATED",
            entityType: "Subscription",
            entityId:
              createdSubscription.id,
            description: `Se creó la suscripción de ${client.businessName} al plan ${plan.name}.`,
            metadata: {
              clientId,
              projectId,
              planId,
              status,
              billingCycle,
              agreedPrice,
              requestsUsed,
              startsAt:
                startsAt.toISOString(),
              renewsAt:
                renewsAt?.toISOString() ??
                null,
              endsAt:
                endsAt?.toISOString() ??
                null,
              project:
                project?.domain ??
                project?.name ??
                null,
            },
          },
        });

        await syncSubscriptionCycle(transaction, createdSubscription.id, { userId: user.id });
        return createdSubscription;
      },
    ).catch((error: unknown) => {
      if (error instanceof CycleConflict && error.message === "duplicada") {
        redirect(`/suscripciones/nuevo?error=duplicada&plan=${encodeURIComponent(planId)}&cliente=${encodeURIComponent(clientId)}`);
      }
      throw error;
    });

  revalidatePath("/");
  revalidatePath("/planes");
  revalidatePath("/renovaciones");
  revalidatePath("/suscripciones");
  revalidatePath(
    `/clientes/${clientId}`,
  );

  redirect(
    `/suscripciones/${subscription.id}/editar?resultado=creada`,
  );
}

export async function updateSubscription(
  subscriptionId: string,
  formData: FormData,
) {
  const user = await requireUser();
  const existingSubscription =
    await prisma.subscription.findUnique({
      where: {
        id: subscriptionId,
      },
      include: {
        client: true,
        project: true,
        plan: true,
      },
    });

  if (!existingSubscription) {
    throw new Error(
      "La suscripción seleccionada no existe.",
    );
  }

  const clientId = getRequiredString(
    formData,
    "clientId",
    "El cliente",
  );

  const projectId = getOptionalString(
    formData,
    "projectId",
  );

  const planId = getRequiredString(
    formData,
    "planId",
    "El plan",
  );

  const status = getStatus(formData);

  const billingCycle =
    getBillingCycle(formData);

  const agreedPrice = parseAmount(
    formData,
    "agreedPrice",
    "El precio acordado",
  );

  const requestsUsed =
    parseNonNegativeInteger(
      formData,
      "requestsUsed",
      "Las solicitudes utilizadas",
    );

  const startsAt = parseRequiredDate(
    formData,
    "startsAt",
    "La fecha de inicio",
  );

  const renewsAt = parseOptionalDate(
    formData,
    "renewsAt",
  );

  const endsAt = parseOptionalDate(
    formData,
    "endsAt",
  );

  const notes = getOptionalString(
    formData,
    "notes",
  );

  validateDates({
    startsAt,
    renewsAt,
    endsAt,
  });

  const {
    client,
    project,
    plan,
  } = await validateRelations({
    clientId,
    projectId,
    planId,
    requireActivePlan: false,
  });

  if (status === "ACTIVE" && !renewsAt && (existingSubscription.renewsAt || existingSubscription.status !== "ACTIVE")) {
    redirect(`/suscripciones/${subscriptionId}/editar?error=sin-fecha`);
  }
  const version = getOptionalString(formData, "version");
  if (version && version !== existingSubscription.updatedAt.toISOString()) {
    redirect(`/suscripciones/${subscriptionId}/editar?error=desactualizada`);
  }

  const changes: string[] = [];
  if (renewsAt?.getTime() !== existingSubscription.renewsAt?.getTime()) {
    changes.push("Vencimiento actualizado");
  }

  if (
    existingSubscription.clientId !==
    clientId
  ) {
    changes.push(
      `Cliente: ${existingSubscription.client.businessName} → ${client.businessName}`,
    );
  }

  if (
    existingSubscription.projectId !==
    projectId
  ) {
    changes.push(
      `Proyecto: ${
        existingSubscription.project
          ?.domain ??
        existingSubscription.project
          ?.name ??
        "Sin proyecto"
      } → ${
        project?.domain ??
        project?.name ??
        "Sin proyecto"
      }`,
    );
  }

  if (
    existingSubscription.planId !==
    planId
  ) {
    changes.push(
      `Plan: ${existingSubscription.plan.name} → ${plan.name}`,
    );
  }

  if (
    existingSubscription.status !==
    status
  ) {
    changes.push(
      `Estado: ${getStatusLabel(
        existingSubscription.status,
      )} → ${getStatusLabel(status)}`,
    );
  }

  if (
    existingSubscription.billingCycle !==
    billingCycle
  ) {
    changes.push(
      `Ciclo: ${getBillingCycleLabel(
        existingSubscription.billingCycle,
      )} → ${getBillingCycleLabel(
        billingCycle,
      )}`,
    );
  }

  if (
    Number(
      existingSubscription.agreedPrice,
    ) !== agreedPrice
  ) {
    changes.push(
      "Precio acordado actualizado",
    );
  }

  if (
    existingSubscription.requestsUsed !==
    requestsUsed
  ) {
    changes.push(
      "Solicitudes utilizadas actualizadas",
    );
  }

  if (
    existingSubscription.notes !== notes
  ) {
    changes.push(
      "Notas internas actualizadas",
    );
  }

  await prisma.$transaction(
    async (transaction) => {
      await preventDuplicateSubscription(transaction, clientId, projectId, planId, subscriptionId);
      const updated = await transaction.subscription.updateMany({
        where: { id: subscriptionId, updatedAt: existingSubscription.updatedAt },
        data: {
          clientId,
          projectId,
          planId,
          status,
          billingCycle,
          agreedPrice,
          requestsUsed,
          startsAt,
          renewsAt,
          endsAt,
          notes,
        },
      });

      if (!updated.count) throw new CycleConflict("desactualizada");
      await syncSubscriptionCycle(transaction, subscriptionId, {
        previous: existingSubscription,
        userId: user.id,
      });

      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId,
          projectId,
          action: "SUBSCRIPTION_UPDATED",
          entityType: "Subscription",
          entityId: subscriptionId,
          description:
            changes.length > 0
              ? changes.join(". ")
              : "La suscripción fue guardada sin cambios.",
          metadata: {
            clientId,
            projectId,
            planId,
            status,
            billingCycle,
            agreedPrice,
            requestsUsed,
            startsAt:
              startsAt.toISOString(),
            renewsAt:
              renewsAt?.toISOString() ??
              null,
            endsAt:
              endsAt?.toISOString() ??
              null,
          },
        },
      });
    },
  ).catch((error: unknown) => handleCycleError(error, `/suscripciones/${subscriptionId}/editar`));

  revalidatePath("/");
  revalidatePath("/planes");
  revalidatePath("/renovaciones");
  revalidatePath("/suscripciones");
  revalidatePath(
    `/suscripciones/${subscriptionId}/editar`,
  );
  revalidatePath(
    `/clientes/${clientId}`,
  );

  if (
    existingSubscription.clientId !==
    clientId
  ) {
    revalidatePath(
      `/clientes/${existingSubscription.clientId}`,
    );
  }

  redirect(
    `/suscripciones/${subscriptionId}/editar?resultado=actualizada`,
  );
}

export async function createRenewalFromSubscription(
  subscriptionId: string,
  formData: FormData,
) {
  const user = await requireUser();
  const path = `/suscripciones/${subscriptionId}/editar`;
  if (formData.get("confirmation") !== "on") {
    throw new Error("Debes confirmar la creación de la renovación.");
  }

  const dueDate = parseRequiredDate(formData, "dueDate", "La fecha de vencimiento");
  const netAmount = parseAmount(formData, "netAmount", "El monto neto");
  const renewal = await prisma.$transaction((tx) =>
    syncSubscriptionCycle(tx, subscriptionId, { manual: { dueDate, netAmount }, userId: user.id }),
  ).catch((error: unknown) => handleCycleError(error, path));
  if (!renewal) redirect(`${path}?error=renovacion-duplicada`);

  revalidatePath("/");
  revalidatePath("/renovaciones");
  revalidatePath("/suscripciones");
  revalidatePath(path);
  revalidatePath(`/clientes/${renewal.clientId}`);
  redirect(`${path}?resultado=renovacion-creada&renovacion=${renewal.id}`);
}

export async function linkPreviousSales(id: string, form: FormData) {
  const user = await requireAdmin();
  const path = `/suscripciones/${id}/editar`;
  const selected = form.getAll("paidSale").map(String);
  const close = form.get("closeContract") === "yes";
  const version = String(form.get("version") ?? "");
  if (!selected.length && !close) redirect(`${path}?error=seleccion#pagos`);

  let clientId: string;
  try {
    clientId = await prisma.$transaction(tx =>
      reconcilePlanSales(tx, id, user.id, version, selected, close),
    );
  } catch (error) {
    if (!(error instanceof InvalidRenewalPayment)) {
      console.error("Error de conciliación de ventas del plan", { id, type: error instanceof Error ? error.name : "unknown" });
    }
    redirect(`${path}?error=conciliacion#pagos`);
  }
  for (const url of ["/", "/ventas", "/pagos", "/suscripciones", "/renovaciones", "/clientes", `/clientes/${clientId}`, path]) {
    revalidatePath(url);
  }
  redirect(`${path}?resultado=${close ? "finalizado" : "vinculadas"}#pagos`);
}
