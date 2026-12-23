import "server-only";

import { requireUser } from "@/lib/auth";
import { hostingRetryWindow, type ClientSendResult } from "@/lib/client-mail";
import { hostingEmailTemplates, isHostingEmailTemplate } from "@/lib/hosting-email";
import { maskMailCredentials, openMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

const documentTypes = {
  QUOTATION_EMAIL: "Cotización",
  MANUAL_SALE_CHARGE: "Cobro",
  SALE_INVOICE: "Factura de venta",
  SALE_RECEIPT: "Comprobante de venta",
  PAYMENT_INVOICE: "Factura de servicio",
  PAYMENT_RECEIPT: "Comprobante de servicio",
};
const documentKeys = Object.keys(documentTypes);

export const mailClasses = {
  hosting: { label: "Hosting", prefixes: ["HOSTING_EMAIL_"] },
  soporte: { label: "Soporte", prefixes: ["SUPPORT_REPLY_"] },
  bienvenida: { label: "Bienvenidas", prefixes: ["CLIENT_WELCOME_EMAIL_"] },
  cotizacion: { label: "Cotizaciones", prefixes: ["QUOTATION_EMAIL_"] },
  cobro: { label: "Cobros", prefixes: ["MANUAL_SALE_CHARGE_"] },
  factura: { label: "Facturas", prefixes: ["SALE_INVOICE_", "PAYMENT_INVOICE_"] },
  comprobante: { label: "Comprobantes", prefixes: ["SALE_RECEIPT_", "PAYMENT_RECEIPT_"] },
  renovacion: { label: "Renovaciones", prefixes: ["RENEWAL_", "AUTOMATIC_RENEWAL_", "MANUAL_RENEWAL_"] },
};

export type MailClass = keyof typeof mailClasses;
export type MailFilter = "pendientes" | "fallidos" | "enviados";

export type MailSearch = {
  estado?: string | string[];
  antes?: string | string[];
  buscar?: string | string[];
  clase?: string | string[];
  recuperar?: string | string[];
};

export function mailFilters({ estado, antes, buscar, clase }: MailSearch) {
  const filter: MailFilter | undefined = estado === "fallidos" || estado === "pendientes" || estado === "enviados"
    ? estado : undefined;
  return {
    filter,
    mailClass: typeof clase === "string" && Object.hasOwn(mailClasses, clase) ? clase as MailClass : undefined,
    search: typeof buscar === "string" ? buscar.trim().slice(0, 150) : "",
    before: typeof antes === "string" ? antes : undefined,
  };
}

export const failedMailActions = [
  ...documentKeys.map(key => key + "_FAILED"),
  "MANUAL_RENEWAL_EMAIL_FAILED",
  "HOSTING_EMAIL_FAILED",
  "CLIENT_WELCOME_EMAIL_FAILED",
  "SUPPORT_REPLY_FAILED",
  "RENEWAL_CONFIRMATION_FAILED",
  "AUTOMATIC_RENEWAL_EMAIL_FAILED",
];

export const pendingMailActions = [
  ...documentKeys.flatMap(key => [key + "_STARTED", key + "_SENDING", key + "_UNCONFIRMED"]),
  "MANUAL_RENEWAL_EMAIL_SENDING",
  "MANUAL_RENEWAL_EMAIL_UNCONFIRMED",
  "HOSTING_EMAIL_STARTED",
  "HOSTING_EMAIL_UNCONFIRMED",
  "CLIENT_WELCOME_EMAIL_STARTED",
  "SUPPORT_REPLY_SENDING",
  "SUPPORT_REPLY_UNCONFIRMED",
  "RENEWAL_CONFIRMATION_STARTED",
  "RENEWAL_CONFIRMATION_UNCONFIRMED",
  "AUTOMATIC_RENEWAL_EMAIL_SENDING",
];

export const sentMailActions = [
  ...documentKeys.map(key => key + "_SENT"),
  "RENEWAL_EMAIL_SENT",
  "HOSTING_EMAIL_SENT",
  "CLIENT_WELCOME_EMAIL_SENT",
  "SUPPORT_REPLY_SENT",
  "SUPPORT_REPLY_ACCEPTED",
  "RENEWAL_CONFIRMATION_SENT",
  "AUTOMATIC_RENEWAL_EMAIL_SENT",
];

const unresolvedMailActions = [
  ...pendingMailActions,
  "HOSTING_EMAIL_QUEUED",
  "RENEWAL_CONFIRMATION_QUEUED",
];

// Successful reminders have a dedicated RenewalNotification record.
const delivered = sentMailActions.filter(action =>
  action !== "AUTOMATIC_RENEWAL_EMAIL_SENT" && action !== "RENEWAL_EMAIL_SENT",
);

const mailActions = [
  ...failedMailActions,
  ...unresolvedMailActions,
  ...delivered,
];

type MailRow = {
  id: string;
  source: "correo" | "aviso";
  date: Date;
  subject: string;
  recipient: string;
  status: "sent" | "pending" | "failed" | "queued";
  category: string;
  clientId: string | null;
  clientName: string | null;
  author: string | null;
  requestId: string | null;
  canRestore: boolean;
  checkDelivery?: boolean;
  retried?: boolean;
};

function status(action: string): MailRow["status"] {
  if (failedMailActions.includes(action)) return "failed";
  if (pendingMailActions.includes(action)) return "pending";
  if (action.endsWith("_QUEUED")) return "queued";
  return "sent";
}

function category(action: string, template: string) {
  for (const [key, label] of Object.entries(documentTypes)) {
    if (action.startsWith(key + "_")) return label;
  }
  if (action.startsWith("MANUAL_RENEWAL_EMAIL_")) return "Aviso de renovación";
  if (action.startsWith("SUPPORT_REPLY_")) return "Soporte";
  if (action.startsWith("CLIENT_WELCOME_")) return "Bienvenida";
  if (action.startsWith("RENEWAL_CONFIRMATION_")) return "Confirmación de renovación";
  if (action.startsWith("AUTOMATIC_RENEWAL_")) return "Aviso de renovación";
  return isHostingEmailTemplate(template) ? hostingEmailTemplates[template].label : "Hosting";
}

function field(metadata: unknown, key: string) {
  if (!metadata || typeof metadata !== "object") return "";
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

function parseCursor(cursor?: string) {
  const match = cursor?.match(/^(\d{13})~([\w:-]{1,256})$/);
  return match ? { date: new Date(Number(match[1])), id: match[2] } : null;
}

export async function getMailHistory({
  clientId, filter, before, limit, search, mailClass,
}: {
  clientId?: string;
  filter?: MailFilter;
  mailClass?: MailClass;
  search?: string;
  before?: string;
  limit: number;
}) {
  const user = await requireUser();
  const byStatus = filter === "fallidos" ? failedMailActions :
    filter === "pendientes" ? unresolvedMailActions :
    filter === "enviados" ? delivered : mailActions;
  const actions = mailClass
    ? byStatus.filter(action => mailClasses[mailClass].prefixes.some(prefix => action.startsWith(prefix)))
    : byStatus;
  const term = search?.trim().slice(0, 150);
  const contains = { contains: term, mode: "insensitive" as const };
  const byName = { OR: [{ businessName: contains }, { tradeName: contains }] };
  const cursor = parseCursor(before);
  const client = { select: { id: true, businessName: true, tradeName: true } };
  const [logs, notices] = await Promise.all([
    prisma.activityLog.findMany({
      where: {
        action: { in: actions },
        clientId,
        AND: term ? [{
          OR: [
            { client: byName },
            { supportRequest: { subject: contains } },
            { description: contains },
            ...["subject", "recipient", "recipientEmail", "quotationNumber"].map(key => ({
              metadata: { path: [key], string_contains: term, mode: "insensitive" as const },
            })),
          ],
        }] : undefined,
        OR: cursor ? [
          { createdAt: { lt: cursor.date } },
          { createdAt: cursor.date, id: { lt: cursor.id } },
        ] : undefined,
      },
      select: {
        id: true, action: true, userId: true, metadata: true, createdAt: true, description: true,
        client,
        user: { select: { name: true } },
        supportRequest: { select: { id: true, subject: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    }),
    (filter && filter !== "enviados") || (mailClass && mailClass !== "renovacion")
      ? [] : prisma.renewalNotification.findMany({
      where: {
        renewal: clientId ? { clientId } : undefined,
        AND: term ? [{
          OR: [{ subject: contains }, { recipient: contains }, { renewal: { client: byName } }],
        }] : undefined,
        OR: cursor ? [
          { sentAt: { lt: cursor.date } },
          { sentAt: cursor.date, id: { lt: cursor.id } },
        ] : undefined,
      },
      select: {
        id: true, subject: true, recipient: true, sentAt: true,
        renewal: { select: { client } },
      },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    }),
  ]);

  const records: MailRow[] = logs.map((log) => ({
    id: log.id,
    source: "correo",
    date: log.createdAt,
    subject: maskMailCredentials(field(log.metadata, "subject") || log.supportRequest?.subject || log.description || "Correo"),
    recipient: field(log.metadata, "recipient") || field(log.metadata, "recipientEmail"),
    status: status(log.action),
    category: category(log.action, field(log.metadata, "template")),
    clientId: log.client?.id ?? null,
    clientName: log.client?.tradeName || log.client?.businessName || null,
    author: log.user?.name ?? null,
    requestId: log.supportRequest?.id ?? null,
    retried: Boolean(field(log.metadata, "retryId")),
    checkDelivery: log.userId === user.id && (log.action === "HOSTING_EMAIL_QUEUED" ||
      (log.action === "HOSTING_EMAIL_STARTED" && Date.now() - log.createdAt.getTime() < 60_000)),
    canRestore: log.action === "HOSTING_EMAIL_FAILED" && !field(log.metadata, "retryId") &&
      Boolean(field(log.metadata, "protectedText")) && Boolean(field(log.metadata, "messageLength")) && isHostingEmailTemplate(field(log.metadata, "template")),
  }));

  for (const notice of notices) {
    const client = notice.renewal.client;
    records.push({
      id: notice.id,
      source: "aviso",
      date: notice.sentAt,
      subject: maskMailCredentials(notice.subject),
      recipient: notice.recipient,
      status: "sent",
      category: "Aviso de renovación",
      clientId: client.id,
      clientName: client.tradeName || client.businessName,
      author: null,
      requestId: null,
      canRestore: false,
    });
  }

  // Keep both sources in the same chronological window, including equal timestamps.
  records.sort((a, b) => b.date.getTime() - a.date.getTime() || (a.id < b.id ? 1 : -1));
  const rows = records.slice(0, limit);
  const last = rows.at(-1);
  const next = records.length > limit && last ? `${last.date.getTime()}~${last.id}` : null;
  return { rows, next };
}

async function legacySupportReply(requestId: string, messageId: string) {
  // Legacy replies and their outbound records were written in one PostgreSQL
  // transaction. Only accept a unique public comment from that same write.
  const replies = await prisma.$queryRaw<{ message: string }[]>`
    SELECT c.message
    FROM "SupportEmailMessage" m
    JOIN "SupportComment" c ON c."supportRequestId" = m."supportRequestId"
      AND c.xmin = m.xmin
      AND c."createdAt" BETWEEN m."createdAt" - INTERVAL '5 seconds' AND m."createdAt"
    WHERE m."supportRequestId" = ${requestId} AND m."providerMessageId" = ${messageId}
      AND m.direction = 'OUTBOUND' AND c.internal = false
      AND c."authorType" IN ('ADMIN', 'COLLABORATOR')
    LIMIT 2
  `;
  return replies.length === 1 ? replies[0].message : "";
}

function renewalLink(id: string) {
  return { href: `/renovaciones?renovacion=${id}#renewal-${id}`, label: "Ver renovación" };
}

export function mailRecordLink(record: {
  action: string;
  entityId: string | null;
  supportRequestId: string | null;
  paymentId?: string | null;
  saleId?: string | null;
  salePeriod?: string | null;
  saleNumber?: number;
}) {
  const { action, entityId, supportRequestId, paymentId, saleId, salePeriod, saleNumber } = record;
  if (supportRequestId) {
    return { href: `/solicitudes/${supportRequestId}#respuesta`, label: "Abrir solicitud" };
  }
  if (!entityId) return;
  if (action.startsWith("QUOTATION_EMAIL_")) {
    return { href: `/cotizaciones?folio=${entityId}#cotizacion-${entityId}`, label: "Ver cotización" };
  }
  if (action.startsWith("MANUAL_SALE_CHARGE_")) {
    return { href: `/cobros#cobro-${entityId}`, label: "Ver cobro" };
  }
  if (action.includes("RENEWAL_")) return renewalLink(entityId);
  if (action.startsWith("PAYMENT_") && paymentId) {
    return { href: `/pagos?cobro=${paymentId}#pago-${paymentId}`, label: "Ver pago" };
  }
  if (action.startsWith("SALE_") && saleId && salePeriod) {
    return {
      href: `/ventas?periodo=${salePeriod}#venta-${saleId}`,
      label: saleNumber ? `Ver venta #${saleNumber}` : "Ver venta",
    };
  }
}

// Resolve the document only when opening the message, not for each history row.
async function relatedRecord(log: {
  action: string; entityId: string | null; metadata: unknown; supportRequestId: string | null;
}, clientId: string | null) {
  const saleId = field(log.metadata, "saleId");
  if (log.action.startsWith("SALE_") && clientId && saleId) {
    const sale = await prisma.sale.findFirst({
      where: { clientId, id: saleId },
      select: { saleDate: true, number: true },
    });
    if (!sale) return;
    return mailRecordLink({
      ...log, saleId, salePeriod: sale.saleDate.toISOString().slice(0, 7), saleNumber: sale.number,
    });
  }
  return mailRecordLink({ ...log, paymentId: field(log.metadata, "paymentId") });
}

async function nextAttempt(id: string, clientId: string | null) {
  const next = await prisma.activityLog.findFirst({
    where: { id, clientId, OR: [{ entityType: "HostingEmail" }, { entityType: "Renewal", action: { startsWith: "RENEWAL_CONFIRMATION_" } }] },
    select: { action: true, createdAt: true, metadata: true },
  });
  if (!next) return;
  const params = new URLSearchParams({ antes: `${next.createdAt.getTime() + 1}~${id}` });
  if (clientId) params.set("vista", "correos");
  const result = status(next.action);
  const label = result === "sent" ? "Reintento enviado" : result === "failed" ? "Reintento fallido" : "Reintento por confirmar";
  return {
    href: `${clientId ? "/clientes/" + clientId : "/hosting/correos"}?${params}#correo-${id}`,
    label: `${label} · ${field(next.metadata, "recipient")}`,
  };
}

export async function getMailDetail(id: string, source: "correo" | "aviso", clientId: string | null) {
  await requireUser();
  if (source === "aviso") {
    if (!clientId) return null;
    const notice = await prisma.renewalNotification.findFirst({
      where: { id, renewal: { clientId } },
      select: { body: true, renewalId: true },
    });
    return notice ? { text: maskMailCredentials(notice.body), related: renewalLink(notice.renewalId) } : null;
  }

  const log = await prisma.activityLog.findFirst({
    where: { id, clientId, action: { in: mailActions } },
    select: { metadata: true, supportRequestId: true, action: true, entityId: true },
  });
  if (!log) return null;

  const retryId = field(log.metadata, "retryId");
  const related = retryId ? await nextAttempt(retryId, clientId) : await relatedRecord(log, clientId);
  const payload = field(log.metadata, "protectedText");
  const failure = maskMailCredentials(field(log.metadata, "failure"));
  let body = field(log.metadata, "body");
  if (payload) {
    const text = openMailText(id, payload);
    if (text === null) return { notice: "No se pudo abrir la copia protegida de este correo.", failure, related };
    body = text;
  } else if (!body && log.action === "SUPPORT_REPLY_SENT" && log.supportRequestId) {
    const messageId = field(log.metadata, "messageId") || field(log.metadata, "smtpMessageId");
    if (messageId) body = await legacySupportReply(log.supportRequestId, messageId);
  }
  if (!body) return { notice: "En este registro solo se conservaron los datos del envío.", failure, related };
  const text = maskMailCredentials(body);
  const subject = field(log.metadata, "subject");
  const retry = log.action === "RENEWAL_CONFIRMATION_FAILED" && clientId && !retryId && payload &&
    field(log.metadata, "protectedHtml") && text === body && maskMailCredentials(subject) === subject
    ? { id, clientId, recipient: field(log.metadata, "recipient") } : undefined;
  return { text, failure, related, retry };
}

export async function recoverHostingDraft(id: string, clientId: string | null) {
  await requireUser();
  const log = await prisma.activityLog.findFirst({
    where: { id, clientId, action: "HOSTING_EMAIL_FAILED" },
    select: { metadata: true },
  });
  if (!log || field(log.metadata, "retryId")) return null;
  const body = openMailText(id, field(log.metadata, "protectedText"));
  const length = Number(field(log.metadata, "messageLength"));
  const template = field(log.metadata, "template");
  if (!body || !isHostingEmailTemplate(template) || !Number.isInteger(length) || length <= 0) return null;
  return {
    id,
    recipient: field(log.metadata, "recipient"),
    subject: maskMailCredentials(field(log.metadata, "subject")),
    message: maskMailCredentials(body.slice(0, length)),
    template,
  };
}

export async function hostingSendStatus(id: string): Promise<ClientSendResult | null> {
  const user = await requireUser();
  const log = await prisma.activityLog.findFirst({
    where: { id, userId: user.id, entityType: "HostingEmail" },
    select: { action: true, metadata: true, createdAt: true },
  });
  if (!log) return null;
  if (log.action === "HOSTING_EMAIL_SENT") {
    return { status: "sent", message: `Correo enviado a ${field(log.metadata, "recipient")}.` };
  }
  if (log.action === "HOSTING_EMAIL_FAILED") {
    return {
      status: "failed", failedId: id, superseded: Boolean(field(log.metadata, "retryId")),
      message: field(log.metadata, "failure") || "El envío falló. El borrador está disponible.",
    };
  }
  return {
    status: "pending",
    retryExpired: log.action === "HOSTING_EMAIL_QUEUED" && Date.now() - log.createdAt.getTime() > hostingRetryWindow,
    queued: log.action === "HOSTING_EMAIL_QUEUED" || log.action === "HOSTING_EMAIL_STARTED",
    message: "Envío por confirmar. Evita repetirlo hasta que se conozca el resultado.",
  };
}
