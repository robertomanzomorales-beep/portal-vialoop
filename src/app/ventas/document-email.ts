import "server-only";

import { randomUUID } from "node:crypto";
import type { EmailDeliveryStatus } from "@/generated/prisma/client";
import { mailFailure } from "@/lib/client-mail";
import { sendEmail } from "@/lib/mail";
import { protectMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

const actions = {
  SalePaymentInvoice: "SALE_INVOICE",
  SalePaymentReceipt: "SALE_RECEIPT",
  PaymentInvoice: "PAYMENT_INVOICE",
  PaymentReceipt: "PAYMENT_RECEIPT",
};

type DocumentEmail = {
  userId: string;
  clientId: string;
  entityType: keyof typeof actions;
  entityId: string;
  metadata: Record<string, string>;
  mail: Parameters<typeof sendEmail>[0];
};

type Delivery = {
  emailStatus: EmailDeliveryStatus;
  lastError: string | null;
  sentAt?: Date;
  messageId?: string;
};

export async function sendDocumentEmail({
  userId, clientId, entityType, entityId, metadata, mail,
}: DocumentEmail): Promise<Delivery> {
  const id = randomUUID();
  const prefix = actions[entityType];
  let details;
  try {
    details = {
      ...metadata,
      recipient: mail.to,
      subject: mail.subject,
      protectedText: protectMailText(id, mail.text),
    };
    await prisma.activityLog.create({
      data: {
        id, userId, clientId, entityType, entityId,
        action: `${prefix}_STARTED`,
        description: mail.subject,
        metadata: details,
      },
    });
  } catch {
    return { emailStatus: "FAILED", lastError: "No se pudo guardar la copia del correo. El envío se detuvo antes de contactar al servidor." };
  }

  let delivery: Delivery;
  try {
    const result = await sendEmail({ ...mail, signal: AbortSignal.timeout(20_000) });
    if (!result.accepted.length) throw Object.assign(new Error("Sin destinatarios aceptados."), { code: "EENVELOPE" });
    delivery = { emailStatus: "SENT", lastError: null, sentAt: new Date(), messageId: result.messageId };
  } catch (error) {
    const failure = mailFailure(error);
    delivery = { emailStatus: failure.status === "failed" ? "FAILED" : "PENDING", lastError: failure.message };
  }

  // A failure to update the log must never turn an accepted message into a retry.
  const status = delivery.emailStatus === "PENDING" ? "UNCONFIRMED" : delivery.emailStatus;
  try {
    await prisma.activityLog.update({
      where: { id },
      data: {
        action: `${prefix}_${status}`,
        metadata: delivery.messageId
          ? { ...details, smtpMessageId: delivery.messageId }
          : { ...details, failure: delivery.lastError },
      },
    });
  } catch {
    console.error("No se pudo actualizar el historial del correo", { id });
  }
  return delivery;
}
