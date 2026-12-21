import {
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type SupportRequest } from "@/generated/prisma/client";
import { mailFailure } from "@/lib/client-mail";
import { maskMailCredentials } from "@/lib/mail-archive";
import { prisma } from "@/lib/prisma";
import { sendSupportAcknowledgement } from "@/lib/support-email";

export const runtime = "nodejs";

type PostmarkAddress = {
  Email?: string;
  Name?: string;
};

type PostmarkHeader = {
  Name?: string;
  Value?: string;
};

type PostmarkAttachment = {
  Name?: string;
  ContentType?: string;
  ContentLength?: number;
};

type PostmarkInboundPayload = {
  From?: string;
  FromName?: string;
  FromFull?: PostmarkAddress;
  To?: string;
  OriginalRecipient?: string;
  Subject?: string;
  MessageID?: string;
  Date?: string;
  TextBody?: string;
  HtmlBody?: string;
  StrippedTextReply?: string;
  Headers?: PostmarkHeader[];
  Attachments?: PostmarkAttachment[];
};

const SUPPORT_EMAIL =
  process.env.SUPPORT_FROM_EMAIL?.trim().toLowerCase() ||
  "hosting@vialoop.cl";

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function isAuthorized(request: NextRequest) {
  const configuredSecret =
    process.env.POSTMARK_INBOUND_SECRET?.trim();

  if (!configuredSecret) {
    throw new Error(
      "POSTMARK_INBOUND_SECRET no está configurada.",
    );
  }

  const headerSecret = request.headers
    .get("x-vialoop-inbound-secret")
    ?.trim();
  const querySecret = request.nextUrl.searchParams
    .get("secret")
    ?.trim();
  const providedSecret = headerSecret || querySecret || "";

  return safeEqual(providedSecret, configuredSecret);
}

function getHeader(
  headers: PostmarkHeader[] | undefined,
  name: string,
) {
  return headers
    ?.find(
      (header) =>
        header.Name?.toLowerCase() === name.toLowerCase(),
    )
    ?.Value?.trim();
}

function normalizeEmail(value: string | null | undefined) {
  const raw = value?.trim() || "";
  const candidate = raw.match(/^[^<>\r\n]*<([^<>\s]+)>$/)?.[1] ?? raw;
  return candidate.length <= 254 && /^[^\s@<>,;:"\\]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(candidate)
    ? candidate.toLowerCase()
    : "";
}

function normalizeDomain(value: string | null | undefined) {
  if (!value) {
    return "";
  }

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split(":")[0]
    .replace(/\.$/, "");

  return normalized;
}

function stripHtml(value: string) {
  return value
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeMessageBody(payload: PostmarkInboundPayload) {
  const rawBody =
    payload.StrippedTextReply?.trim() ||
    payload.TextBody?.trim() ||
    stripHtml(payload.HtmlBody ?? "") ||
    "El correo no contenía texto legible.";

  const body = rawBody.slice(0, 20_000);
  const attachments = (payload.Attachments ?? [])
    .map((attachment) => attachment.Name?.trim())
    .filter((name): name is string => Boolean(name));

  if (attachments.length === 0) {
    return body;
  }

  return `${body}\n\nAdjuntos conservados en el correo original: ${attachments.join(
    ", ",
  )}.`.slice(0, 22_000);
}

function getTicketNumber(subject: string) {
  const match = subject.match(
    /(?:\[|\b)(?:atenci[oó]n|solicitud)\s+#0*(\d+)(?:\]|\b)/i,
  );

  if (!match?.[1]) {
    return null;
  }

  const value = Number(match[1]);

  return Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647
    ? value
    : null;
}

async function referencedRequestId(headers: PostmarkHeader[] | undefined) {
  const messageIds = (name: string) => getHeader(headers, name)?.match(/<[^<>\s]+>|[^\s<>]+@[^\s<>]+/g) ?? [];
  // A direct reply identifies the parent. Older references are ordered oldest first.
  const ids = [...messageIds("In-Reply-To"), ...messageIds("References").reverse()]
    .slice(0, 30)
    .map(id => id.replace(/^<|>$/g, ""));
  if (!ids.length) return null;

  const matches = await prisma.supportEmailMessage.findMany({
    where: { internetMessageId: { in: ids.flatMap(id => [id, `<${id}>`]) } },
    select: { internetMessageId: true, supportRequestId: true },
  });
  for (const id of ids) {
    const requests = new Set(matches
      .filter(row => row.internetMessageId === id || row.internetMessageId === `<${id}>`)
      .map(row => row.supportRequestId));
    if (requests.size === 1) return requests.values().next().value;
  }
  return null;
}

type ReplyTarget = Pick<SupportRequest, "id" | "number" | "clientId" | "projectId" | "status"> & {
  requesterEmail: string | null;
  clientEmail: string | null;
};

// Hold the ticket through the comment and status update. A reassignment or a
// simultaneous reply must not attach the message to the wrong customer.
async function replyTarget(tx: Prisma.TransactionClient, by: Prisma.Sql, sender: string) {
  const [ticket] = await tx.$queryRaw<ReplyTarget[]>`
    SELECT r.id, r.number, r."clientId", r."projectId", r.status,
           r."requesterEmail", c.email AS "clientEmail"
    FROM "SupportRequest" r
    LEFT JOIN "Client" c ON c.id = r."clientId"
    WHERE ${by}
    FOR UPDATE OF r
  `;
  if (!ticket) return null;
  if (sender === normalizeEmail(ticket.requesterEmail || ticket.clientEmail)) return ticket;

  // Support may have replied to an alternate address. Only an accepted
  // outgoing message on this ticket and its current client qualifies.
  const sent = await tx.activityLog.findFirst({
    where: {
      supportRequestId: ticket.id,
      clientId: ticket.clientId,
      action: { in: ["SUPPORT_REPLY_SENT", "SUPPORT_REPLY_ACCEPTED"] },
      metadata: { path: ["recipientEmail"], equals: sender, mode: "insensitive" },
    },
    select: { id: true },
  });
  return sent ? ticket : null;
}

function isAutomatedMessage(payload: PostmarkInboundPayload) {
  const fromEmail = normalizeEmail(
    payload.FromFull?.Email || payload.From,
  );
  const autoSubmitted = getHeader(
    payload.Headers,
    "Auto-Submitted",
  )?.toLowerCase();
  const precedence = getHeader(
    payload.Headers,
    "Precedence",
  )?.toLowerCase();
  const subject = payload.Subject?.toLowerCase() ?? "";

  return (
    fromEmail === SUPPORT_EMAIL ||
    fromEmail.startsWith("mailer-daemon@") ||
    fromEmail.startsWith("postmaster@") ||
    (Boolean(autoSubmitted) && autoSubmitted !== "no") ||
    ["bulk", "junk", "list"].includes(precedence ?? "") ||
    subject.includes("delivery status notification") ||
    subject.includes("undeliverable") ||
    subject.includes("no se pudo entregar")
  );
}

function getStableProviderMessageId(
  payload: PostmarkInboundPayload,
) {
  if (payload.MessageID?.trim()) {
    return `postmark:${payload.MessageID.trim()}`;
  }

  const fingerprint = [
    payload.From || payload.FromFull?.Email,
    payload.To || payload.OriginalRecipient,
    payload.Date,
    payload.Subject,
    payload.TextBody || payload.StrippedTextReply || payload.HtmlBody,
  ].join("|");

  return `postmark-fallback:${createHash("sha256")
    .update(fingerprint)
    .digest("hex")}`;
}

async function findClientAndProject(fromEmail: string) {
  const email = { equals: fromEmail, mode: "insensitive" as const };
  const clients = await prisma.client.findMany({
    where: { OR: [{ email }, { users: { some: { email, active: true } } }] },
    select: { id: true },
    take: 2,
  });
  if (clients.length) {
    return { clientId: clients.length === 1 ? clients[0].id : null, projectId: null };
  }

  const senderDomain = normalizeDomain(
    fromEmail.split("@")[1],
  );

  if (
    !senderDomain ||
    [
      "gmail.com",
      "hotmail.com",
      "outlook.com",
      "live.com",
      "yahoo.com",
      "icloud.com",
    ].includes(senderDomain)
  ) {
    return {
      clientId: null,
      projectId: null,
    };
  }

  const projects = await prisma.project.findMany({
    where: {
      domain: {
        not: null,
      },
    },
    select: {
      id: true,
      clientId: true,
      domain: true,
    },
  });

  const matches = projects.filter(
    (project) =>
      normalizeDomain(project.domain) === senderDomain,
  );

  return {
    clientId: matches.length === 1 ? matches[0].clientId : null,
    projectId: matches.length === 1 ? matches[0].id : null,
  };
}

const acknowledgementPending = "Envío de confirmación por verificar.";

async function sendPendingAcknowledgement(
  emailMessageId: string,
  requestNumber: number,
  requestSubject: string,
  requesterEmail: string,
  requesterName: string | null,
  internetMessageId: string | null,
) {
  // Repeated webhook deliveries can overlap while the first SMTP call is in flight.
  const claimed = await prisma.supportEmailMessage.updateMany({
    where: {
      id: emailMessageId,
      automaticReplyRequired: true,
      automaticReplySentAt: null,
      OR: [{ automaticReplyError: null }, { automaticReplyError: { not: acknowledgementPending } }],
    },
    data: { automaticReplyError: acknowledgementPending },
  });
  if (!claimed.count) return "not-required" as const;

  try {
    const delivery = await sendSupportAcknowledgement({
      to: requesterEmail,
      recipientName: requesterName,
      requestNumber,
      requestSubject,
      originalMessageId: internetMessageId,
    });

    const outboundMessageId =
      typeof delivery.messageId === "string"
        ? delivery.messageId.trim()
        : "";

    await prisma.$transaction(async (transaction) => {
      await transaction.supportEmailMessage.update({
        where: {
          id: emailMessageId,
        },
        data: {
          automaticReplySentAt: new Date(),
          automaticReplyError: null,
        },
      });

      if (outboundMessageId) {
        const inboundMessage =
          await transaction.supportEmailMessage.findUnique({
            where: {
              id: emailMessageId,
            },
            select: {
              supportRequestId: true,
            },
          });

        if (inboundMessage) {
          await transaction.supportEmailMessage.upsert({
            where: {
              providerMessageId: `smtp:${outboundMessageId}`,
            },
            update: {},
            create: {
              supportRequestId:
                inboundMessage.supportRequestId,
              providerMessageId: `smtp:${outboundMessageId}`,
              internetMessageId: outboundMessageId,
              direction: "OUTBOUND",
              fromEmail: SUPPORT_EMAIL,
              toEmail: requesterEmail,
              subject: `[Atención #${requestNumber
                .toString()
                .padStart(4, "0")}] Solicitud recibida por Soporte Vialoop`,
              receivedAt: new Date(),
            },
          });
        }
      }
    });

    return "sent" as const;
  } catch (error) {
    const failure = mailFailure(error);
    await prisma.supportEmailMessage.updateMany({
      where: { id: emailMessageId, automaticReplySentAt: null },
      data: { automaticReplyError: failure.status === "failed" ? failure.message : acknowledgementPending },
    });
    return failure.status;
  }
}

export async function POST(request: NextRequest) {
  let providerMessageId = "";
  try {
    if (!isAuthorized(request)) {
      return NextResponse.json(
        { error: "No autorizado." },
        { status: 401 },
      );
    }

    const payload =
      (await request.json()) as PostmarkInboundPayload;

    if (isAutomatedMessage(payload)) {
      return NextResponse.json({ ignored: "automated" });
    }

    const fromEmail = normalizeEmail(
      payload.FromFull?.Email || payload.From,
    );

    if (!fromEmail) {
      return NextResponse.json(
        { error: "El correo no contiene un remitente válido." },
        { status: 400 },
      );
    }

    providerMessageId = getStableProviderMessageId(payload);
    const messageId = getHeader(payload.Headers, "Message-ID")?.replace(/^<|>$/g, "");
    const internetMessageId = messageId && /^[^<>\s@]+@[^<>\s@]+$/.test(messageId) ? `<${messageId}>` : null;
    const requestSubject = maskMailCredentials(
      payload.Subject?.trim().slice(0, 300) || "Solicitud de soporte por correo",
    );
    const requesterName =
      payload.FromFull?.Name?.trim().slice(0, 180) ||
      payload.FromName?.trim().slice(0, 180) ||
      null;

    const duplicate =
      await prisma.supportEmailMessage.findUnique({
        where: {
          providerMessageId,
        },
        include: {
          supportRequest: {
            select: {
              number: true,
              subject: true,
              requesterEmail: true,
              requesterName: true,
            },
          },
        },
      });

    if (duplicate) {
      let acknowledgement = "not-required";

      if (
        duplicate.automaticReplyRequired &&
        !duplicate.automaticReplySentAt &&
        duplicate.supportRequest.requesterEmail
      ) {
        acknowledgement =
          await sendPendingAcknowledgement(
            duplicate.id,
            duplicate.supportRequest.number,
            duplicate.supportRequest.subject,
            duplicate.supportRequest.requesterEmail,
            duplicate.supportRequest.requesterName,
            duplicate.internetMessageId,
          );
      }

      return NextResponse.json({
        accepted: true,
        duplicate: true,
        acknowledgement,
      });
    }

    const ticketNumber = getTicketNumber(requestSubject);
    const parentId = await referencedRequestId(payload.Headers);
    const message = maskMailCredentials(normalizeMessageBody(payload));
    const providedDate = payload.Date ? new Date(payload.Date) : new Date();
    const incoming = {
      providerMessageId,
      internetMessageId,
      direction: "INBOUND" as const,
      fromEmail,
      toEmail: payload.OriginalRecipient?.trim() || payload.To?.trim() || SUPPORT_EMAIL,
      subject: requestSubject,
      receivedAt: Number.isNaN(providedDate.getTime()) ? new Date() : providedDate,
    };

    if (parentId || ticketNumber) {
      const by = parentId ? Prisma.sql`r.id = ${parentId}` : Prisma.sql`r.number = ${ticketNumber}`;
      const reply = await prisma.$transaction(async tx => {
        const ticket = await replyTarget(tx, by, fromEmail);
        if (!ticket) return null;

        await tx.supportEmailMessage.create({
          data: { ...incoming, supportRequestId: ticket.id },
        });
        const comment = await tx.supportComment.create({
          select: { id: true },
          data: {
            supportRequestId: ticket.id,
            authorName: requesterName || fromEmail,
            authorType: "CLIENT",
            message,
            internal: false,
          },
        });
        await tx.supportRequest.update({
          where: { id: ticket.id },
          data: {
            updatedAt: new Date(),
            ...(ticket.status === "WAITING_FOR_CLIENT" && { status: "UNDER_REVIEW" }),
          },
        });
        await tx.activityLog.create({
          data: {
            clientId: ticket.clientId,
            projectId: ticket.projectId,
            supportRequestId: ticket.id,
            action: "SUPPORT_EMAIL_REPLY_RECEIVED",
            entityType: "SupportRequest",
            entityId: ticket.id,
            description: `Respuesta recibida por correo desde ${fromEmail}.`,
            metadata: { provider: "postmark", providerMessageId, fromEmail, commentId: comment.id },
          },
        });
        return ticket;
      });

      if (reply) {
        revalidatePath("/");
        revalidatePath("/solicitudes");
        revalidatePath(`/solicitudes/${reply.id}`);
        if (reply.clientId) revalidatePath(`/clientes/${reply.clientId}`);
        return NextResponse.json({ accepted: true, kind: "reply", requestNumber: reply.number });
      }
    }

    const association = await findClientAndProject(fromEmail);

    const created = await prisma.$transaction(
      async (transaction) => {
        const supportRequest =
          await transaction.supportRequest.create({
            data: {
              clientId: association.clientId,
              projectId: association.projectId,
              subject: requestSubject,
              description: message,
              priority: "NORMAL",
              status: "RECEIVED",
              source: "EMAIL",
              requesterName,
              requesterEmail: fromEmail,
              internalNotes:
                "Ingreso automático desde hosting@vialoop.cl.",
            },
          });

        const emailMessage =
          await transaction.supportEmailMessage.create({
            data: {
              ...incoming,
              supportRequestId: supportRequest.id,
              automaticReplyRequired: true,
            },
          });

        await transaction.activityLog.create({
          data: {
            clientId: association.clientId,
            projectId: association.projectId,
            supportRequestId: supportRequest.id,
            action: "SUPPORT_REQUEST_CREATED_FROM_EMAIL",
            entityType: "SupportRequest",
            entityId: supportRequest.id,
            description: `Solicitud #${supportRequest.number
              .toString()
              .padStart(4, "0")} creada automáticamente desde ${fromEmail}.`,
            metadata: {
              provider: "postmark",
              providerMessageId,
              automaticallyAssociated:
                Boolean(association.clientId),
            },
          },
        });

        return {
          supportRequest,
          emailMessage,
        };
      },
    );

    const acknowledgement = await sendPendingAcknowledgement(
      created.emailMessage.id,
      created.supportRequest.number,
      created.supportRequest.subject,
      fromEmail,
      requesterName,
      internetMessageId,
    );

    revalidatePath("/");
    revalidatePath("/solicitudes");
    revalidatePath(
      `/solicitudes/${created.supportRequest.id}`,
    );

    if (association.clientId) {
      revalidatePath(`/clientes/${association.clientId}`);
    }

    return NextResponse.json({
      accepted: true,
      kind: "new",
      requestNumber: created.supportRequest.number,
      acknowledgement,
      associated: Boolean(association.clientId),
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" &&
        providerMessageId && await prisma.supportEmailMessage.count({ where: { providerMessageId } })) {
      return NextResponse.json({ accepted: true, duplicate: true, acknowledgement: "not-required" });
    }
    console.error("Error al procesar correo de soporte", { errorName: error instanceof Error ? error.name : undefined });

    return NextResponse.json(
      {
        error:
          "No fue posible procesar el correo de soporte.",
      },
      { status: 500 },
    );
  }
}
