"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { requireAdmin, requireUser } from "@/lib/auth";
import { mailFailure, refreshClientMail } from "@/lib/client-mail";
import { sendEmail } from "@/lib/mail";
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

  const authorName =
    getOptionalString(formData, "authorName") ??
    user.name;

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
          message,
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

  redirect(
    `/solicitudes/${requestId}?resultado=comentario`,
  );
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
  message: "El servidor aceptó el correo. El historial y el estado de la solicitud están por confirmar.",
};

function replySent(recipient: string, requestStatus: SupportStatus): SupportReplyState {
  return {
    status: "sent",
    message: `Actualización enviada a ${recipient} y registrada en el historial.`,
    attemptId: randomUUID(),
    requestStatus,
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

  // Remove the same greeting and signature added by sendSupportReply.
  const start = text.indexOf("\n\n");
  const end = text.lastIndexOf("\n\nEstado de la solicitud:");
  if (start < 0 || end <= start + 2) return null;

  const prefix = "support-reply-" + requestId + "-";
  const originalId = logId.startsWith(prefix) ? logId.slice(prefix.length) : "";
  return {
    attemptId: validAttemptId.test(originalId) ? originalId : undefined,
    recipient: metadata.recipientEmail,
    status: metadata.status,
    body: maskMailCredentials(text.slice(start + 2, end)),
  };
}

export async function checkSupportReply(requestId: string, attemptId: string): Promise<SupportReplyState> {
  const user = await requireUser();
  const entry = await prisma.activityLog.findFirst({
    where: {
      id: "support-reply-" + requestId + "-" + attemptId,
      supportRequestId: requestId, userId: user.id,
    },
    select: { action: true, metadata: true, supportRequest: { select: { status: true } } },
  });
  const metadata = entry?.metadata as { recipientEmail?: string; failure?: string } | null;
  if (entry?.action === "SUPPORT_REPLY_SENT" && metadata?.recipientEmail && entry.supportRequest) {
    return replySent(metadata.recipientEmail, entry.supportRequest.status);
  }
  if (entry?.action === "SUPPORT_REPLY_ACCEPTED") return replyHistoryPending;
  if (entry?.action === "SUPPORT_REPLY_FAILED") {
    return { status: "error", attemptId, message: metadata?.failure || "El correo no se envió. Puedes volver a intentarlo." };
  }
  return { ...replyUncertain, attemptId };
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
  let text: string;
  let request;
  try {
    request = await prisma.supportRequest.findUnique({
      where: { id: requestId },
      include: { client: { select: { businessName: true } } },
    });
    if (!request) return { status: "error", message: "La solicitud seleccionada ya no existe." };

    const version = getOptionalString(formData, "version");
    if (version && version !== request.updatedAt.toISOString()) {
      return { status: "error", message: "La solicitud cambió. Comprueba el estado y el destinatario antes de volver a enviar.", requestStatus: request.status };
    }

    const requestCode = `#${request.number.toString().padStart(4, "0")}`;
    text = [
      `Estimado/a ${request.requesterName ?? request.client?.businessName ?? "cliente"}:`,
      "",
      message,
      "",
      `Estado de la solicitud: ${statusLabel}`,
      `Número de atención: ${requestCode}`,
      "",
      "Soporte Hosting Vialoop",
      "hosting@vialoop.cl",
    ].join("\n");
    metadata = {
      recipientEmail: recipient,
      status,
      subject: `[Atención ${requestCode}] ${request.subject}`,
      protectedText: protectMailText(logId, text),
    };

    try {
      await prisma.activityLog.create({
        data: {
          id: logId,
          userId: user.id,
          clientId: request.clientId,
          projectId: request.projectId,
          supportRequestId: request.id,
          action: "SUPPORT_REPLY_SENDING",
          entityType: "SupportRequest",
          entityId: request.id,
          description: "Envío de actualización iniciado.",
          metadata,
        },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;

      const previous = await prisma.activityLog.findUnique({
        where: { id: logId },
        select: { action: true },
      });
      if (previous?.action === "SUPPORT_REPLY_SENT") return checkSupportReply(requestId, attemptId);
      if (previous?.action === "SUPPORT_REPLY_ACCEPTED") return replyHistoryPending;
      if (previous?.action !== "SUPPORT_REPLY_FAILED") return { ...replyUncertain, attemptId };

      const retried = await prisma.activityLog.updateMany({
        where: { id: logId, action: "SUPPORT_REPLY_FAILED", userId: user.id, clientId: request.clientId },
        data: {
          userId: user.id,
          clientId: request.clientId,
          createdAt: new Date(),
          action: "SUPPORT_REPLY_SENDING",
          description: "Reintento de actualización iniciado.",
          metadata,
        },
      });
      if (retried.count !== 1) return { ...replyUncertain, attemptId };
    }
  } catch (error) {
    console.error("No se pudo preparar la respuesta de soporte", { requestId, attemptId, errorName: error instanceof Error ? error.name : undefined });
    return { status: "error", message: "No pudimos preparar el envío. Tu respuesta sigue en el formulario." };
  }

  const { subject } = metadata;
  let messageId: string;
  try {
    const result = await sendEmail({
      to: recipient,
      subject,
      text,
      fromEmail: "hosting@vialoop.cl",
      fromName: "Soporte Hosting Vialoop",
      replyTo: "hosting@vialoop.cl",
      mailAccount: "default",
      retryOnSmtpConnectionFailure: true,
      signal: AbortSignal.timeout(25_000),
    });

    if (result.accepted.length === 0) {
      throw Object.assign(new Error("El servidor no aceptó el destinatario."), { code: "EENVELOPE", command: "RCPT TO" });
    }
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

  let applied: boolean;
  try {
    applied = await prisma.$transaction(async (transaction) => {
      // A teammate may change the request while SMTP is in flight.
      const updated = await transaction.supportRequest.updateMany({
        where: { id: request.id, updatedAt: request.updatedAt },
        data: {
          status,
          completedAt: status === "COMPLETED" ? request.completedAt ?? new Date() : null,
        },
      });
      await transaction.activityLog.update({
        where: { id: logId, action: "SUPPORT_REPLY_SENDING" },
        data: {
          action: "SUPPORT_REPLY_SENT",
          description: updated.count
            ? user.name + " respondió al cliente y actualizó el estado a " + statusLabel + "."
            : user.name + " respondió al cliente. Se conservó la modificación simultánea de la solicitud.",
          metadata: { ...metadata, messageId },
        },
      });
      await transaction.supportComment.create({
        data: {
          supportRequestId: request.id,
          authorName: user.name,
          authorType: user.role,
          message: maskMailCredentials(message),
          internal: false,
        },
      });
      await transaction.supportEmailMessage.create({
        data: {
          supportRequestId: request.id,
          providerMessageId: messageId,
          internetMessageId: messageId,
          direction: "OUTBOUND",
          fromEmail: "hosting@vialoop.cl",
          toEmail: recipient,
          subject,
          automaticReplyRequired: false,
          receivedAt: new Date(),
        },
      });
      return updated.count === 1;
    });
  } catch {
    console.error("Correo de soporte aceptado con historial pendiente", { requestId, attemptId });
    try {
      await prisma.activityLog.updateMany({
        where: { id: logId, action: "SUPPORT_REPLY_SENDING" },
        data: {
          action: "SUPPORT_REPLY_ACCEPTED",
          description: replyHistoryPending.message,
          metadata: { ...metadata, messageId },
        },
      });
    } catch {
      console.error("No se pudo registrar la aceptación del correo de soporte", { requestId, attemptId });
    }
    refreshClientMail(request.clientId);
    return replyHistoryPending;
  }

  refreshClientMail(request.clientId);
  revalidatePath("/solicitudes");
  revalidatePath("/");
  if (!applied) {
    return {
      status: "sent",
      message: "Actualización enviada a " + recipient + ". Se conservó el estado de otra edición simultánea. Revisa la solicitud.",
      attemptId: randomUUID(),
    };
  }
  return replySent(recipient, status);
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
