import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { connectionFailedBeforeSending, sendEmail } from "@/lib/mail";
import { protectMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

export type ClientSendResult = {
  status: "sent" | "failed" | "pending";
  message: string;
  queued?: boolean;
  failedId?: string;
  superseded?: boolean;
};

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
  const smtp = error as { code?: string; command?: string; responseCode?: number } | null;
  const code = smtp?.code;
  const responseCode = smtp?.responseCode ?? 0;
  if (connectionFailedBeforeSending(error) || code === "EDNS" || code === "ETLS") {
    return { status: "failed", message: "Falló la conexión con el servidor de correo antes del envío." };
  }
  if (code === "EAUTH" || code === "ECONFIG") {
    return { status: "failed", message: "Revisa la configuración y el acceso de la cuenta de envío." };
  }
  if (smtp?.command === "RCPT TO" && responseCode >= 500 && responseCode < 600) {
    return { status: "failed", message: "El servidor rechazó al destinatario. Confirma su dirección." };
  }
  if (responseCode >= 400 && responseCode < 500) {
    return { status: "failed", message: "El servidor rechazó el envío temporalmente. Vuelve a intentarlo más tarde." };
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

// The two operators may recover the same rejected email at the same time.
// Only the first new attempt can claim it. An earlier copy stays readable.
async function reserveDelivery(entry: Prisma.ActivityLogUncheckedCreateInput, retryOf?: string) {
  if (!retryOf) {
    await prisma.activityLog.create({ data: entry });
    return true;
  }
  return prisma.$transaction(async (tx) => {
    const where = {
      id: retryOf, clientId: entry.clientId ?? null,
      entityType: "HostingEmail", action: "HOSTING_EMAIL_FAILED",
    };
    const original = await tx.activityLog.findFirst({ where, select: { metadata: true } });
    const metadata = original?.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;

    // An HTTP replay with the same id must reach the existing idempotence check.
    if (metadata.retryId && metadata.retryId !== entry.id) return false;
    const claimed = await tx.activityLog.updateMany({
      where: { ...where, metadata: { equals: metadata } },
      data: { metadata: { ...metadata, retryId: entry.id } },
    });
    if (claimed.count !== 1) return false;
    await tx.activityLog.create({ data: entry });
    return true;
  });
}

export async function sendClientMail({
  id, clientId, userId, entityType, metadata, mail,
}: ClientMailInput): Promise<ClientSendResult> {
  const welcome = entityType === "ClientWelcomeEmail";
  const prefix = welcome ? "CLIENT_WELCOME_EMAIL" : "HOSTING_EMAIL";
  const details = {
    ...metadata,
    subject: mail.subject,
    recipient: mail.to,
    protectedText: protectMailText(id, mail.text),
  };

  try {
    const retryOf = !welcome && typeof metadata.retryOf === "string" ? metadata.retryOf : undefined;
    const reserved = await reserveDelivery({
      id, userId, clientId, entityType,
      entityId: welcome ? clientId : id,
      action: `${prefix}_STARTED`,
      description: mail.subject,
      metadata: details,
    }, retryOf);
    if (!reserved) {
      refreshClientMail(clientId);
      return {
        status: "failed", superseded: true,
        message: "Este borrador ya se reintentó o dejó de estar disponible. Consulta el último envío en el historial.",
      };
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
      createdAt: { lt: new Date(Date.now() - 30_000) },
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
