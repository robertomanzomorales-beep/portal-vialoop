import "server-only";

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { mailFailure } from "@/lib/client-mail";
import { DORIS_EMAIL } from "@/lib/client-welcome-email";
import { buildHostingEmail, HOSTING_EMAIL_ADDRESS, HOSTING_EMAIL_SENDER } from "@/lib/hosting-email";
import { deliverVialoopMail, sendEmail } from "@/lib/mail";
import { buildQuotationEmail } from "@/lib/quotation-email";
import { chileDateKey, createQuotationPdf, type QuotationMetadata } from "@/lib/quotation";
import { getSupportSmtpConnection, supportFromAddress } from "@/lib/support-email";
import { buildVialoopEmailLayout, plainTextEmailContent } from "@/lib/vialoop-email";

export const testSenders = [
  { key: "default", label: "Hosting" },
  { key: "support", label: "Soporte" },
  { key: "payments", label: "Pagos" },
  { key: "billing", label: "Facturación", attachment: true },
  { key: "quotation", label: "Cotizaciones · Doris", attachment: true },
] as const;

export type TestSender = (typeof testSenders)[number];

async function sampleDocument(reference: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const title = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.07, 0.14, 0.24);
  pdf.setTitle(`Prueba de adjunto · ${reference}`);
  page.drawText("VIALOOP", { x: 48, y: 766, font: title, size: 15, color: ink });
  page.drawText("Prueba de archivo adjunto", { x: 48, y: 680, font: title, size: 23, color: ink });
  page.drawText("Documento de prueba sin valor tributario ni comercial.", { x: 48, y: 640, size: 13, color: ink });
  page.drawText(`Facturación    /    ${reference}`, { x: 48, y: 600, size: 12, color: ink });
  return pdf.save();
}

async function sendSample(sender: TestSender, to: string, reference: string) {
  const subject = `Prueba de envío · ${sender.label} · ${reference}`;
  const text = `El Portal Vialoop envió esta prueba desde ${sender.label}.\n\nReferencia ${reference}. Puedes archivar este correo.`;
  if (sender.key === "quotation") {
    const issuedAt = chileDateKey();
    const sample: QuotationMetadata = {
      number: "PRUEBA", clientId: "", clientName: "Prueba interna de Vialoop", contactName: "equipo",
      recipientEmail: to, referenceName: reference, projectName: "Prueba de envío con PDF",
      senderName: "Doris Loayza G.", senderRole: "Ventas y Gestión Web & Hosting", senderEmail: DORIS_EMAIL,
      items: [{ description: "Prueba de cotización", detail: "Verificación de formato y recepción del archivo adjunto.", quantity: 1, unitPrice: 0 }],
      netAmount: 0, taxAmount: 0, totalAmount: 0, issuedAt, validUntil: issuedAt,
      notes: "Muestra interna sin valor comercial. El total es cero y no requiere pago.",
      commercialStatus: "DRAFT", paymentStatus: "NOT_CREATED", paymentOption: "TRANSFER", emailStatus: "PENDING",
    };
    return sendEmail({
      ...buildQuotationEmail(sample), to, subject, fromName: sample.senderName,
      fromEmail: sample.senderEmail, replyTo: sample.senderEmail, mailAccount: "default",
      attachments: [{ filename: `Prueba-cotizacion-${reference}.pdf`, content: await createQuotationPdf(sample), contentType: "application/pdf" }],
    });
  }
  if (sender.key === "default") {
    return sendEmail({
      ...buildHostingEmail({ subject, message: text }), to, subject, fromName: HOSTING_EMAIL_SENDER,
      fromEmail: HOSTING_EMAIL_ADDRESS, replyTo: HOSTING_EMAIL_ADDRESS, mailAccount: "default",
    });
  }

  const html = buildVialoopEmailLayout({
    title: "Prueba de envío", eyebrow: sender.label, reference,
    content: plainTextEmailContent(text), footer: "Vialoop Studio SpA · vialoop.cl",
  });
  if (sender.key === "support") {
    const from = supportFromAddress();
    return deliverVialoopMail(getSupportSmtpConnection(), {
      from: { name: "Vialoop Soporte", address: from }, replyTo: from, to, text, html, subject,
    });
  }
  const attachments = sender.key === "billing"
    ? [{ filename: `Prueba-adjunto-${reference}.pdf`, content: await sampleDocument(reference), contentType: "application/pdf" }]
    : undefined;
  return sendEmail({ to, subject, text, html, mailAccount: sender.key, attachments });
}

export async function testDelivery(sender: TestSender, to: string, reference: string) {
  try {
    const result = await sendSample(sender, to, reference);
    if (result.accepted.length && result.messageId) {
      return { name: sender.label, status: "accepted", message: "Aceptado por el servidor", messageId: result.messageId };
    }
    return { name: sender.label, status: "unknown", message: "Sin confirmación del servidor" };
  } catch (error) {
    const failure = mailFailure(error);
    return {
      name: sender.label, status: failure.status === "failed" ? "failed" : "unknown",
      message: failure.status === "failed" ? failure.message : "Sin confirmación del servidor",
    };
  }
}
