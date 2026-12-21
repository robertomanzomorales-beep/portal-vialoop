"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/mail";
import {
  confirmRenewalPayment,
  InvalidRenewalPayment,
  lockRenewal,
  salePaymentForRenewalWhere,
} from "@/lib/renewal-lifecycle";
import { sendQueuedConfirmation, validConfirmationRecipient } from "@/lib/renewal-confirmation-email";
import { buildRenewalNoticeEmail } from "@/lib/renewal-notice-email";

type ReminderType =
  | "FIRST_NOTICE"
  | "SECOND_NOTICE"
  | "FINAL_NOTICE"
  | "OVERDUE_NOTICE"
  | "MANUAL";

const allowedReminderTypes: ReminderType[] = [
  "FIRST_NOTICE",
  "SECOND_NOTICE",
  "FINAL_NOTICE",
  "OVERDUE_NOTICE",
  "MANUAL",
];

function getRequiredString(
  formData: FormData,
  field: string,
  label: string,
) {
  const value =
    formData.get(field);

  if (
    typeof value !== "string" ||
    value.trim().length === 0
  ) {
    throw new Error(
      `${label} es obligatorio.`,
    );
  }

  return value.trim();
}

function getReminderType(
  formData: FormData,
): ReminderType {
  const value =
    getRequiredString(
      formData,
      "reminderType",
      "El tipo de recordatorio",
    );

  if (
    !allowedReminderTypes.includes(
      value as ReminderType,
    )
  ) {
    throw new Error(
      "El tipo de recordatorio no es válido.",
    );
  }

  return value as ReminderType;
}

function appendNote(
  currentNotes: string | null,
  newNote: string,
) {
  return [
    currentNotes,
    newNote,
  ]
    .filter(Boolean)
    .join("\n");
}

function formatDate(
  date: Date,
) {
  return new Intl.DateTimeFormat(
    "es-CL",
    {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function getChileDateKey(
  date = new Date(),
) {
  return new Intl.DateTimeFormat(
    "en-CA",
    {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function getReminderLabel(
  type: ReminderType,
) {
  const labels: Record<
    ReminderType,
    string
  > = {
    FIRST_NOTICE:
      "Primer aviso",

    SECOND_NOTICE:
      "Segundo recordatorio",

    FINAL_NOTICE:
      "Recordatorio final",

    OVERDUE_NOTICE:
      "Seguimiento de servicio vencido",

    MANUAL:
      "Aviso manual",
  };

  return labels[type];
}

function getSentOnDate(
  date: Date,
) {
  const dateKey =
    getChileDateKey(date);

  return new Date(
    `${dateKey}T12:00:00.000Z`,
  );
}

function getReturnPath(
  formData: FormData,
  result: string,
) {
  const value = formData.get("returnTo");
  const fallback = "/renovaciones";
  const requested =
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//")
      ? value
      : fallback;
  const [path, hash] = requested.split("#", 2);
  const separator = path.includes("?") ? "&" : "?";

  return `${path}${separator}resultado=${encodeURIComponent(result)}${
    hash ? `#${hash}` : ""
  }`;
}

function getRenewalServiceLabel(type: string) {
  const labels: Record<string, string> = {
    DOMAIN: "Dominio",
    HOSTING: "Hosting",
    EMAIL: "Correo",
    SSL: "Certificado SSL",
    SUBSCRIPTION: "Suscripción",
    ADDITIONAL_SERVICE: "Servicio adicional",
  };

  return labels[type] ?? "Servicio";
}

export async function generatePaymentFromRenewal(renewalId: string) {
  await requireUser();
  const result = await prisma.$transaction(async tx => {
    await lockRenewal(tx, renewalId);
    const renewal = await tx.renewal.findUnique({ where: { id: renewalId } });
    if (!renewal || !["UPCOMING", "NOTIFIED", "EXPIRED"].includes(renewal.status)) {
      return { status: "ya-cerrada" as const };
    }
    if (!renewal.amount || Number(renewal.amount) <= 0) {
      return { status: "pago-invalido" as const };
    }

    const reference = `renewal:${renewal.id}`;
    const existing = await tx.payment.findFirst({
      where: {
        clientId: renewal.clientId,
        reference,
        status: { in: ["PENDING", "OVERDUE", "PAID"] },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
    });
    const payment = existing ?? await tx.payment.create({
      data: {
        clientId: renewal.clientId,
        subscriptionId: renewal.subscriptionId,
        description: renewal.description,
        amount: renewal.amount,
        dueDate: renewal.dueDate,
        status: getChileDateKey(renewal.dueDate) < getChileDateKey() ? "OVERDUE" : "PENDING",
        reference,
        notes: `Cobro generado desde la renovación ${renewal.id}.`,
      },
    });
    return { status: existing ? "existente" : "creado", payment };
  });
  if (!result.payment) redirect(`/renovaciones?resultado=${result.status}`);
  revalidatePath("/");
  revalidatePath("/renovaciones");
  revalidatePath("/pagos");
  revalidatePath(`/clientes/${result.payment.clientId}`);
  redirect(`/pagos?resultado=${result.status}#pago-${result.payment.id}`);
}

export async function findRenewalSalePayments(renewalId: string) {
  await requireUser();
  const renewal = await prisma.renewal.findUnique({
    where: { id: renewalId },
    select: { clientId: true, amount: true, status: true },
  });
  if (!renewal?.amount || renewal.status === "CANCELLED") return [];
  const payments = await prisma.salePayment.findMany({
    where: salePaymentForRenewalWhere(renewal.clientId, Number(renewal.amount)),
    select: {
      id: true,
      paidAt: true,
      sale: { select: { number: true, service: true } },
    },
    orderBy: { paidAt: "desc" },
  });
  return payments.map(({ id, paidAt, sale }) => ({
    id,
    label: `Venta #${sale.number} · ${paidAt.toISOString().slice(0, 10)} · ${sale.service}`,
  }));
}

export async function markRenewalAsNotified(
  renewalId: string,
  formData: FormData,
) {
  await requireUser();

  const recipient =
    getRequiredString(
      formData,
      "recipient",
      "El destinatario",
    );

  const subject =
    getRequiredString(
      formData,
      "subject",
      "El asunto",
    );

  const body =
    getRequiredString(
      formData,
      "body",
      "El contenido del correo",
    );

  const reminderType =
    getReminderType(
      formData,
    );

  if (
    !validConfirmationRecipient(
      recipient,
    )
  ) {
    throw new Error(
      "El correo del destinatario no es válido.",
    );
  }

  const renewal =
    await prisma.renewal.findUnique({
      where: {
        id: renewalId,
      },

      include: {
        client: true,
        project: true,
      },
    });

  if (!renewal) {
    throw new Error(
      "La renovación seleccionada no existe.",
    );
  }

  if (
    renewal.status === "PAID" ||
    renewal.status === "RENEWED" ||
    renewal.status === "CANCELLED"
  ) {
    throw new Error(
      "No se puede notificar una renovación cerrada.",
    );
  }

  const notifiedAt =
    new Date();

  const sentOn =
    getSentOnDate(
      notifiedAt,
    );

  const existingNotification =
    await prisma.renewalNotification.findFirst({
      where: {
        renewalId:
          renewal.id,

        type:
          reminderType,

        sentOn,
      },
    });

  if (
    existingNotification
  ) {
    redirect(
      getReturnPath(formData, "duplicada"),
    );
  }

  const domain =
    renewal.project?.domain ??
    renewal.project?.name ??
    renewal.client.tradeName ??
    renewal.client.businessName;
  const email = buildRenewalNoticeEmail({
    subject,
    body,
    clientName: renewal.client.tradeName || renewal.client.businessName,
    serviceName: getRenewalServiceLabel(renewal.type),
    domain,
    dueDate: renewal.dueDate,
    amount: renewal.amount === null ? null : Number(renewal.amount),
    reminderLabel: getReminderLabel(reminderType),
  });

  const mailResult =
    await sendEmail({
      to: recipient,
      subject: email.subject,
      text: email.text,
      html: email.html,
      fromEmail: "hosting@vialoop.cl",
      fromName: "Vialoop Hosting",
      replyTo: "hosting@vialoop.cl",
    }).catch((error) => {
      console.error(
        "Error al enviar el correo de renovación:",
        error,
      );

      redirect(
        getReturnPath(formData, "error-envio"),
      );
    });

  await prisma.$transaction(
    async (transaction) => {
      await transaction
        .renewalNotification
        .create({
          data: {
            renewalId:
              renewal.id,

            type:
              reminderType,

            recipient,

            subject,

            body,

            sentOn,

            sentAt:
              notifiedAt,
          },
        });

      await transaction
        .renewal.updateMany({
          where: {
            id: renewal.id,
            status: { in: ["UPCOMING", "NOTIFIED", "EXPIRED"] },
          },

          data: {
            status:
              "NOTIFIED",

            notifiedAt,

            notes:
              appendNote(
                renewal.notes,
                [
                  `${getReminderLabel(
                    reminderType,
                  )} enviado el ${formatDate(
                    notifiedAt,
                  )}.`,

                  `Destinatario: ${recipient}.`,

                  `Asunto: ${subject}.`,

                  `SMTP ID: ${mailResult.messageId}.`,
                ].join("\n"),
              ),
          },
        });

      await transaction
        .activityLog
        .create({
          data: {
            clientId:
              renewal.clientId,

            projectId:
              renewal.projectId,

            action:
              "RENEWAL_EMAIL_SENT",

            entityType:
              "Renewal",

            entityId:
              renewal.id,

            description:
              `${getReminderLabel(
                reminderType,
              )} enviado a ${recipient}.`,

            metadata: {
              recipient,

              subject,

              reminderType,

              smtpMessageId:
                mailResult.messageId,

              accepted:
                mailResult.accepted,

              rejected:
                mailResult.rejected,

              smtpResponse:
                mailResult.response,
            },
          },
        });
    },
  );

  revalidatePath("/");
  revalidatePath(
    "/renovaciones",
  );
  revalidatePath(
    "/pagos",
  );
  revalidatePath(
    `/clientes/${renewal.clientId}`,
  );

  redirect(
    getReturnPath(formData, "enviada"),
  );
}

const paymentMethods = [
  "BANK_TRANSFER",
  "FLOW",
  "CREDIT_CARD",
  "DEBIT_CARD",
  "CASH",
  "OTHER",
] as const;

function getPaymentDate(
  formData: FormData,
) {
  const value = formData.get("paidAt");

  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    throw new Error(
      "La fecha de pago ingresada no es válida.",
    );
  }

  const paidAt = new Date(
    `${value}T12:00:00.000Z`,
  );

  if (Number.isNaN(paidAt.getTime())) {
    throw new Error(
      "La fecha de pago ingresada no es válida.",
    );
  }

  return paidAt;
}

function getPaymentMethod(
  formData: FormData,
) {
  const value = formData.get(
    "paymentMethod",
  );

  return paymentMethods.includes(
    value as (typeof paymentMethods)[number],
  )
    ? (value as (typeof paymentMethods)[number])
    : "BANK_TRANSFER";
}

export async function confirmRenewalAsPaid(
  renewalId: string,
  formData: FormData,
) {
  const user = await requireUser();
  const paidAt = getPaymentDate(formData);
  const createNextRenewal =
    formData.get(
      "createNextRenewal",
    ) === "on";
  const recordOnly = formData.get("recordOnly") === "on";
  const sendConfirmation = !recordOnly && formData.get("sendConfirmation") === "on";
  const recipient = sendConfirmation
    ? getRequiredString(formData, "confirmationRecipient", "El destinatario")
    : "";
  const confirmationSubject = sendConfirmation
    ? getRequiredString(formData, "confirmationSubject", "El asunto")
    : "";
  const confirmationMessage = sendConfirmation
    ? getRequiredString(formData, "confirmationMessage", "El mensaje")
    : "";

  if (sendConfirmation && !validConfirmationRecipient(recipient)) {
    throw new Error("El correo de confirmación no es válido.");
  }
  if (confirmationSubject.length > 180 || /[\r\n]/.test(confirmationSubject) || confirmationMessage.length > 3000) {
    throw new Error("El asunto o el mensaje de confirmación es demasiado extenso.");
  }

  const outcome = await confirmRenewalPayment({
    renewalId,
    paidAt,
    paymentMethod: getPaymentMethod(formData),
    recordOnly,
    createNextRenewal,
    userId: user.id,
    amount: Number(formData.get("amount")),
    salePaymentId: String(formData.get("salePaymentId") ?? ""),
    confirmation: sendConfirmation
      ? { recipient, subject: confirmationSubject, message: confirmationMessage }
      : undefined,
  }).catch(error => {
    if (error instanceof InvalidRenewalPayment) {
      redirect(getReturnPath(formData, "pago-invalido"));
    }
    throw error;
  });

  const status = outcome.confirmationId
    ? await sendQueuedConfirmation(outcome.confirmationId)
    : null;
  revalidatePath("/");
  revalidatePath("/renovaciones");
  revalidatePath("/pagos");
  revalidatePath("/ventas");
  if (outcome.clientId) revalidatePath(`/clientes/${outcome.clientId}`);
  if (outcome.subscriptionId) revalidatePath("/suscripciones");

  let result = outcome.nextDueDate ? "renovada" : "pagada";
  if (outcome.state !== "reconciled") result = "ya-cerrada";
  if (outcome.state === "payment-linked") result = "pago-vinculado";
  if (status === "sent") result += "-confirmada";
  if (status === "failed") result += "-correo-error";
  if (status === "queued") result = "pago-encolado";
  if (status === "unknown") result = "pago-por-verificar";
  redirect(getReturnPath(formData, result));
}
