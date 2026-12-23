"use server";

import { requireAdmin, requireUser } from "@/lib/auth";
import { checkMailAccounts } from "@/lib/mail-check";
import { hostingSendStatus } from "@/lib/mail-history";
import { retryFailedConfirmation, sendQueuedConfirmation, validConfirmationRecipient } from "@/lib/renewal-confirmation-email";
import { expireHostingRetries, refreshClientMail, sendClientMail, type ClientSendResult } from "@/lib/client-mail";
import {
  buildHostingEmail,
  hasUnfilledHostingFields,
  HOSTING_EMAIL_ADDRESS,
  HOSTING_EMAIL_BODY_LIMIT,
  HOSTING_EMAIL_SENDER,
  HOSTING_EMAIL_SUBJECT_LIMIT,
  isHostingEmailTemplate,
} from "@/lib/hosting-email";
import { recipientAddress } from "@/lib/recipient-address";
import { prisma } from "@/lib/prisma";

export async function checkPortalMail() {
  await requireAdmin();
  return checkMailAccounts();
}

function field(data: FormData, name: string) {
  const value = data.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function failed(message: string): ClientSendResult {
  return { status: "failed", message };
}

export async function resolveHostingRetry(id: string) {
  const user = await requireUser();
  if (typeof id !== "string" || !id || id.length > 256) return null;
  await expireHostingRetries({ id, userId: user.id });
  return hostingSendStatus(id);
}

export async function sendHostingEmail(data: FormData): Promise<ClientSendResult> {
  const user = await requireUser();
  const id = field(data, "sendId");
  const clientId = field(data, "clientId");
  const retryOf = field(data, "retryOf");
  const recipient = recipientAddress(field(data, "recipient"));
  const subject = field(data, "subject");
  const message = field(data, "message");
  const template = field(data, "template");

  if (retryOf.length > 256 || retryOf === id || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) || !isHostingEmailTemplate(template)) {
    return failed("No pudimos preparar el envío. Vuelve a intentarlo.");
  }

  if (recipient.length > 254 || !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(recipient)) {
    return failed("Ingresa una única dirección de correo válida.");
  }

  if (!subject || subject.length > HOSTING_EMAIL_SUBJECT_LIMIT || /[\r\n]/.test(subject)) {
    return failed("Revisa el asunto del correo.");
  }

  if (!message || message.length > HOSTING_EMAIL_BODY_LIMIT || hasUnfilledHostingFields(message) || hasUnfilledHostingFields(subject)) {
    return failed("Completa el mensaje y reemplaza los campos de la plantilla antes de enviar.");
  }

  if (clientId) {
    const client = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true } });
    if (!client) return failed("El cliente ya no existe. Actualiza la selección.");
  }

  return sendClientMail({
    id,
    userId: user.id,
    clientId: clientId || null,
    entityType: "HostingEmail",
    metadata: { template, messageLength: String(message.length), ...(retryOf ? { retryOf } : {}) },
    mail: {
      ...buildHostingEmail({ subject, message }),
      to: recipient,
      subject,
      fromName: HOSTING_EMAIL_SENDER,
      fromEmail: HOSTING_EMAIL_ADDRESS,
      replyTo: HOSTING_EMAIL_ADDRESS,
      mailAccount: "default",
    },
  });
}

export async function retryRenewalEmail(id: string, clientId: string, address: string) {
  const user = await requireUser();
  if (typeof id !== "string" || typeof clientId !== "string" || !clientId ||
      typeof address !== "string" || !validConfirmationRecipient(recipientAddress(address))) {
    return "Ingresa un correo de destino válido.";
  }
  const recipient = recipientAddress(address);
  const retryId = await retryFailedConfirmation(id, clientId, user.id, recipient);
  if (!retryId) {
    refreshClientMail(clientId);
    return "Consulta el historial. Esta confirmación ya se reintentó o dejó de estar disponible.";
  }
  const status = await sendQueuedConfirmation(retryId);
  refreshClientMail(clientId);
  if (status === "sent") return `El servidor aceptó la confirmación para ${recipient}.`;
  if (status === "queued") return "El servidor tardó en responder. La confirmación quedó en espera para un nuevo intento automático.";
  if (status === "failed") return "El envío volvió a fallar. Abre el último intento para revisar el motivo.";
  return "El servidor aún no confirma el envío. Puedes consultar el estado en el historial.";
}
