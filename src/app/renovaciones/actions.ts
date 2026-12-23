"use server";

import { randomUUID } from "node:crypto";
import { mailFailure, refreshClientMail } from "@/lib/client-mail";
import { protectMailText } from "@/lib/mail-archive";
import { isCurrentCycle, operationalRenewalSelect } from "@/lib/operational-renewals";
import { hasPendingReminder } from "@/lib/renewal-mailer";
import { serviceDay } from "@/lib/subscription-renewals";
import { pendingPlanCharge } from "@/lib/subscription-charge";
import { recipientAddress } from "@/lib/recipient-address";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/mail";
import {
  confirmRenewalPayment,
  ExistingPeriodPayment,
  ReviewRenewalFlow,
  ReviewPlanCharge,
  ReviewSalePayment,
  InvalidRenewalPayment,
  lockRenewal,
  nextRenewalDate,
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
  confirmationId?: string | null,
) {
  const value = formData.get("returnTo");
  const path = typeof value === "string" && /^\/(?:renovaciones|clientes\/[\w-]+)(?:[?#]|$)/.test(value)
    ? value
    : "/renovaciones";
  const url = new URL(path, "https://portal.local");
  url.searchParams.set("resultado", result);
  url.searchParams.delete("confirmacion");
  if (confirmationId) url.searchParams.set("confirmacion", confirmationId);
  return url.pathname + url.search + url.hash;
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
    const previous = existing ?? pendingPlanCharge(renewal);
    if (previous) {
      return { status: "existente" as const, payment: { id: previous.id, clientId: renewal.clientId } };
    }
    const payment = await tx.payment.create({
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
    return { status: "creado" as const, payment };
  });
  if (!result.payment) redirect(`/renovaciones?resultado=${result.status}`);
  revalidatePath("/");
  revalidatePath("/renovaciones");
  revalidatePath("/pagos");
  revalidatePath(`/clientes/${result.payment.clientId}`);
  redirect(`/pagos?resultado=${result.status}&cobro=${result.payment.id}#pago-${result.payment.id}`);
}

type PaymentSource = { renewalId: string } | { paymentId: string };

async function paymentPreview(source: PaymentSource) {
  const cycleSelect = { ...operationalRenewalSelect, amount: true, updatedAt: true } as const;
  if ("renewalId" in source) {
    return prisma.renewal.findUnique({ where: { id: source.renewalId }, select: cycleSelect });
  }
  const payment = await prisma.payment.findUnique({
    where: { id: source.paymentId },
    select: {
      clientId: true, amount: true, status: true, reference: true, subscriptionId: true,
      updatedAt: true, dueDate: true, client: { select: { status: true } },
    },
  });
  if (!payment || payment.status === "CANCELLED") return null;
  if (payment.reference?.startsWith("renewal:")) {
    return prisma.renewal.findFirst({
      where: { id: payment.reference.slice("renewal:".length), clientId: payment.clientId },
      select: cycleSelect,
    });
  }
  // Preview a legacy installment before creating its renewal at settlement.
  if (payment.reference || !payment.subscriptionId || !payment.dueDate) return payment;
  const plan = await prisma.subscription.findUnique({
    where: { id: payment.subscriptionId, clientId: payment.clientId },
    select: {
      clientId: true, projectId: true, status: true, billingCycle: true,
      startsAt: true, endsAt: true, renewsAt: true, project: operationalRenewalSelect.project,
    },
  });
  if (!plan?.renewsAt || serviceDay(plan.renewsAt) !== serviceDay(payment.dueDate)) return payment;
  return {
    ...payment, dueDate: payment.dueDate, subscription: plan, type: "SUBSCRIPTION" as const,
    projectId: plan.projectId, project: plan.project,
  };
}

export async function findRenewalSalePayments(source: PaymentSource, enteredAmount: number) {
  await requireUser();
  const record = await paymentPreview(source);
  if (!record || record.status === "CANCELLED") throw new InvalidRenewalPayment();
  const amount = Number(record.amount) || enteredAmount;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 9_999_999_999 || amount !== enteredAmount) {
    throw new InvalidRenewalPayment();
  }
  const payments = await prisma.salePayment.findMany({
    where: salePaymentForRenewalWhere(record.clientId, amount),
    select: {
      id: true, updatedAt: true, paidAt: true, method: true,
      sale: { select: { id: true, number: true, service: true, saleDate: true } },
    },
    orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }, { id: "asc" }],
  });
  const format = new Intl.DateTimeFormat("es-CL", { dateStyle: "medium", timeZone: "UTC" });
  const methods = {
    BANK_TRANSFER: "Transferencia", FLOW: "Flow", CREDIT_CARD: "Crédito",
    DEBIT_CARD: "Débito", CASH: "Efectivo", OTHER: "Otro",
  };
  const matches = payments.map(({ id, updatedAt, paidAt, method, sale }) => ({
    id, version: updatedAt.toISOString(), date: paidAt.toISOString().slice(0, 10),
    label: `Venta #${sale.number} · ${format.format(paidAt)} · ${methods[method]} · ${sale.service}`,
    detail: `${sale.service} · ${methods[method]} del ${format.format(paidAt)}`,
    href: `/ventas?periodo=${sale.saleDate.toISOString().slice(0, 7)}#venta-${sale.id}`,
  }));
  if (!("subscription" in record) || !record.dueDate) return { matches, cycle: null };
  const next = record.status === "PAID" || record.status === "RENEWED"
    ? null
    : await nextRenewalDate(prisma, record);
  return {
    matches,
    cycle: {
      version: record.updatedAt.toISOString(),
      dueDate: formatDate(record.dueDate),
      nextDueDate: next ? formatDate(next) : null,
    },
  };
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

function getPaymentDate(formData: FormData) {
  const value = formData.get("paidAt");
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const paidAt = new Date(`${value}T12:00:00.000Z`);
  if (Number.isNaN(paidAt.getTime()) || serviceDay(paidAt) !== value) return null;
  return paidAt;
}

type PaymentError = { error: string; reviewSale?: boolean; paymentHref?: string };

export async function confirmRenewalAsPaid(
  renewalId: string,
  formData: FormData,
): Promise<PaymentError> {
  const user = await requireUser();
  const paidAt = getPaymentDate(formData);
  if (!paidAt || serviceDay(paidAt) > serviceDay(new Date())) {
    return { error: "Ingresa una fecha de pago válida hasta hoy." };
  }
  const amount = Number(formData.get("amount"));
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 9_999_999_999) {
    return { error: "Ingresa el total pagado con IVA en pesos, sin decimales." };
  }
  const salePaymentId = String(formData.get("salePaymentId") ?? "");
  const salePaymentVersion = String(formData.get("salePaymentVersion") ?? "");
  if (salePaymentId && !salePaymentVersion) {
    return { error: "Vuelve a seleccionar el abono en Ventas.", reviewSale: true };
  }
  const paymentMethod = paymentMethods.find(method => method === formData.get("paymentMethod"));
  if (!salePaymentId && !paymentMethod) return { error: "Selecciona el medio de pago." };
  const recordOnly = formData.get("recordOnly") === "on";
  const sendConfirmation = !recordOnly && formData.get("sendConfirmation") === "on";
  let confirmation;
  if (sendConfirmation) {
    const recipient = recipientAddress(String(formData.get("confirmationRecipient") ?? ""));
    const subject = String(formData.get("confirmationSubject") ?? "").trim();
    const message = String(formData.get("confirmationMessage") ?? "").trim();
    if (!validConfirmationRecipient(recipient)) return { error: "Revisa el correo del destinatario." };
    if (!subject || subject.length > 180 || /[\r\n]/.test(subject)) {
      return { error: "Escribe un asunto de hasta 180 caracteres en una línea." };
    }
    if (!message || message.length > 3000) return { error: "Escribe un mensaje de hasta 3.000 caracteres." };
    confirmation = { recipient, subject, message };
  }

  let outcome;
  try {
    outcome = await confirmRenewalPayment({
      renewalId,
      renewalVersion: String(formData.get("renewalVersion") ?? ""),
      paidAt,
      paymentMethod: paymentMethod ?? "BANK_TRANSFER", // Linked payments use the method recorded in Ventas.
      recordOnly,
      createNextRenewal: !recordOnly && formData.get("createNextRenewal") === "on",
      userId: user.id,
      amount,
      salePaymentId,
      salePaymentVersion,
      separatePayment: formData.get("separatePayment") === "yes",
      confirmation,
    });
  } catch (error) {
    if (error instanceof ReviewRenewalFlow) {
      return { error: "Hay un cobro de Flow por verificar. Comprueba su estado antes de registrar otro pago.", paymentHref: error.href };
    }
    if (error instanceof ReviewPlanCharge) {
      return { error: "Ya existe un cobro para esta cuota. Registra el pago en ese cobro.", paymentHref: error.href };
    }
    if (error instanceof ExistingPeriodPayment) return { error: "Este período ya tiene un pago. Consulta la ficha del cliente." };
    if (error instanceof ReviewSalePayment) {
      return { error: "Los abonos en Ventas cambiaron. Revisa la selección antes de continuar.", reviewSale: true };
    }
    if (error instanceof InvalidRenewalPayment) {
      return { error: "La renovación o el cobro cambió. Actualiza la ficha antes de registrar el pago.", reviewSale: true };
    }
    throw error;
  }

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
  redirect(getReturnPath(formData, result, outcome.confirmationId));
}
