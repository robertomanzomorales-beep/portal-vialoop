import "server-only";

import type { SupportRequest } from "@/generated/prisma/client";
import { maskMailCredentials, openMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";
import { supportFromAddress } from "@/lib/support-email";
import { extractSupportBody, type SupportEnvelope } from "@/lib/support-reply";

type Ticket = Pick<SupportRequest, "number" | "subject" | "requesterEmail" | "requesterName"> & {
  client: { mainContactName: string | null; email: string | null } | null;
};

export function replyEnvelope(ticket: Ticket): SupportEnvelope {
  return {
    number: ticket.number,
    subject: maskMailCredentials(ticket.subject.replace(/\s+/g, " ").trim()),
    from: supportFromAddress(),
    contact: ticket.requesterEmail ? ticket.requesterName : ticket.client?.mainContactName ?? null,
    email: ticket.requesterEmail || ticket.client?.email || "",
  };
}

export const ticketChanged = "La solicitud cambió. Comprueba la última respuesta, el destinatario y el estado antes de enviar.";

type Reservation = {
  id: string;
  request: Pick<SupportRequest, "id" | "clientId" | "projectId" | "updatedAt">;
  userId: string;
  metadata: { fromEmail: string; subject: string; recipientEmail: string; protectedText: string; status: string };
  body: string;
};

// Serialize the decision to send, including simultaneous attempts with different IDs.
// The lock is released before the mail server is contacted.
export async function reserveReply({ id, request, userId, metadata, body }: Reservation) {
  return prisma.$transaction(async tx => {
    const [current] = await tx.$queryRaw<{ updatedAt: Date }[]>`
      SELECT "updatedAt" FROM "SupportRequest" WHERE id = ${request.id} FOR UPDATE
    `;
    const previous = await tx.activityLog.findUnique({
      where: { id }, select: { action: true, userId: true, clientId: true, supportRequestId: true },
    });
    if (previous && (previous.userId !== userId || previous.clientId !== request.clientId ||
        previous.supportRequestId !== request.id)) {
      return { error: "Este intento pertenece a otra solicitud o sesión. Vuelve a abrir la ficha." };
    }
    if (previous && previous.action !== "SUPPORT_REPLY_FAILED") return { replay: true };
    if (!current || current.updatedAt.getTime() !== request.updatedAt.getTime()) return { error: ticketChanged };

    const recent = await tx.activityLog.findMany({
      where: {
        supportRequestId: request.id, clientId: request.clientId,
        OR: [
          { action: { in: ["SUPPORT_REPLY_SENDING", "SUPPORT_REPLY_UNCONFIRMED"] } },
          { action: { in: ["SUPPORT_REPLY_ACCEPTED", "SUPPORT_REPLY_SENT"] },
            createdAt: { gte: new Date(Date.now() - 120_000) } },
        ],
      },
      select: { id: true, action: true, createdAt: true, metadata: true },
    });
    for (const entry of recent) {
      if (entry.action === "SUPPORT_REPLY_SENDING" && Date.now() - entry.createdAt.getTime() < 65_000) {
        return { error: "Hay una respuesta en curso para esta solicitud. Tu texto sigue en el editor." };
      }
      const copy = entry.metadata as { recipientEmail?: string; protectedText?: string } | null;
      if (!copy?.protectedText || copy.recipientEmail !== metadata.recipientEmail) continue;
      const saved = openMailText(entry.id, copy.protectedText);
      if (!saved || extractSupportBody(saved)?.replace(/\r\n?/g, "\n") !== body.replace(/\r\n?/g, "\n")) continue;
      if (entry.action === "SUPPORT_REPLY_SENT" || entry.action === "SUPPORT_REPLY_ACCEPTED") {
        return { error: "El servidor ya aceptó esta respuesta para el mismo destinatario. Puedes verla en el historial." };
      }
      return { error: "Esta respuesta ya figura en el historial con envío por confirmar. Evitamos enviarla dos veces." };
    }

    const data = {
      userId, clientId: request.clientId, projectId: request.projectId, supportRequestId: request.id,
      entityType: "SupportRequest", entityId: request.id, action: "SUPPORT_REPLY_SENDING",
      description: "Envío de actualización iniciado.", metadata,
    };
    if (previous) {
      await tx.activityLog.update({ where: { id, action: "SUPPORT_REPLY_FAILED" }, data: { ...data, createdAt: new Date() } });
    } else {
      await tx.activityLog.create({ data: { id, ...data } });
    }
    return { reserved: true };
  });
}
