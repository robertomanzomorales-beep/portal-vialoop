import "server-only";

import { requireUser } from "@/lib/auth";
import type { ClientSendResult } from "@/lib/client-mail";
import { hostingEmailTemplates, isHostingEmailTemplate } from "@/lib/hosting-email";
import { maskMailCredentials, openMailText } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";

export const failedMailActions = [
  "HOSTING_EMAIL_FAILED",
  "CLIENT_WELCOME_EMAIL_FAILED",
  "SUPPORT_REPLY_FAILED",
  "RENEWAL_CONFIRMATION_FAILED",
  "AUTOMATIC_RENEWAL_EMAIL_FAILED",
];

export const pendingMailActions = [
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

const mailActions = [
  ...failedMailActions,
  ...unresolvedMailActions,
  ...sentMailActions.filter((action) => action !== "AUTOMATIC_RENEWAL_EMAIL_SENT"),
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
};

function status(action: string): MailRow["status"] {
  if (failedMailActions.includes(action)) return "failed";
  if (pendingMailActions.includes(action)) return "pending";
  if (action.endsWith("_QUEUED")) return "queued";
  return "sent";
}

function category(action: string, template: string) {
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
  clientId, filter, before, limit,
}: {
  clientId?: string;
  filter?: "pendientes" | "fallidos";
  before?: string;
  limit: number;
}) {
  await requireUser();
  const actions = filter === "fallidos" ? failedMailActions :
    filter === "pendientes" ? unresolvedMailActions : mailActions;
  const cursor = parseCursor(before);
  const client = { select: { id: true, businessName: true, tradeName: true } };
  const [logs, notices] = await Promise.all([
    prisma.activityLog.findMany({
      where: {
        action: { in: actions },
        clientId,
        OR: cursor ? [
          { createdAt: { lt: cursor.date } },
          { createdAt: cursor.date, id: { lt: cursor.id } },
        ] : undefined,
      },
      select: {
        id: true, action: true, metadata: true, createdAt: true, description: true,
        client,
        user: { select: { name: true } },
        supportRequest: { select: { id: true, subject: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    }),
    filter ? [] : prisma.renewalNotification.findMany({
      where: {
        renewal: clientId ? { clientId } : undefined,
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
    canRestore: log.action === "HOSTING_EMAIL_FAILED" && Boolean(field(log.metadata, "protectedText")),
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

export async function getMailDetail(id: string, source: "correo" | "aviso", clientId: string | null) {
  await requireUser();
  if (source === "aviso") {
    if (!clientId) return null;
    const notice = await prisma.renewalNotification.findFirst({
      where: { id, renewal: { clientId } },
      select: { body: true },
    });
    return notice ? { text: maskMailCredentials(notice.body) } : null;
  }

  const log = await prisma.activityLog.findFirst({
    where: { id, clientId, action: { in: mailActions } },
    select: { metadata: true, supportRequestId: true, action: true },
  });
  if (!log) return null;

  const payload = field(log.metadata, "protectedText");
  const failure = field(log.metadata, "failure");
  let body = field(log.metadata, "body");
  if (payload) {
    const text = openMailText(id, payload);
    if (text === null) return { notice: "No se pudo abrir la copia protegida de este correo.", failure };
    body = text;
  } else if (!body && log.action === "SUPPORT_REPLY_SENT" && log.supportRequestId) {
    const messageId = field(log.metadata, "messageId") || field(log.metadata, "smtpMessageId");
    if (messageId) body = await legacySupportReply(log.supportRequestId, messageId);
  }
  if (!body) return { notice: "En este registro solo se conservaron los datos del envío.", failure };
  return { text: maskMailCredentials(body), failure };
}

export async function recoverHostingDraft(id: string, clientId: string | null) {
  await requireUser();
  const log = await prisma.activityLog.findFirst({
    where: { id, clientId, action: "HOSTING_EMAIL_FAILED" },
    select: { metadata: true },
  });
  if (!log) return null;
  const body = openMailText(id, field(log.metadata, "protectedText"));
  const length = Number(field(log.metadata, "messageLength"));
  const template = field(log.metadata, "template");
  if (!body || !isHostingEmailTemplate(template) || !Number.isInteger(length) || length <= 0) return null;
  return {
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
    select: { action: true, metadata: true },
  });
  if (!log) return null;
  if (log.action === "HOSTING_EMAIL_SENT") {
    return { status: "sent", message: `Correo enviado a ${field(log.metadata, "recipient")}.` };
  }
  if (log.action === "HOSTING_EMAIL_FAILED") {
    return {
      status: "failed",
      message: field(log.metadata, "failure") || "El envío falló. El borrador está disponible.",
    };
  }
  return {
    status: "pending",
    queued: log.action === "HOSTING_EMAIL_QUEUED" || log.action === "HOSTING_EMAIL_STARTED",
    message: "Envío por confirmar. Evita repetirlo hasta que se conozca el resultado.",
  };
}
