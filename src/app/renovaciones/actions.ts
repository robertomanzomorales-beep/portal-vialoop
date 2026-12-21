"use server";

import { randomUUID } from "node:crypto";
import { mailFailure, refreshClientMail } from "@/lib/client-mail";
import { protectMailText } from "@/lib/mail-archive";
import { isCurrentCycle, operationalRenewalSelect } from "@/lib/operational-renewals";
import { hasPendingReminder } from "@/lib/renewal-mailer";
import { serviceDay } from "@/lib/subscription-renewals";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/mail";
import {
  confirmRenewalPayment,
  ExistingPeriodPayment,
  ReviewSalePayment,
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
    const renewal = await tx.renewal.findUnique({
      where: { id: renewalId },
      select: { ...operationalRenewalSelect, amount: true, description: true },
    });
    if (!renewal || !isCurrentCycle(renewal, serviceDay(new Date()))) {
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
        status: serviceDay(renewal.dueDate) < serviceDay(new Date()) ? "OVERDUE" : "PENDING",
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

export async function findRenewalSalePayments(
  source: { renewalId: string } | { paymentId: string },
  enteredAmount: number,
) {
  await requireUser();
  const select = { clientId: true, amount: true, status: true };
  const record = "renewalId" in source
    ? await prisma.renewal.findUnique({ where: { id: source.renewalId }, select })
    : await prisma.payment.findUnique({ where: { id: source.paymentId }, select });
  if (!record || record.status === "CANCELLED") throw new InvalidRenewalPayment();
  const amount = Number(record.amount) || enteredAmount;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 9_999_999_999 || amount !== enteredAmount) {
    throw new InvalidRenewalPayment();
  }
  const payments = await prisma.salePayment.findMany({
    where: salePaymentForRenewalWhere(record.clientId, amount),
    select: {
      id: true, updatedAt: true, paidAt: true, method: true,
      sale: { select: { number: true, service: true, saleDate: true } },
    },
    orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }, { id: "asc" }],
  });
  const format = new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeZone: "UTC" });
  const methods = {
    BANK_TRANSFER: "Transferencia", FLOW: "Flow", CREDIT_CARD: "Crédito",
    DEBIT_CARD: "Débito", CASH: "Efectivo", OTHER: "Otro",
  };
  return payments.map(({ id, updatedAt, paidAt, method, sale }) => ({
    id, version: updatedAt.toISOString(), date: paidAt.toISOString().slice(0, 10),
    label: `Venta #${sale.number} · ${format.format(paidAt)} · ${sale.service}`,
    detail: `${methods[method]} del ${format.format(paidAt)}. Venta del ${format.format(sale.saleDate)}.`,
  }));
}

export async function markRenewalAsNotified(
  renewalId: string,
  formData: FormData,
) {
  const user = await requireUser();
  const recipient = String(formData.get("recipient") ?? "").trim();
  const subject = String(formData.get("subject") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const reminderType = getReminderType(formData);
  if (!validConfirmationRecipient(recipient)) return "Ingresa una dirección de correo válida.";
  if (!subject || subject.length > 180 || /[\r\n]/.test(subject) || !body || body.length > 10000) {
    return "Revisa el asunto y el contenido del aviso.";
  }

  const attemptId = randomUUID();
  const now = new Date();
  const today = serviceDay(now);
  const sentOn = new Date(today);
  const reservation = await prisma.$transaction(async tx => {
    await lockRenewal(tx, renewalId);
    const renewal = await tx.renewal.findUnique({
      where: { id: renewalId },
      select: {
        ...operationalRenewalSelect, updatedAt: true, notes: true, amount: true,
        client: { select: { status: true, tradeName: true, businessName: true } },
        project: { select: { ...operationalRenewalSelect.project.select, name: true, domain: true } },
        subscription: { select: { ...operationalRenewalSelect.subscription.select, plan: { select: { name: true } } } },
        notifications: { where: { sentOn }, select: { id: true }, take: 1 },
      },
    });
    if (!renewal || !isCurrentCycle(renewal, today)) return { error: "Este ciclo ya no admite avisos de cobro." };
    if (renewal.notifications.length) return { error: "Ya se envió un aviso de esta renovación hoy." };
    if (await hasPendingReminder(tx, renewalId)) return { error: "Ya hay un envío en curso o pendiente de confirmación." };

    const settled = await tx.payment.findFirst({
      where: {
        clientId: renewal.clientId, reference: `renewal:${renewalId}`,
        AND: [
          { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
          { OR: [{ status: { in: ["PAID", "REFUNDED"] } }, { flowOrders: { some: { status: "PAID" } } }] },
        ],
      },
      select: { id: true },
    });
    if (settled) return { error: "El ciclo ya tiene un pago o reembolso registrado." };
    const clientName = renewal.client.tradeName || renewal.client.businessName;
    const email = buildRenewalNoticeEmail({
      subject, body, clientName,
      serviceName: renewal.subscription?.plan.name || getRenewalServiceLabel(renewal.type),
      domain: renewal.project?.domain ?? renewal.project?.name ?? clientName,
      dueDate: renewal.dueDate,
      amount: renewal.amount === null ? null : Number(renewal.amount),
      reminderLabel: getReminderLabel(reminderType),
    });
    await tx.activityLog.create({
      data: {
        id: attemptId, userId: user.id, clientId: renewal.clientId, projectId: renewal.projectId,
        action: "MANUAL_RENEWAL_EMAIL_SENDING", entityType: "Renewal", entityId: renewalId, description: subject,
        metadata: { recipient, subject, reminderType, protectedText: protectMailText(attemptId, email.text) },
      },
    });
    return { renewal, email };
  }).catch(() => ({ error: "No se pudo registrar el aviso. El mensaje sigue en el formulario." }));

  if ("error" in reservation) return reservation.error;
  const { renewal, email } = reservation;
  let mail: Awaited<ReturnType<typeof sendEmail>>;
  try {
    mail = await sendEmail({
      to: recipient,
      subject: email.subject,
      text: email.text,
      html: email.html,
      fromEmail: "hosting@vialoop.cl",
      fromName: "Vialoop Hosting",
      replyTo: "hosting@vialoop.cl",
    });
    if (!mail.accepted.length) throw Object.assign(new Error("Correo rechazado."), { code: "EENVELOPE" });
  } catch (error) {
    const failure = mailFailure(error);
    await prisma.activityLog.update({
      where: { id: attemptId },
      data: { action: failure.status === "failed" ? "MANUAL_RENEWAL_EMAIL_FAILED" : "MANUAL_RENEWAL_EMAIL_UNCONFIRMED" },
    }).catch(() => console.warn("No se pudo actualizar el estado del aviso", { attemptId }));
    refreshClientMail(renewal.clientId);
    return failure.message;
  }

  const sentAt = new Date();
  try {
    await prisma.$transaction(async tx => {
      await tx.renewalNotification.create({
        data: { renewalId, type: reminderType, recipient, subject, body, sentOn, sentAt },
      });
      await tx.renewal.updateMany({
        where: { id: renewalId, updatedAt: renewal.updatedAt, status: { in: ["UPCOMING", "NOTIFIED", "EXPIRED"] } },
        data: {
          status: "NOTIFIED", notifiedAt: sentAt,
          notes: appendNote(renewal.notes, `${getReminderLabel(reminderType)} enviado el ${formatDate(sentAt)} a ${recipient}.`),
        },
      });
      await tx.activityLog.update({
        where: { id: attemptId },
        data: {
          action: "RENEWAL_EMAIL_SENT",
          description: `${getReminderLabel(reminderType)} enviado a ${recipient}.`,
          metadata: { recipient, subject, reminderType, smtpMessageId: mail.messageId },
        },
      });
    });
  } catch {
    refreshClientMail(renewal.clientId);
    return "El servidor aceptó el aviso, pero el historial quedó pendiente de confirmación. Evita repetirlo.";
  }
  refreshClientMail(renewal.clientId);
  revalidatePath("/");
  revalidatePath("/renovaciones");
  redirect(getReturnPath(formData, "enviada"));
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
  if (serviceDay(paidAt) > serviceDay(new Date())) redirect(getReturnPath(formData, "pago-invalido"));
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
    salePaymentVersion: String(formData.get("salePaymentVersion") ?? ""),
    separatePayment: formData.get("separatePayment") === "yes",
    confirmation: sendConfirmation
      ? { recipient, subject: confirmationSubject, message: confirmationMessage }
      : undefined,
  }).catch(error => {
    if (error instanceof ExistingPeriodPayment) redirect(getReturnPath(formData, "pago-existente"));
    if (error instanceof ReviewSalePayment) redirect(getReturnPath(formData, "revisar-abono"));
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
