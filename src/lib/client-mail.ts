import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { connectionFailedBeforeSending, sendEmail } from "@/lib/mail";
import { openMailText, protectMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

export type ClientSendResult = {
  status: "sent" | "failed" | "pending";
  message: string;
  queued?: boolean;
  retryExpired?: boolean;
  failedId?: string;
  attemptId?: string;
  superseded?: boolean;
};

export const hostingRetryWindow = 30_000;

const retrying: ClientSendResult = {
  status: "pending",
  queued: true,
  message: "El servidor tardó en responder. Estamos reconectando para enviar tu mensaje.",
};

const pending: ClientSendResult = {
  status: "pending",
  message: "Falta la confirmación del servidor. El intento está en el historial. Evita repetirlo para prevenir duplicados.",
};

export function mailFailure(error: unknown): ClientSendResult {
  const smtp = error as {
    code?: string;
    command?: string;
    syscall?: string;
    responseCode?: number;
    response?: string;
  } | null;
  const { code, command, responseCode = 0, response = "" } = smtp ?? {};
  // A temporary refusal can occur during authentication or recipient checks.
  if ((responseCode >= 400 && responseCode < 500) || responseCode === 503) {
    return { status: "failed", message: "El servidor rechazó el envío temporalmente. Vuelve a intentarlo más tarde." };
  }
  if (connectionFailedBeforeSending(error) || smtp?.syscall === "connect" || code === "EDNS") {
    return { status: "failed", message: "Falló la conexión con el servidor de correo antes del envío." };
  }
  if (code === "ETLS" || code === "EREQUIRETLS") {
    return { status: "failed", message: "Falló la conexión segura con el servidor de correo antes del envío." };
  }
  if (code === "EAUTH" || code === "ECONFIG") {
    return { status: "failed", message: "Revisa la configuración y el acceso de la cuenta de envío." };
  }
  // Nodemailer can enforce the advertised SIZE limit before any SMTP reply.
  if ((code === "EMESSAGE" && command === "MAIL FROM") ||
      (responseCode >= 500 && /\b5\.(?:3\.4|2\.3)\b|message (?:size|too large)|size limit/i.test(response))) {
    return { status: "failed", message: "El mensaje supera el tamaño permitido por el servidor. Reduce el contenido o los adjuntos." };
  }
  if (responseCode >= 500 && /\b5\.7\.\d+\b/.test(response)) {
    return { status: "failed", message: "Una política del servidor bloqueó el envío. Revisa la cuenta de salida y los permisos de correo." };
  }
  if (command === "RCPT TO") {
    return { status: "failed", message: "El servidor rechazó al destinatario. Confirma su dirección." };
  }
  if (code === "EENVELOPE" || (responseCode >= 500 && responseCode < 600)) {
    return { status: "failed", message: "El servidor rechazó el envío." };
  }
  return pending;
}

export function refreshClientMail(clientId: string | null) {
  revalidatePath("/hosting/correos");
  if (clientId) revalidatePath(`/clientes/${clientId}`);
}

type ClientMailInput = {
  id: string;
  clientId: string | null;
  userId: string;
  entityType: "HostingEmail" | "ClientWelcomeEmail";
  metadata: Record<string, string | number>;
  mail: Parameters<typeof sendEmail>[0];
};

// Compare only recent copies addressed to the same contact. The short lock
// protects two tabs with different UUIDs and is released before contacting SMTP.
async function reserveDelivery(
  entry: Prisma.ActivityLogUncheckedCreateInput,
  mail: ClientMailInput["mail"],
  retryOf?: string,
): Promise<ClientSendResult | null> {
  const clientId = entry.clientId ?? null;
  const recipient = mail.to.trim().toLowerCase();
  const prefix = entry.entityType === "HostingEmail" ? "HOSTING_EMAIL" : "CLIENT_WELCOME_EMAIL";
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${recipient}, 0))`;
    const now = Date.now();
    const recent = await tx.activityLog.findMany({
      where: {
        clientId, entityType: entry.entityType,
        OR: [
          { action: `${prefix}_SENT`, createdAt: { gte: new Date(now - 120_000) } },
          { action: { in: [`${prefix}_STARTED`, `${prefix}_QUEUED`, `${prefix}_UNCONFIRMED`] },
            createdAt: { gte: new Date(now - 15 * 60_000) } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, action: true, metadata: true, userId: true },
    });
    for (const row of recent) {
      const copy = row.metadata as { recipient?: string; subject?: string; protectedText?: string } | null;
      if (copy?.recipient?.toLowerCase() !== recipient || copy.subject !== mail.subject || !copy.protectedText) continue;
      const body = openMailText(row.id, copy.protectedText);
      if (!body || body.replace(/\r\n?/g, "\n") !== mail.text.replace(/\r\n?/g, "\n")) continue;
      if (row.action === `${prefix}_SENT`) {
        return { status: "sent", message: `El servidor ya aceptó este correo para ${mail.to}. Evitamos un segundo envío.` };
      }
      const canCheck = row.userId === entry.userId && entry.entityType === "HostingEmail";
      return {
        status: "pending",
        attemptId: canCheck ? row.id : undefined,
        superseded: !canCheck,
        queued: canCheck && !row.action.endsWith("_UNCONFIRMED"),
        message: "Ya hay un envío idéntico por confirmar en el historial.",
      };
    }

    if (retryOf) {
      const where = { id: retryOf, clientId, entityType: "HostingEmail", action: "HOSTING_EMAIL_FAILED" };
      const original = await tx.activityLog.findFirst({ where, select: { metadata: true } });
      const metadata = original?.metadata;
      const unavailable: ClientSendResult = {
        status: "failed", superseded: true,
        message: "Este borrador ya se reintentó o dejó de estar disponible. Consulta el último envío en el historial.",
      };
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return unavailable;
      if (metadata.retryId && metadata.retryId !== entry.id) return unavailable;
      const claimed = await tx.activityLog.updateMany({
        where: { ...where, metadata: { equals: metadata } },
        data: { metadata: { ...metadata, retryId: entry.id } },
      });
      if (claimed.count !== 1) return unavailable;
    }
    await tx.activityLog.create({ data: entry });
    return null;
  });
}

export async function sendClientMail({
  id, clientId, userId, entityType, metadata, mail,
}: ClientMailInput): Promise<ClientSendResult> {
  const welcome = entityType === "ClientWelcomeEmail";
  const prefix = welcome ? "CLIENT_WELCOME_EMAIL" : "HOSTING_EMAIL";
  let protectedText: string;
  try {
    protectedText = protectMailText(id, mail.text);
  } catch {
    return { status: "failed", message: "Envío detenido al proteger la copia del correo. Tu mensaje sigue en el formulario." };
  }
  const details = {
    ...metadata,
    subject: mail.subject,
    recipient: mail.to,
    protectedText,
  };

  try {
    const retryOf = !welcome && typeof metadata.retryOf === "string" ? metadata.retryOf : undefined;
    const existing = await reserveDelivery({
      id, userId, clientId, entityType,
      entityId: welcome ? clientId : id,
      action: `${prefix}_STARTED`,
      description: mail.subject,
      metadata: details,
    }, mail, retryOf);
    if (existing) {
      refreshClientMail(clientId);
      return existing;
    }
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
      return { status: "failed", message: "No se pudo registrar el intento. El correo sigue en el formulario." };
    }

    const previous = await prisma.activityLog.findFirst({
      where: { id, userId, clientId, entityType },
      select: { action: true, metadata: true },
    });
    if (previous?.action === `${prefix}_SENT`) {
      const values = previous.metadata as { recipient?: string } | null;
      return { status: "sent", message: `El envío ya fue aceptado para ${values?.recipient}.` };
    }
    if (previous?.action === "HOSTING_EMAIL_QUEUED") return retrying;
    if (previous?.action === `${prefix}_FAILED`) {
      return { status: "failed", failedId: id, message: "El intento anterior falló. Puedes volver a enviarlo." };
    }
    return pending;
  }

  return deliverClientMail({ id, clientId, mail, prefix, details }, false);
}

type ClientDelivery = Pick<ClientMailInput, "id" | "clientId" | "mail"> & {
  prefix: string;
  details: Record<string, string | number>;
};

// Only an unclaimed retry is known to have stopped before SMTP submission.
// The conditional update competes atomically with retryHostingMail's claim.
export async function expireHostingRetries(attempt?: { id: string; userId: string }) {
  return prisma.activityLog.updateMany({
    where: {
      ...attempt,
      action: "HOSTING_EMAIL_QUEUED",
      createdAt: { lt: new Date(Date.now() - hostingRetryWindow) },
    },
    data: { action: "HOSTING_EMAIL_FAILED" },
  });
}

async function retryHostingMail(delivery: ClientDelivery) {
  const { id } = delivery;
  await delay(3_000);
  const claim = await prisma.activityLog.updateMany({
    where: { id, action: "HOSTING_EMAIL_QUEUED" },
    data: { action: "HOSTING_EMAIL_STARTED" },
  });
  if (claim.count === 1) {
    await deliverClientMail(delivery, true);
  }
}

async function deliverClientMail(delivery: ClientDelivery, retry: boolean): Promise<ClientSendResult> {
  const { id, clientId, mail, prefix, details } = delivery;
  let result;
  try {
    result = await sendEmail(retry ? { ...mail, signal: AbortSignal.timeout(18_000) } : mail);
    if (!result.accepted.length) {
      throw Object.assign(new Error("Sin destinatarios aceptados."), { code: "EENVELOPE" });
    }
  } catch (error) {
    const failure = mailFailure(error);
    // Only retry a verified failure before SMTP submission. An ambiguous DATA
    // response may already have delivered this message.
    if (!retry && prefix === "HOSTING_EMAIL" && connectionFailedBeforeSending(error)) {
      const queued = await prisma.activityLog.updateMany({
        where: { id, action: "HOSTING_EMAIL_STARTED" },
        data: { action: "HOSTING_EMAIL_QUEUED" },
      });
      if (!queued.count) return pending;
      after(() => retryHostingMail(delivery));
      refreshClientMail(clientId);
      return retrying;
    }
    try {
      await prisma.activityLog.update({
        where: { id },
        data: {
          action: failure.status === "failed" ? `${prefix}_FAILED`
            : prefix === "HOSTING_EMAIL" ? "HOSTING_EMAIL_UNCONFIRMED" : "CLIENT_WELCOME_EMAIL_STARTED",
          metadata: { ...details, failure: failure.message },
        },
      });
    } catch {
      console.error("No se pudo registrar el resultado del envío", { id });
    }
    refreshClientMail(clientId);
    return failure.status === "failed" ? { ...failure, failedId: id } : failure;
  }

  try {
    await prisma.activityLog.update({
      where: { id },
      data: {
        action: `${prefix}_SENT`,
        metadata: { ...details, smtpMessageId: result.messageId },
      },
    });
  } catch {
    console.error("Correo aceptado con historial pendiente", { id });
    refreshClientMail(clientId);
    return { status: "sent", message: "El servidor aceptó el correo. El historial quedó por verificar." };
  }
  refreshClientMail(clientId);
  return { status: "sent", message: `Correo enviado a ${mail.to}.` };
}
