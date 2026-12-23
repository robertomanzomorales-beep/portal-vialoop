import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { mailFailure } from "@/lib/client-mail";
import { connectionFailedBeforeSending, sendEmail } from "@/lib/mail";
import { maskMailCredentials, protectMailText, openMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

import {
  buildVialoopEmailLayout,
  escapeEmailHtml,
} from "@/lib/vialoop-email";

type RenewalConfirmationEmailInput = {
  subject: string;
  contactName: string;
  clientName: string;
  serviceName: string;
  domain: string;
  amount: string;
  paidAt: Date;
  nextDueDate: Date | null;
  message: string;
};

function formatDate(date: Date) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "America/Santiago",
  }).format(date);
}

function paragraph(value: string) {
  return escapeEmailHtml(value).replaceAll("\n", "<br />");
}

export function buildRenewalConfirmationEmail(
  input: RenewalConfirmationEmailInput,
) {
  const greeting = input.contactName.trim()
    ? `Hola ${input.contactName.trim()},`
    : "Hola,";
  const nextDate = input.nextDueDate
    ? formatDate(input.nextDueDate)
    : "Ciclo finalizado sin próximo vencimiento";
  const continuityMessage = input.nextDueDate
    ? "El próximo vencimiento ya quedó registrado."
    : "El pago quedó confirmado y este ciclo fue cerrado sin programar un nuevo vencimiento.";

  const content = `
    <p style="margin:0 0 9px;color:#172033;font-size:14px;font-weight:700;line-height:1.55;">${escapeEmailHtml(greeting)}</p>
    <p style="margin:0 0 17px;color:#475569;font-size:13px;line-height:1.65;">${paragraph(input.message)}</p>

    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border:1px solid #dfe6ee;border-collapse:collapse;background:#ffffff;">
      <tr>
        <td colspan="2" style="padding:11px 14px;border-bottom:1px solid #dfe6ee;background:#f8fafc;color:#64748b;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;">Resumen de renovación</td>
      </tr>
      <tr>
        <td style="width:38%;padding:10px 14px;border-bottom:1px solid #edf1f5;color:#667085;font-size:11px;">Servicio</td>
        <td style="padding:10px 14px;border-bottom:1px solid #edf1f5;color:#172033;font-size:12px;font-weight:750;">${escapeEmailHtml(input.serviceName)}</td>
      </tr>
      <tr>
        <td style="width:38%;padding:10px 14px;border-bottom:1px solid #edf1f5;color:#667085;font-size:11px;">Dominio o referencia</td>
        <td style="padding:10px 14px;border-bottom:1px solid #edf1f5;color:#172033;font-size:12px;font-weight:750;">${escapeEmailHtml(input.domain)}</td>
      </tr>
      <tr>
        <td style="width:38%;padding:10px 14px;border-bottom:1px solid #edf1f5;color:#667085;font-size:11px;">Pago confirmado</td>
        <td style="padding:10px 14px;border-bottom:1px solid #edf1f5;color:#172033;font-size:12px;font-weight:750;">${escapeEmailHtml(formatDate(input.paidAt))}</td>
      </tr>
      <tr>
        <td style="width:38%;padding:10px 14px;border-bottom:1px solid #edf1f5;color:#667085;font-size:11px;">Monto total</td>
        <td style="padding:10px 14px;border-bottom:1px solid #edf1f5;color:#172033;font-size:12px;font-weight:750;">${escapeEmailHtml(input.amount)}</td>
      </tr>
      <tr>
        <td style="width:38%;padding:10px 14px;color:#667085;font-size:11px;">Próximo vencimiento</td>
        <td style="padding:10px 14px;color:#175cd3;font-size:12px;font-weight:800;">${escapeEmailHtml(nextDate)}</td>
      </tr>
    </table>

    <p style="margin:17px 0 0;color:#475569;font-size:12.5px;line-height:1.65;">
      ${escapeEmailHtml(continuityMessage)} Si necesitas actualizar datos de facturación o contacto, responde este mismo correo.
    </p>

    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;margin-top:18px;border-top:1px solid #e5eaf0;border-collapse:collapse;">
      <tr>
        <td style="padding-top:14px;color:#475569;font-size:12px;line-height:1.55;">
          Saludos cordiales,<br />
          <strong style="color:#172033;font-size:13px;">Equipo Vialoop</strong><br />
          <a href="mailto:hosting@vialoop.cl" style="color:#175cd3;text-decoration:none;">hosting@vialoop.cl</a>
        </td>
      </tr>
    </table>
  `;

  const text = [
    greeting,
    "",
    input.message,
    "",
    "RESUMEN DE RENOVACIÓN",
    `Cliente: ${input.clientName}`,
    `Servicio: ${input.serviceName}`,
    `Dominio o referencia: ${input.domain}`,
    `Pago confirmado: ${formatDate(input.paidAt)}`,
    `Monto total: ${input.amount}`,
    `Próximo vencimiento: ${nextDate}`,
    "",
    continuityMessage,
    "",
    "Saludos cordiales,",
    "Equipo Vialoop",
    "hosting@vialoop.cl",
  ].join("\n");

  return {
    subject: input.subject,
    text,
    html: buildVialoopEmailLayout({
      eyebrow: input.nextDueDate ? "Servicio renovado" : "Pago registrado",
      title: input.nextDueDate ? "Confirmación de renovación" : "Confirmación de pago",
      reference: "Estado confirmado",
      preheader: `${input.clientName} · ${input.serviceName} · Pago confirmado`,
      content,
      footer:
        "Vialoop Studio SpA · vialoop.cl<br />Confirmación de pago.",
    }),
  };
}

export type ConfirmationOptions = {
  recipient: string;
  subject: string;
  message: string;
};

type ConfirmationRecord = {
  recipient: string;
  subject: string;
  protectedText: string;
  protectedHtml: string;
  paymentId: string;
  attempts: number;
};

type ConfirmationStatus = "sent" | "failed" | "queued" | "unknown";

export function validConfirmationRecipient(value: string) {
  return value.length <= 254 && /^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(value);
}

// Persist the exact message with its payment. SMTP only runs after the commit.
export async function queueRenewalConfirmation(
  tx: Prisma.TransactionClient,
  input: {
    renewal: {
      id: string;
      clientId: string;
      projectId: string | null;
      description: string;
      project: { domain: string | null; name: string } | null;
      client: {
        email: string | null;
        mainContactName: string | null;
        businessName: string;
        tradeName: string | null;
      };
    };
    paymentId: string;
    amount: number;
    paidAt: Date;
    nextDueDate: Date | null;
    userId?: string | null;
    options?: ConfirmationOptions;
  },
) {
  const { renewal, options, nextDueDate } = input;
  const client = renewal.client;
  const clientName = client.tradeName || client.businessName;
  const domain = renewal.project?.domain || renewal.project?.name || clientName;
  const recipient = options?.recipient ?? client.email?.trim() ?? "";
  const title = nextDueDate ? "Renovación confirmada" : "Pago confirmado";
  const subject = options?.subject ?? `${title} · ${domain}`.replace(/[\r\n]+/g, " ").slice(0, 180);
  const email = buildRenewalConfirmationEmail({
    subject,
    contactName: client.mainContactName ?? "",
    clientName,
    domain,
    serviceName: renewal.description,
    paidAt: input.paidAt,
    nextDueDate,
    amount: new Intl.NumberFormat("es-CL", {
      style: "currency",
      currency: "CLP",
    }).format(input.amount),
    message: options?.message ?? "Recibimos tu pago. Gracias por confiar en Vialoop.",
  });
  const id = `renewal-confirmation:${renewal.id}`;
  let metadata;
  try {
    metadata = {
      recipient,
      subject,
      protectedText: protectMailText(id, email.text),
      protectedHtml: protectMailText(`${id}:html`, email.html),
      paymentId: input.paymentId,
      attempts: 0,
    } satisfies ConfirmationRecord;
  } catch {
    metadata = {
      recipient,
      subject,
      paymentId: input.paymentId,
      failure: "El pago quedó registrado. No se pudo proteger la copia para el envío.",
    };
  }
  const failure = metadata.failure;
  const queued = await tx.activityLog.createMany({
    skipDuplicates: true,
    data: {
      id,
      entityType: "Renewal",
      entityId: renewal.id,
      action: failure ? "RENEWAL_CONFIRMATION_FAILED" : "RENEWAL_CONFIRMATION_QUEUED",
      userId: input.userId,
      clientId: renewal.clientId,
      projectId: renewal.projectId,
      description: failure ?? "Confirmación de pago pendiente de envío.",
      metadata,
    },
  });
  return queued.count ? id : null;
}

// Keep the rejected attempt intact and claim the right to correct it once.
// The queue owns the new copy even if the browser disconnects after commit.
export async function retryFailedConfirmation(id: string, clientId: string, userId: string, recipient: string) {
  if (!validConfirmationRecipient(recipient)) return null;
  return prisma.$transaction(async tx => {
    const previous = await tx.activityLog.findFirst({
      where: { id, clientId, entityType: "Renewal", action: "RENEWAL_CONFIRMATION_FAILED" },
      select: { metadata: true, projectId: true, entityId: true },
    });
    if (!previous?.entityId || !previous.metadata || typeof previous.metadata !== "object" ||
        Array.isArray(previous.metadata) || previous.metadata.retryId) return null;
    const original = previous.metadata;
    const { subject, protectedText, protectedHtml, paymentId } = original;
    if (typeof subject !== "string" || !subject || /[\r\n]/.test(subject) || typeof paymentId !== "string" ||
        typeof protectedText !== "string" || typeof protectedHtml !== "string") return null;
    const text = openMailText(id, protectedText);
    const html = openMailText(`${id}:html`, protectedHtml);
    if (!text || !html || maskMailCredentials(text) !== text || maskMailCredentials(subject) !== subject) return null;

    const payment = await tx.payment.findFirst({
      where: confirmationPayment(paymentId, clientId, previous.entityId),
      select: { id: true },
    });
    if (!payment) return null;
    const retryId = `renewal-confirmation:${randomUUID()}`;
    const claimed = await tx.activityLog.updateMany({
      where: { id, action: "RENEWAL_CONFIRMATION_FAILED", metadata: { equals: original } },
      data: { metadata: { ...original, retryId } },
    });
    if (!claimed.count) return null;
    const metadata = {
      subject, recipient, paymentId, attempts: 0,
      protectedText: protectMailText(retryId, text),
      protectedHtml: protectMailText(`${retryId}:html`, html),
    } satisfies ConfirmationRecord;
    await tx.activityLog.create({
      data: {
        id: retryId, userId, clientId, projectId: previous.projectId, entityId: previous.entityId,
        entityType: "Renewal", action: "RENEWAL_CONFIRMATION_QUEUED",
        description: "Reintento de confirmación de pago.", metadata: { ...metadata, retryOf: id },
      },
    });
    return retryId;
  });
}

function confirmationPayment(id: string, clientId: string, renewalId: string): Prisma.PaymentWhereInput {
  return {
    id, clientId, status: "PAID", reference: `renewal:${renewalId}`,
    client: { status: "ACTIVE" },
    OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
  };
}

async function deliverConfirmation(id: string, signal: AbortSignal): Promise<ConfirmationStatus> {
  const log = await prisma.activityLog.findUnique({
    where: { id },
    select: { action: true, metadata: true, clientId: true, entityId: true },
  });
  if (log?.action === "RENEWAL_CONFIRMATION_SENT") return "sent";
  if (log?.action === "RENEWAL_CONFIRMATION_FAILED") return "failed";
  if (!log?.clientId || !log.entityId || !log.metadata || log.action !== "RENEWAL_CONFIRMATION_QUEUED") {
    return "unknown";
  }
  const saved = log.metadata as ConfirmationRecord;
  const payment = await prisma.payment.findFirst({
    where: confirmationPayment(saved.paymentId, log.clientId, log.entityId),
    select: { id: true },
  });
  const metadata = { ...saved, attempts: saved.attempts + 1 };
  // Never reclaim a started delivery. A server can accept DATA before a timeout.
  const claimed = await prisma.activityLog.updateMany({
    where: { id, action: "RENEWAL_CONFIRMATION_QUEUED", metadata: { path: ["attempts"], equals: saved.attempts } },
    data: {
      action: "RENEWAL_CONFIRMATION_STARTED",
      description: "Enviando confirmación de pago.",
      metadata,
    },
  });
  if (!claimed.count) return "unknown";
  const text = openMailText(id, metadata.protectedText);
  const html = openMailText(`${id}:html`, metadata.protectedHtml);
  if (!text || !html || !payment || !validConfirmationRecipient(metadata.recipient)) {
    const failure = !text || !html
      ? "No se pudo abrir la copia protegida de la confirmación."
      : !payment
        ? "La confirmación requiere un cliente activo y su pago vigente."
        : "Falta un correo de contacto válido para la confirmación.";
    await prisma.activityLog.update({
      where: { id },
      data: {
        action: "RENEWAL_CONFIRMATION_FAILED",
        description: failure,
        metadata: { ...metadata, failure },
      },
    });
    return "failed";
  }

  let result;
  try {
    result = await sendEmail({
      to: metadata.recipient,
      subject: metadata.subject,
      text,
      html,
      fromEmail: "hosting@vialoop.cl",
      fromName: "Vialoop Hosting",
      replyTo: "hosting@vialoop.cl",
      signal,
    });
  } catch (error) {
    const failure = error as { code?: string; responseCode?: number } | null;
    const code = failure?.code ?? "";
    const response = failure?.responseCode ?? 0;
    const temporary = connectionFailedBeforeSending(error) ||
      (response >= 400 && response < 500);
    const reason = mailFailure(error);
    const rejected = reason.status === "failed";
    const retry = temporary && metadata.attempts < 3;
    const status = retry ? "QUEUED" : rejected ? "FAILED" : "UNCONFIRMED";
    await prisma.activityLog.update({
      where: { id },
      data: {
        action: `RENEWAL_CONFIRMATION_${status}`,
        description: retry
          ? "Pago registrado. El envío de la confirmación se reintentará automáticamente."
          : rejected
            ? "Pago registrado. Falló el envío de la confirmación."
            : "Pago registrado. Envío pendiente de verificación.",
        metadata: {
          ...metadata, code, responseCode: response,
          failure: retry ? "El servidor demoró en responder o rechazó temporalmente la confirmación. El sistema volverá a intentarlo." : reason.message,
        },
      },
    });
    return retry ? "queued" : rejected ? "failed" : "unknown";
  }

  const accepted = result.accepted.length > 0;
  await prisma.activityLog.update({
    where: { id },
    data: {
      action: accepted ? "RENEWAL_CONFIRMATION_SENT" : "RENEWAL_CONFIRMATION_FAILED",
      description: accepted
        ? "Confirmación de pago aceptada por el servidor."
        : "El servidor rechazó el destinatario de la confirmación.",
      metadata: {
        ...metadata, smtpMessageId: result.messageId,
        failure: accepted ? null : "El servidor rechazó el destinatario de la confirmación.",
      },
    },
  });
  return accepted ? "sent" : "failed";
}

export async function sendQueuedConfirmation(
  id: string,
  signal = AbortSignal.timeout(18_000),
): Promise<ConfirmationStatus> {
  try {
    return await deliverConfirmation(id, signal);
  } catch {
    console.error("No se pudo comprobar el estado de la confirmación de pago.", { id });
    return "unknown";
  }
}

export async function processPendingConfirmations() {
  const signal = AbortSignal.timeout(16_000);
  const pending = await prisma.activityLog.findMany({
    where: {
      entityType: "Renewal",
      action: "RENEWAL_CONFIRMATION_QUEUED",
      id: { startsWith: "renewal-confirmation:" },
      createdAt: { lt: new Date(Date.now() - 60_000) },
    },
    orderBy: { createdAt: "asc" },
    take: 4,
    select: { id: true },
  });
  return Promise.all(pending.map(({ id }) => sendQueuedConfirmation(id, signal)));
}
