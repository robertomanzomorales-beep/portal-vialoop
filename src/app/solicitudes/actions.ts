"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { requireAdmin, requireUser, type CurrentUser } from "@/lib/auth";
import { mailFailure, refreshClientMail } from "@/lib/client-mail";
import { deliverVialoopMail } from "@/lib/mail";
import { getSupportSmtpConnection } from "@/lib/support-email";
import { extractSupportBody, supportReplyContent } from "@/lib/support-reply";
import { replyEnvelope, reserveReply, ticketChanged } from "./reply-delivery";
import { maskMailCredentials, openMailText, protectMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

type SupportPriority =
  | "LOW"
  | "NORMAL"
  | "HIGH"
  | "URGENT";

type SupportStatus =
  | "RECEIVED"
  | "UNDER_REVIEW"
  | "WAITING_FOR_CLIENT"
  | "APPROVED"
  | "IN_PROGRESS"
  | "READY_FOR_REVIEW"
  | "COMPLETED"
  | "REJECTED"
  | "OUT_OF_SCOPE";

const validAttemptId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

const allowedPriorities: SupportPriority[] = [
  "LOW",
  "NORMAL",
  "HIGH",
  "URGENT",
];

const allowedStatuses: SupportStatus[] = [
  "RECEIVED",
  "UNDER_REVIEW",
  "WAITING_FOR_CLIENT",
  "APPROVED",
  "IN_PROGRESS",
  "READY_FOR_REVIEW",
  "COMPLETED",
  "REJECTED",
  "OUT_OF_SCOPE",
];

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

function deliveryDate(formData: FormData) {
  const value = getOptionalString(formData, "estimatedDelivery");
  if (!value) return null;
  const date = new Date(value + "T12:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return "Indica una fecha de entrega válida.";
  }
  return date;
}

function getStatusLabel(status: string) {
  const labels: Record<string, string> = {
    RECEIVED: "Recibida",
    UNDER_REVIEW: "En revisión",
    WAITING_FOR_CLIENT: "Esperando cliente",
    APPROVED: "Aprobada",
    IN_PROGRESS: "En proceso",
    READY_FOR_REVIEW: "Lista para revisión",
    COMPLETED: "Completada",
    REJECTED: "Rechazada",
    OUT_OF_SCOPE: "Fuera de alcance",
  };

  return labels[status] ?? status;
}

function getPriorityLabel(priority: string) {
  const labels: Record<string, string> = {
    LOW: "Baja",
    NORMAL: "Normal",
    HIGH: "Alta",
    URGENT: "Urgente",
  };

  return labels[priority] ?? priority;
}

export async function createSupportRequest(
  submissionId: string,
  formData: FormData,
) {
  const user = await requireUser();

  if (!validAttemptId.test(submissionId)) return "Actualiza la página para crear la solicitud.";
  const clientId = getOptionalString(formData, "clientId");
  const projectId = getOptionalString(formData, "projectId");
  const subject = getOptionalString(formData, "subject");
  const description = getOptionalString(formData, "description");
  const priority = getOptionalString(formData, "priority") as SupportPriority;
  const estimatedDelivery = deliveryDate(formData);
  const internalNotes = getOptionalString(formData, "internalNotes");
  if (!clientId) return "Selecciona un cliente.";
  if (!subject || subject.length > 160) return "Escribe un asunto de hasta 160 caracteres.";
  if (!description) return "Escribe una descripción de la solicitud.";
  if (!allowedPriorities.includes(priority)) return "Selecciona una prioridad válida.";
  if (typeof estimatedDelivery === "string") return estimatedDelivery;

  const client = await prisma.client.findUnique({
    where: {
      id: clientId,
    },
    select: {
      id: true,
      businessName: true,
    },
  });

  if (!client) {
    return "El cliente seleccionado no existe.";
  }

  if (projectId) {
    const project = await prisma.project.findUnique({
      where: {
        id: projectId,
      },
      select: {
        id: true,
        clientId: true,
      },
    });

    if (!project) {
      return "El proyecto seleccionado no existe.";
    }

    if (project.clientId !== clientId) {
      return "El proyecto seleccionado no pertenece al cliente indicado.";
    }
  }

  const request = await prisma.$transaction(
    async (transaction) => {
      const createdRequest =
        await transaction.supportRequest.create({
          data: {
            id: submissionId,
            createdById: user.id,
            clientId,
            projectId,
            subject,
            description,
            priority,
            status: "RECEIVED",
            estimatedDelivery,
            internalNotes,
          },
        });

      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId,
          projectId,
          supportRequestId: createdRequest.id,
          action: "SUPPORT_REQUEST_CREATED",
          entityType: "SupportRequest",
          entityId: createdRequest.id,
          description: `Solicitud #${createdRequest.number
            .toString()
            .padStart(4, "0")} creada para ${client.businessName}.`,
          metadata: {
            subject,
            priority,
            status: "RECEIVED",
          },
        },
      });

      return createdRequest;
    },
  ).catch(async (error) => {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    const saved = await prisma.supportRequest.findFirst({
      where: { id: submissionId, createdById: user.id, clientId },
      select: { id: true },
    });
    if (!saved) throw error;
    return saved;
  });

  revalidatePath("/");
  revalidatePath("/solicitudes");
  revalidatePath(`/clientes/${clientId}`);

  redirect(
    `/solicitudes/${request.id}?resultado=creada`,
  );
}

export async function updateSupportRequest(
  requestId: string,
  formData: FormData,
) {
  const user = await requireUser();

  const existingRequest =
    await prisma.supportRequest.findUnique({
      where: {
        id: requestId,
      },
      select: {
        id: true,
        number: true,
        clientId: true,
        projectId: true,
        status: true,
        priority: true,
        assignedToId: true,
        estimatedDelivery: true,
        completedAt: true,
        updatedAt: true,
        internalNotes: true,
        assignedTo: {
          select: {
            name: true,
          },
        },
      },
    });

  if (!existingRequest) {
    return "La solicitud seleccionada no existe.";
  }

  const version = getOptionalString(formData, "version");
  const conflict = "/solicitudes/" + encodeURIComponent(requestId) + "?resultado=cambio-reciente";
  if (version && version !== existingRequest.updatedAt.toISOString()) redirect(conflict);

  const status = getOptionalString(formData, "status") as SupportStatus;
  const priority = getOptionalString(formData, "priority") as SupportPriority;
  if (!allowedStatuses.includes(status)) return "Selecciona un estado válido.";
  if (!allowedPriorities.includes(priority)) return "Selecciona una prioridad válida.";

  const clientId = getOptionalString(
    formData,
    "clientId",
  );

  const projectId = getOptionalString(
    formData,
    "projectId",
  );

  const assignedToId = getOptionalString(
    formData,
    "assignedToId",
  );

  const estimatedDelivery = deliveryDate(formData);
  if (typeof estimatedDelivery === "string") return estimatedDelivery;

  const internalNotes = getOptionalString(
    formData,
    "internalNotes",
  );

  let assignedUser:
    | {
        id: string;
        name: string;
      }
    | null = null;

  if (assignedToId && assignedToId !== existingRequest.assignedToId) {
    assignedUser = await prisma.user.findFirst({
      where: {
        id: assignedToId,
        active: true,
        role: {
          in: ["ADMIN", "COLLABORATOR"],
        },
      },
      select: {
        id: true,
        name: true,
      },
    });

    if (!assignedUser) {
      return "El responsable seleccionado no existe o no está activo.";
    }
  }

  if (clientId) {
    const client = await prisma.client.findUnique({
      where: {
        id: clientId,
      },
      select: {
        id: true,
      },
    });

    if (!client) {
      return "El cliente seleccionado no existe.";
    }
  }

  if (projectId) {
    const project = await prisma.project.findUnique({
      where: {
        id: projectId,
      },
      select: {
        id: true,
        clientId: true,
      },
    });

    if (!project) {
      return "El proyecto seleccionado no existe.";
    }

    if (!clientId || project.clientId !== clientId) {
      return "El proyecto seleccionado no pertenece al cliente indicado.";
    }
  }

  const completedAt =
    status === "COMPLETED"
      ? existingRequest.completedAt ?? new Date()
      : null;

  const changes: string[] = [];

  if (existingRequest.status !== status) {
    changes.push(
      `Estado: ${getStatusLabel(
        existingRequest.status,
      )} → ${getStatusLabel(status)}`,
    );
  }

  if (existingRequest.clientId !== clientId) {
    changes.push("Cliente asociado actualizado");
  }

  if (existingRequest.projectId !== projectId) {
    changes.push("Proyecto asociado actualizado");
  }

  if (existingRequest.priority !== priority) {
    changes.push(
      `Prioridad: ${getPriorityLabel(
        existingRequest.priority,
      )} → ${getPriorityLabel(priority)}`,
    );
  }

  if (
    existingRequest.assignedToId !== assignedToId
  ) {
    changes.push(
      `Responsable: ${
        existingRequest.assignedTo?.name ??
        "Sin asignar"
      } → ${assignedUser?.name ?? "Sin asignar"}`,
    );
  }

  const previousDate =
    existingRequest.estimatedDelivery?.toISOString() ??
    null;

  const nextDate =
    estimatedDelivery?.toISOString() ?? null;

  if (previousDate !== nextDate) {
    changes.push("Fecha estimada actualizada");
  }

  if (
    existingRequest.internalNotes !== internalNotes
  ) {
    changes.push("Notas internas actualizadas");
  }

  if (!changes.length) return "La solicitud ya tiene estos datos. No hay cambios para guardar.";
  const description = changes.join(". ");

  const saved = await prisma.$transaction(
    async (transaction) => {
      const result = await transaction.supportRequest.updateMany({
        where: {
          id: requestId,
          updatedAt: existingRequest.updatedAt,
        },
        data: {
          clientId,
          projectId,
          status,
          priority,
          assignedToId,
          estimatedDelivery,
          internalNotes,
          completedAt,
        },
      });
      if (!result.count) return false;

      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId,
          projectId,
          supportRequestId: requestId,
          action: "SUPPORT_REQUEST_UPDATED",
          entityType: "SupportRequest",
          entityId: requestId,
          description,
          metadata: {
            previousStatus: existingRequest.status,
            status,
            previousClientId: existingRequest.clientId,
            clientId,
            previousProjectId: existingRequest.projectId,
            projectId,
            previousPriority:
              existingRequest.priority,
            priority,
            previousAssignedToId:
              existingRequest.assignedToId,
            assignedToId,
            previousEstimatedDelivery:
              previousDate,
            estimatedDelivery: nextDate,
          },
        },
      });
      return true;
    },
  );
  if (!saved) redirect(conflict);


  revalidatePath("/");
  revalidatePath("/solicitudes");
  revalidatePath(`/solicitudes/${requestId}`);

  if (existingRequest.clientId) {
    revalidatePath(
      `/clientes/${existingRequest.clientId}`,
    );
  }


  if (
    clientId &&
    clientId !== existingRequest.clientId
  ) {
    revalidatePath(`/clientes/${clientId}`);
  }

  redirect(
    `/solicitudes/${requestId}?resultado=actualizada`,
  );
}

export async function addSupportComment(
  submissionId: string,
  requestId: string,
  formData: FormData,
) {
  const user = await requireUser();

  if (!validAttemptId.test(submissionId)) return "Actualiza la página para agregar el comentario.";
  const message = getOptionalString(formData, "message");
  if (!message) return "Escribe un comentario antes de guardarlo.";

  const authorName = user.name;
  const internal =
    formData.get("internal") === "on";

  const request =
    await prisma.supportRequest.findUnique({
      where: {
        id: requestId,
      },
      select: {
        id: true,
        clientId: true,
        projectId: true,
      },
    });

  if (!request) {
    return "La solicitud seleccionada no existe.";
  }

  await prisma.$transaction(
    async (transaction) => {
      await transaction.supportComment.create({
        data: {
          id: submissionId,
          supportRequestId: requestId,
          authorName,
          authorType: user.role,
          message: maskMailCredentials(message),
          internal,
        },
      });

      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId: request.clientId,
          projectId: request.projectId,
          supportRequestId: requestId,
          action: "SUPPORT_COMMENT_CREATED",
          entityType: "SupportComment",
          description: internal
            ? `${authorName} agregó un comentario interno.`
            : `${authorName} agregó un comentario visible.`,
          metadata: {
            authorName,
            internal,
          },
        },
      });
    },
  ).catch(async (error) => {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    const saved = await prisma.supportComment.count({ where: { id: submissionId, supportRequestId: requestId } });
    if (!saved) throw error;
  });

  revalidatePath("/");
  revalidatePath("/solicitudes");
  revalidatePath(`/solicitudes/${requestId}`);

  if (request.clientId) {
    revalidatePath(`/clientes/${request.clientId}`);
  }

  return "";
}

export type SupportReplyState = {
  status: "idle" | "error" | "uncertain" | "sent" | "sentPendingHistory";
  message: string;
  attemptId?: string;
  requestStatus?: SupportStatus;
};

const replyUncertain: SupportReplyState = {
  status: "uncertain",
  message: "El envío está por confirmar. Revisa el historial de la solicitud antes de repetirlo.",
};

const replyHistoryPending: SupportReplyState = {
  status: "sentPendingHistory",
  message: "El servidor ya aceptó el correo. Completa el registro en la solicitud sin volver a enviarlo.",
};

function replySent(recipient: string, requestStatus: SupportStatus): SupportReplyState {
  return {
    status: "sent",
    message: `Actualización enviada a ${recipient} y registrada en el historial.`,
    attemptId: randomUUID(),
    requestStatus,
  };
}

type SupportReceipt = {
  recipientEmail: string;
  fromEmail: string;
  subject: string;
  protectedText: string;
  messageId: string;
  status: SupportStatus;
  version?: string;
  acceptedAt: string;
};

async function registerSupportReply(
  logId: string,
  request: { id: string; clientId: string | null; completedAt: Date | null; status: SupportStatus },
  user: CurrentUser,
  receipt: SupportReceipt,
  message: string,
  source: "SUPPORT_REPLY_SENDING" | "SUPPORT_REPLY_ACCEPTED",
): Promise<SupportReplyState> {
  const { messageId, subject, fromEmail, recipientEmail, status } = receipt;
  const acceptedAt = new Date(receipt.acceptedAt);
  const applied = await prisma.$transaction(async tx => {
    // Reserve one journal entry even if two tabs try to complete the same reply.
    const [ticket] = await tx.$queryRaw<{ clientId: string | null; updatedAt: Date }[]>`
      SELECT "clientId", "updatedAt" FROM "SupportRequest" WHERE id = ${request.id} FOR UPDATE
    `;
    if (!ticket || ticket.clientId !== request.clientId) throw new Error(ticketChanged);
    const commentId = randomUUID();
    // Older receipts have no version. Keep the current status in that case.
    const applyStatus = receipt.version === ticket.updatedAt.toISOString();
    const recorded = await tx.activityLog.updateMany({
      where: {
        id: logId, userId: user.id, action: source,
        supportRequestId: request.id, clientId: request.clientId,
      },
      data: {
        action: "SUPPORT_REPLY_SENT",
        description: applyStatus
          ? user.name + " respondió al cliente y actualizó el estado a " + getStatusLabel(status) + "."
          : user.name + " respondió al cliente. Se conservó el estado actual de la solicitud.",
        metadata: { ...receipt, commentId },
      },
    });
    if (!recorded.count) {
      const sent = await tx.activityLog.findFirst({
        where: { id: logId, action: "SUPPORT_REPLY_SENT", userId: user.id, supportRequestId: request.id },
      });
      if (!sent) throw new Error(ticketChanged);
      return false;
    }
    if (applyStatus) {
      await tx.supportRequest.update({
        where: { id: request.id },
        data: { status, completedAt: status === "COMPLETED" ? request.completedAt ?? acceptedAt : null },
      });
    }
    await tx.supportComment.create({
      data: {
        id: commentId, supportRequestId: request.id, authorName: user.name, authorType: user.role,
        message: maskMailCredentials(message), internal: false, createdAt: acceptedAt,
      },
    });
    await tx.supportEmailMessage.create({
      data: {
        supportRequestId: request.id, providerMessageId: messageId, internetMessageId: messageId,
        direction: "OUTBOUND", fromEmail, toEmail: recipientEmail, subject,
        automaticReplyRequired: false, receivedAt: acceptedAt, createdAt: acceptedAt,
      },
    });
    return applyStatus;
  });

  refreshClientMail(request.clientId);
  revalidatePath("/solicitudes");
  revalidatePath("/solicitudes/" + request.id);
  revalidatePath("/");
  if (applied) return replySent(recipientEmail, status);
  return {
    status: "sent", attemptId: randomUUID(),
    message: "Respuesta registrada para " + recipientEmail + ". Se conservó el estado actual de la solicitud.",
  };
}

export async function recoverSupportReply(requestId: string, logId: string) {
  const user = await requireUser();
  const latest = await prisma.activityLog.findFirst({
    where: { supportRequestId: requestId, action: { startsWith: "SUPPORT_REPLY_" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true, userId: true, clientId: true, action: true, metadata: true,
      supportRequest: { select: { clientId: true } },
    },
  });
  if (!latest || latest.id !== logId || latest.userId !== user.id ||
      latest.clientId !== latest.supportRequest?.clientId || latest.action !== "SUPPORT_REPLY_FAILED") return null;

  const metadata = latest.metadata as { protectedText?: string; recipientEmail?: string; status?: SupportStatus } | null;
  if (!metadata?.protectedText || !metadata.recipientEmail || !metadata.status || !allowedStatuses.includes(metadata.status)) return null;
  const text = openMailText(logId, metadata.protectedText);
  if (!text) return null;

  const body = extractSupportBody(text);
  if (!body) return null;

  const prefix = "support-reply-" + requestId + "-";
  const originalId = logId.startsWith(prefix) ? logId.slice(prefix.length) : "";
  return {
    attemptId: validAttemptId.test(originalId) ? originalId : undefined,
    recipient: metadata.recipientEmail,
    status: metadata.status,
    body: maskMailCredentials(body),
  };
}

export async function checkSupportReply(requestId: string, attemptId: string): Promise<SupportReplyState> {
  const user = await requireUser();
  const entry = await prisma.activityLog.findFirst({
    where: {
      id: "support-reply-" + requestId + "-" + attemptId,
      supportRequestId: requestId, userId: user.id,
    },
    select: {
      id: true, action: true, metadata: true, createdAt: true, clientId: true,
      supportRequest: { select: { id: true, clientId: true, status: true, completedAt: true } },
    },
  });
  const metadata = entry?.metadata as (SupportReceipt & { failure?: string }) | null;
  if (entry?.action === "SUPPORT_REPLY_SENT" && metadata?.recipientEmail && entry.supportRequest) {
    return replySent(metadata.recipientEmail, entry.supportRequest.status);
  }
  if (entry?.action === "SUPPORT_REPLY_ACCEPTED") {
    const pending = { ...replyHistoryPending, attemptId };
    if (!entry.supportRequest || entry.clientId !== entry.supportRequest.clientId ||
        !metadata?.protectedText || !metadata.messageId || !metadata.recipientEmail ||
        !metadata.fromEmail || !metadata.subject || !allowedStatuses.includes(metadata.status)) return pending;
    const text = openMailText(entry.id, metadata.protectedText);
    const body = text && extractSupportBody(text);
    if (!body) return pending;
    const receipt = { ...metadata, acceptedAt: metadata.acceptedAt ?? entry.createdAt.toISOString() };
    try {
      return await registerSupportReply(entry.id, entry.supportRequest, user, receipt, body, "SUPPORT_REPLY_ACCEPTED");
    } catch {
      return pending;
    }
  }
  if (entry?.action === "SUPPORT_REPLY_FAILED") {
    return { status: "error", attemptId, message: metadata?.failure || "El correo no se envió. Puedes volver a intentarlo." };
  }
  if (!entry) {
    return { status: "error", attemptId, message: "No se registró el intento. Puedes reintentar desde este formulario." };
  }
  return { ...replyUncertain, attemptId };
}

export async function completeSupportReplyRecord(requestId: string, logId: string) {
  const prefix = "support-reply-" + requestId + "-";
  if (!logId.startsWith(prefix)) return "No se pudo identificar el envío.";
  const result = await checkSupportReply(requestId, logId.slice(prefix.length));
  if (result.status !== "sent") return "Sigue pendiente el registro. Vuelve a completarlo más tarde.";
  revalidatePath("/solicitudes/" + requestId);
  return "";
}

export async function sendSupportReply(
  requestId: string,
  _previousState: SupportReplyState,
  formData: FormData,
): Promise<SupportReplyState> {
  const user = await requireUser();
  const attemptId = getOptionalString(formData, "attemptId");
  const recipient = getOptionalString(formData, "recipientEmail")?.toLowerCase();
  const message = getOptionalString(formData, "message");
  const status = getOptionalString(formData, "status") as SupportStatus | null;

  if (!attemptId || !validAttemptId.test(attemptId)) {
    return { status: "error", message: "El formulario debe actualizarse. Copia la respuesta antes de recargar la solicitud." };
  }
  if (!recipient || recipient.length > 254 || !/^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+\.[a-z]{2,}$/i.test(recipient)) {
    return { status: "error", message: "Ingresa una única dirección de correo válida." };
  }
  if (!message || !status || !allowedStatuses.includes(status)) {
    return { status: "error", message: "Escribe una respuesta y selecciona un estado válido." };
  }

  if (message.includes("[oculta]")) {
    return { status: "error", message: "Revisa los datos marcados como [oculta] antes de enviar la respuesta." };
  }

  const logId = `support-reply-${requestId}-${attemptId}`;
  const statusLabel = getStatusLabel(status);
  let metadata;
  let content;
  let request;
  let connection;
  try {
    request = await prisma.supportRequest.findUnique({
      where: { id: requestId },
      include: {
        client: { select: { mainContactName: true, email: true } },
        emailMessages: {
          where: { direction: "INBOUND", fromEmail: { equals: recipient, mode: "insensitive" }, internetMessageId: { not: null } },
          orderBy: { createdAt: "desc" }, take: 1, select: { internetMessageId: true },
        },
      },
    });
    if (!request) return { status: "error", message: "La solicitud seleccionada ya no existe." };
    if (getOptionalString(formData, "version") !== request.updatedAt.toISOString()) {
      return { status: "error", message: ticketChanged, requestStatus: request.status };
    }

    const envelope = replyEnvelope(request);
    content = supportReplyContent(envelope, recipient, statusLabel, message);
    metadata = {
      recipientEmail: recipient,
      fromEmail: envelope.from,
      status,
      subject: content.subject,
      protectedText: protectMailText(logId, content.text),
    };
    try {
      connection = getSupportSmtpConnection();
    } catch {
      return { status: "error", message: "Falta configurar el correo de Soporte. Tu respuesta sigue en el formulario." };
    }
    const reservation = await reserveReply({ id: logId, userId: user.id, request, metadata, body: message });
    if (reservation.replay) return checkSupportReply(requestId, attemptId);
    if (reservation.error) return { status: "error", message: reservation.error, attemptId };
  } catch (error) {
    console.error("No se pudo preparar la respuesta de soporte", { requestId, attemptId, errorName: error instanceof Error ? error.name : undefined });
    return { status: "error", message: "No pudimos preparar el envío. Tu respuesta sigue en el formulario." };
  }

  const { fromEmail } = metadata;
  const inboundId = request.emailMessages[0]?.internetMessageId?.trim();
  const parent = inboundId && /^<[^<>\s]+@[^<>\s]+>$/.test(inboundId) ? inboundId : undefined;
  let messageId: string;
  try {
    const result = await deliverVialoopMail(connection, {
      ...content,
      to: recipient,
      from: { name: "Soporte Hosting Vialoop", address: fromEmail },
      replyTo: fromEmail,
      inReplyTo: parent,
      references: parent ? [parent] : undefined,
    });

    if (result.accepted.length === 0) {
      throw Object.assign(new Error("El servidor no aceptó el destinatario."), { code: "EENVELOPE", command: "RCPT TO" });
    }
    if (!result.messageId) throw new Error("Falta el identificador de confirmación.");
    messageId = result.messageId;
  } catch (error) {
    const smtp = error as { code?: string; command?: string; responseCode?: number; timeoutType?: string } | null;
    const code = smtp?.code;
    const responseCode = smtp?.responseCode ?? 0;
    const failure = mailFailure(error);
    const rejected = failure.status === "failed";
    const description = failure.message;

    console.error("Resultado del envío de soporte", {
      requestId, attemptId, code, command: smtp?.command, responseCode, timeoutType: smtp?.timeoutType,
    });

    try {
      await prisma.activityLog.update({
        where: { id: logId },
        data: {
          action: rejected ? "SUPPORT_REPLY_FAILED" : "SUPPORT_REPLY_UNCONFIRMED",
          description: rejected ? description : replyUncertain.message,
          metadata: { ...metadata, failure: failure.message },
        },
      });
    } catch {
      console.error("No se pudo registrar el resultado del envío de soporte", { requestId, attemptId });
      return { ...replyUncertain, attemptId };
    }

    refreshClientMail(request.clientId);
    return rejected
      ? { status: "error", message: description + " Tu respuesta sigue en el formulario.", attemptId }
      : { ...replyUncertain, attemptId };
  }

  const receipt = {
    ...metadata, messageId, version: request.updatedAt.toISOString(), acceptedAt: new Date().toISOString(),
  };
  try {
    return await registerSupportReply(logId, request, user, receipt, message, "SUPPORT_REPLY_SENDING");
  } catch {
    console.error("Correo de soporte aceptado con historial pendiente", { requestId, attemptId });
    try {
      await prisma.activityLog.updateMany({
        where: { id: logId, action: "SUPPORT_REPLY_SENDING" },
        data: {
          action: "SUPPORT_REPLY_ACCEPTED",
          description: replyHistoryPending.message,
          metadata: receipt,
        },
      });
      // Retry only the journal. The provider already accepted the message.
      return await checkSupportReply(requestId, attemptId);
    } catch {
      console.error("No se pudo registrar la aceptación del correo de soporte", { requestId, attemptId });
      return { ...replyHistoryPending, attemptId };
    } finally {
      refreshClientMail(request.clientId);
      revalidatePath("/solicitudes/" + requestId);
    }
  }
}

export async function deleteSupportRequest(
  requestId: string,
): Promise<never> {
  const user = await requireAdmin();

  const request =
    await prisma.supportRequest.findUnique({
      where: {
        id: requestId,
      },
      select: {
        id: true,
        number: true,
        clientId: true,
        projectId: true,
      },
    });

  if (!request) {
    redirect(
      "/solicitudes?resultado=no-encontrada",
    );
  }

  await prisma.$transaction(
    async (transaction) => {
      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId: request.clientId,
          projectId: request.projectId,
          action: "SUPPORT_REQUEST_DELETED",
          entityType: "SupportRequest",
          entityId: request.id,
          description: `La solicitud #${request.number
            .toString()
            .padStart(4, "0")} fue eliminada como spam o registro no válido.`,
        },
      });

      await transaction.supportRequest.delete({
        where: {
          id: request.id,
        },
      });
    },
  );

  revalidatePath("/");
  revalidatePath("/solicitudes");

  if (request.clientId) {
    revalidatePath(
      `/clientes/${request.clientId}`,
    );
  }

  redirect(
    `/solicitudes?resultado=eliminada&numero=${request.number}`,
  );
}
