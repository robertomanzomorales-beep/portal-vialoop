import { buildVialoopEmailLayout, emailParagraphs, escapeEmailHtml } from "./vialoop-email";

export type SupportEnvelope = {
  number: number;
  subject: string;
  from: string;
  contact: string | null;
  email: string;
};

export function supportReplyContent(
  ticket: SupportEnvelope, recipient: string, status: string, message: string,
) {
  const reference = "#" + String(ticket.number).padStart(4, "0");
  const name = ticket.email.toLowerCase() === recipient.trim().toLowerCase()
    ? ticket.contact?.replace(/\s+/g, " ").trim() : "";
  const greeting = name ? `Hola, ${name}.` : "Hola,";
  const body = message.trim().replace(/\r\n?/g, "\n");
  const subject = `[Atención ${reference}] ${ticket.subject}`;
  const text = [
    greeting, "", body, "", `Estado de la solicitud: ${status}`, `Número de atención: ${reference}`, "",
    "Soporte Hosting Vialoop", ticket.from,
  ].join("\n");

  const html = buildVialoopEmailLayout({
    eyebrow: "Soporte Hosting",
    title: ticket.subject,
    reference: `Solicitud ${reference}`,
    preheader: `${reference} · ${status} · Actualización de su solicitud de soporte.`,
    content: `
      <p style="margin:0 0 12px;color:#172033;font-size:14px;">${escapeEmailHtml(greeting)}</p>
      ${emailParagraphs(body)}
      <div style="border-top:1px solid #e5eaf0;margin-top:17px;padding-top:13px;font-size:13px;color:#475467;">
        Estado de la solicitud &nbsp; <strong style="color:#234b82;">${escapeEmailHtml(status)}</strong>
      </div>
    `,
    footer: `<strong style="color:#344054;">Soporte Hosting Vialoop</strong> · ${escapeEmailHtml(ticket.from)}<br />
      Para continuar con esta solicitud, responda a este correo conservando el folio ${reference}.`,
  });
  return { subject, text, html };
}

// Compatible with the greeting and signature of replies already in the archive.
export function extractSupportBody(text: string) {
  const start = text.indexOf("\n\n");
  const end = text.lastIndexOf("\n\nEstado de la solicitud:");
  return start >= 0 && end > start + 2 ? text.slice(start + 2, end) : null;
}
