"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { requireUser } from "@/lib/auth";
import { createFlowPayment } from "@/lib/flow";
import { protectMailText } from "@/lib/mail-archive";
import { deliveryInProgress, recipientAddress } from "./delivery";
import { sendEmail } from "@/lib/mail";
import { prisma } from "@/lib/prisma";
import {
  createQuotationPdf,
  parseQuotationMetadata,
  type QuotationItem,
  type QuotationMetadata,
} from "@/lib/quotation";
import { buildQuotationEmail } from "@/lib/quotation-email";
import {
  ensureQuotationSale,
  updateQuotationFromSale,
  synchronizeQuotationPaymentToSale,
} from "@/lib/quotation-sales";
import {
  parseProspectMetadata,
  type ProspectMetadata,
} from "@/lib/prospect";

export type QuotationActionState = {
  ok: boolean;
  message: string;
  quotationId?: string;
  deliveryUnconfirmed?: boolean;
  quotationNumber?: string;
  version?: string;
  blocked?: boolean;
  revisionKey?: string;
};

export type DeleteQuotationResult = {
  ok: boolean;
  message: string;
};

export type AcceptQuotationResult = {
  ok: boolean;
  message: string;
};

function json(
  value: unknown,
): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(value),
  ) as Prisma.InputJsonValue;
}

function text(
  formData: FormData,
  field: string,
) {
  const value = formData.get(field);

  return typeof value === "string"
    ? value.trim()
    : "";
}

function parseItems(
  rawItems: string,
): QuotationItem[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawItems);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed) || parsed.length > 50) return [];
  const items: QuotationItem[] = [];
  for (const item of parsed) {
    if (!item || typeof item.description !== "string" || !item.description.trim() ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
        !Number.isSafeInteger(item.unitPrice) || item.unitPrice < 1) {
      return [];
    }
    items.push({
      description: item.description.trim(),
      detail: typeof item.detail === "string" ? item.detail.trim() : "",
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    });
  }
  return items;
}

function addDays(
  date: Date,
  days: number,
) {
  const result = new Date(date);
  result.setUTCDate(
    result.getUTCDate() + days,
  );
  return result;
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function chileDateKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "America/Santiago",
  }).format(date);
}

function getSender(value: string) {
  if (value === "roberto") {
    return {
      name: "Roberto Manzo M.",
      email: "rmanzo@vialoop.cl",
      role: "Ingeniero de Proyectos Digitales · Diseño web · Sistemas · Hosting",
    };
  }

  return {
    name: "Doris Loayza G.",
    email: "dloayza@vialoop.cl",
    role: "Ventas y Gestión Web & Hosting",
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "No fue posible enviar la cotización.";
}

function quotationDeliveryFailure(
  number: string,
  error: unknown,
  mailAttempted: boolean,
) {
  const smtp = typeof error === "object" && error !== null
    ? error as {
        code?: string;
        command?: string;
        responseCode?: number;
        timeoutType?: string;
        syscall?: string;
        rejected?: unknown[];
      }
    : {};

  console.error("No se completó el envío de la cotización", {
    number,
    stage: mailAttempted ? "smtp" : "pdf",
    code: smtp.code,
    command: smtp.command,
    responseCode: smtp.responseCode,
    timeoutType: smtp.timeoutType,
  });

  if (!mailAttempted) {
    return {
      message: "La cotización quedó guardada. Ocurrió un error al preparar el PDF. Puedes volver a intentarlo desde este folio.",
      deliveryUnconfirmed: false,
    };
  }

  if (smtp.command === "RCPT TO" || smtp.rejected?.length) {
    return {
      message: "La cotización quedó guardada. El servidor rechazó el correo de destino. Revisa la dirección y vuelve a enviarla desde este folio.",
      deliveryUnconfirmed: false,
    };
  }

  if (
    smtp.syscall === "connect" ||
    smtp.code === "EDNS" ||
    ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"].includes(smtp.timeoutType ?? "")
  ) {
    return {
      message: "La cotización quedó guardada. El servidor de correo no respondió a la conexión. Puedes reintentar desde este folio.",
      deliveryUnconfirmed: false,
    };
  }

  if (smtp.code === "EAUTH" || smtp.code === "ECONFIG") {
    return {
      message: "La cotización quedó guardada. La cuenta de correo de Vialoop requiere revisión antes de enviar.",
      deliveryUnconfirmed: false,
    };
  }

  if (smtp.responseCode && smtp.responseCode >= 400 && smtp.responseCode < 600) {
    return {
      message: "La cotización quedó guardada. El servidor de correo rechazó el envío. Puedes reintentar desde este folio.",
      deliveryUnconfirmed: false,
    };
  }

  return {
    message: "La cotización quedó guardada y el envío está por confirmar. Comprueba si el destinatario recibió el correo antes de reenviarlo.",
    deliveryUnconfirmed: true,
  };
}

function appendNote(
  current: string | null,
  note: string,
) {
  return [current, note]
    .filter(Boolean)
    .join("\n");
}

function quotationPaidAt(
  quotation: QuotationMetadata,
) {
  const source =
    quotation.paidAt ||
    quotation.acceptedAt;

  if (source) {
    const parsed = new Date(source);

    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return new Date();
}

function flowAppUrl() {
  const value = process.env.FLOW_APP_URL?.trim().replace(/\/+$/, "");

  if (!value) {
    throw new Error("Falta configurar FLOW_APP_URL para habilitar pagos Flow.");
  }

  return value;
}

function flowCommerceOrder(quotationId: string) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const quotationReference = quotationId.replace(/[^a-zA-Z0-9]/g, "").slice(-12);
  return `PVQ-${quotationReference}-${Date.now()}-${suffix}`;
}

async function createQuotationFlowPayment({
  quotationId,
  quotationNumber,
  clientId,
  recipientEmail,
  amount,
  dueDate,
  previousPaymentId,
}: {
  quotationId: string;
  quotationNumber: string;
  clientId: string;
  recipientEmail: string;
  amount: number;
  dueDate: string;
  previousPaymentId?: string;
}) {
  const payment = await prisma.payment.create({
    data: {
      clientId,
      description: `Pago de cotización ${quotationNumber}`,
      amount,
      dueDate: new Date(`${dueDate}T12:00:00.000Z`),
      status: "PENDING",
      method: "FLOW",
      reference: `quotation:${quotationId}`,
      notes: `Enlace Flow generado desde ${quotationNumber}.`,
    },
  });

  try {
    const commerceOrder = flowCommerceOrder(quotationId);
    const appUrl = flowAppUrl();
    const flow = await createFlowPayment({
      signal: AbortSignal.timeout(8_000),
      commerceOrder,
      subject: `Cotización ${quotationNumber}`,
      amount,
      email: recipientEmail,
      urlConfirmation: `${appUrl}/api/flow/confirmacion`,
      urlReturn: `${appUrl}/api/flow/retorno`,
      optional: {
        source: "quotation",
        quotationId,
        quotationNumber,
        paymentId: payment.id,
        clientId,
      },
    });

    await prisma.$transaction([
      prisma.flowOrder.create({
        data: {
          paymentId: payment.id,
          commerceOrder,
          flowOrder: flow.flowOrder,
          token: flow.token,
          paymentUrl: flow.url,
          status: "PENDING",
          amount,
          payerEmail: recipientEmail,
          subject: `Cotización ${quotationNumber}`,
          rawResponse: {
            source: "quotation",
            quotationId,
            quotationNumber,
            paymentUrl: flow.url,
          },
        },
      }),
      ...(previousPaymentId
        ? [
            prisma.payment.updateMany({
              where: {
                id: previousPaymentId,
                status: { in: ["PENDING", "OVERDUE"] },
              },
              data: {
                status: "CANCELLED",
                notes: `Enlace reemplazado por una nueva versión de ${quotationNumber}.`,
              },
            }),
          ]
        : []),
    ]);

    return {
      paymentId: payment.id,
      paymentUrl: flow.url,
    };
  } catch (error) {
    await prisma.payment.delete({ where: { id: payment.id } }).catch(() => undefined);
    throw error;
  }
}

function accepting(log: { action: string; metadata: Prisma.JsonValue }) {
  if (log.action !== "QUOTATION_ACCEPTING") return false;
  const startedAt = (log.metadata as { acceptingAt?: string } | null)?.acceptingAt;
  return !!startedAt && Date.now() - Date.parse(startedAt) < 90_000;
}

export async function createAndSendQuotation(
  previousState: QuotationActionState,
  formData: FormData,
): Promise<QuotationActionState> {
  const user = await requireUser();
  const editQuotationId = text(formData, "editQuotationId");
  const draftId = text(formData, "draftId");
  const version = text(formData, "version");
  const retryState = {
    version,
    quotationNumber: previousState.quotationNumber,
    quotationId: editQuotationId || undefined,
    deliveryUnconfirmed: previousState.deliveryUnconfirmed,
  };
  const clientId = text(formData, "clientId");
  const recipientEmail = recipientAddress(text(formData, "recipientEmail")).toLowerCase();
  const contactName = text(formData, "contactName");
  const referenceName = text(formData, "referenceName");
  const projectName = text(formData, "projectName");
  const notes = text(formData, "notes");
  const items = parseItems(text(formData, "items"));
  const paymentOption =
    text(formData, "paymentOption") === "TRANSFER_FLOW"
      ? ("TRANSFER_FLOW" as const)
      : ("TRANSFER" as const);

  const validDays = Number(text(formData, "validDays") || "15");
  if (!editQuotationId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(draftId)) {
    return { ok: false, message: "Actualiza el formulario antes de preparar la cotización." };
  }
  if (!Number.isSafeInteger(validDays) || validDays < 1 || validDays > 90) {
    return { ...retryState, ok: false, message: "Usa una vigencia de 1 a 90 días." };
  }
  if (recipientEmail.length > 254 || !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(recipientEmail)) {
    return { ...retryState, ok: false, message: "Indica un único correo de destino válido." };
  }
  if (!clientId || !items.length || /[\r\n]/.test(projectName)) {
    return {
      ...retryState,
      ok: false,
      message: "Selecciona un cliente y completa el nombre, cantidad y valor de cada servicio.",
    };
  }

  const [client, existingQuotationLog] = await Promise.all([
    prisma.client.findUnique({
      where: {
        id: clientId,
      },
      select: {
        id: true,
        businessName: true,
        tradeName: true,
        rut: true,
        status: true,
      },
    }),
    editQuotationId
      ? prisma.activityLog.findFirst({
          where: {
            id: editQuotationId,
            entityType: "Quotation",
          },
        })
      : Promise.resolve(null),
  ]);

  if (!client || client.status !== "ACTIVE") {
    return {
      ...retryState,
      ok: false,
      message:
        "Selecciona un cliente activo.",
    };
  }

  const existingQuotation = existingQuotationLog
    ? parseQuotationMetadata(existingQuotationLog.metadata)
    : null;

  const conflict = {
    ok: false,
    blocked: true,
    quotationId: editQuotationId || "q-" + draftId,
    message: "Este folio ya se está procesando o cambió en otra ventana. Abre la versión actual para revisar el envío.",
  };
  if (existingQuotationLog && existingQuotation && (accepting(existingQuotationLog) || deliveryInProgress(existingQuotation) ||
    (existingQuotation.deliveryAttemptAt ?? "") !== version)) {
    return conflict;
  }

  if (editQuotationId && (!existingQuotationLog || !existingQuotation)) {
    return {
      ok: false,
      blocked: true,
      message: "La cotización que intentas editar ya no existe.",
    };
  }

  if (
    existingQuotation &&
    (existingQuotation.saleId || existingQuotation.commercialStatus === "ACCEPTED" ||
      existingQuotation.commercialStatus === "PAID")
  ) {
    return {
      ok: false,
      blocked: true,
      message:
        "Una cotización aceptada o pagada no se edita. Duplícala para emitir una nueva versión sin alterar el historial.",
    };
  }

  const netAmount = items.reduce(
    (total, item) =>
      total +
      item.quantity *
        item.unitPrice,
    0,
  );

  const taxAmount =
    Math.round(netAmount * 0.19);

  const totalAmount =
    netAmount + taxAmount;

  if (!Number.isSafeInteger(totalAmount) || totalAmount >= 10_000_000_000) {
    return { ...retryState, ok: false, message: "Revisa los valores. El total excede el máximo de la venta." };
  }
  const now = new Date();
  const issuedAt = chileDateKey(now);
  const sender = getSender(text(formData, "sender"));
  const deliveryAttemptAt = now.toISOString();
  const quotationId = editQuotationId || "q-" + draftId;
  const mailId = randomUUID();
  const metadata: QuotationMetadata = {
    ...existingQuotation,
    number: existingQuotation?.number ?? "",
    clientId,
    clientName:
      client.tradeName ||
      client.businessName,
    clientTaxId:
      client.rut || undefined,
    contactName,
    recipientEmail,
    referenceName: referenceName || projectName || "Propuesta comercial",
    projectName,
    items,
    netAmount,
    taxAmount,
    totalAmount,
    issuedAt,
    validUntil: dateKey(addDays(new Date(issuedAt + "T12:00:00Z"), validDays)),
    notes:
      notes ||
      "Valores expresados en pesos chilenos. La propuesta considera los servicios indicados y tiene la vigencia señalada.",
    senderName: sender.name,
    senderEmail: sender.email,
    senderRole: sender.role,
    paymentOption,
    commercialStatus: "DRAFT",
    paymentStatus: "NOT_CREATED",
    acceptedAt: undefined,
    acceptedBy: undefined,
    paidAt: undefined,
    saleId: undefined,
    flowPaymentId: undefined,
    flowPaymentUrl: undefined,
    emailStatus: "PENDING",
    deliveryAttemptAt,
    messageId: undefined,
    lastError: undefined,
    expiryNotificationSentAt: undefined,
    expiryNotificationMessageId: undefined,
    expiryNotificationLastAttemptAt: undefined,
    expiryNotificationLastError: undefined,
  };

  // Claim the folio and reserve an immutable copy of this attempt together.
  // The transaction ends before generating the PDF or opening SMTP.
  const prepared = await prisma.$transaction(async (tx) => {
    if (!existingQuotationLog) {
      const counter = await tx.counter.upsert({
        where: { key: "quotation-number" },
        update: { nextValue: { increment: 1 } },
        create: { key: "quotation-number", nextValue: 2 },
        select: { nextValue: true },
      });
      metadata.number = "COT-" + issuedAt.slice(0, 4) + "-" + String(counter.nextValue - 1).padStart(4, "0");
    }

    const number = metadata.number;
    const data = {
      userId: user.id,
      clientId,
      action: existingQuotationLog ? "QUOTATION_UPDATED" : "QUOTATION_CREATED",
      entityId: number,
      description: number + " preparada para " + metadata.clientName + ".",
      metadata: json(metadata),
    };
    if (existingQuotationLog) {
      const claim = await tx.activityLog.updateMany({
        where: {
          id: quotationId,
          action: existingQuotationLog.action,
          metadata: { equals: json(existingQuotationLog.metadata) },
        },
        data,
      });
      if (!claim.count) return null;
    } else {
      await tx.activityLog.create({ data: { ...data, id: quotationId, entityType: "Quotation" } });
    }
    if (existingQuotation?.flowPaymentId) {
      const replaced = await tx.payment.updateMany({
        where: { id: existingQuotation.flowPaymentId, clientId: existingQuotation.clientId, status: { in: ["PENDING", "OVERDUE"] } },
        data: { status: "CANCELLED", notes: "Cobro reemplazado al reenviar " + number + "." },
      });
      if (!replaced.count && await tx.payment.findFirst({
        where: { id: existingQuotation.flowPaymentId, clientId: existingQuotation.clientId, status: "PAID" },
      })) throw new Error("La cotización ya fue pagada.");
    }

    const email = buildQuotationEmail(metadata);
    const archive = {
      quotationId,
      quotationNumber: number,
      recipient: recipientEmail,
      subject: email.subject,
      protectedText: protectMailText(mailId, email.text),
    };
    await tx.activityLog.create({
      data: {
        id: mailId,
        userId: user.id,
        clientId,
        entityType: "QuotationEmail",
        entityId: quotationId,
        action: "QUOTATION_EMAIL_SENDING",
        metadata: archive,
      },
    });
    return { email, archive };
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  });
  if (!prepared) return conflict;

  const number = metadata.number;
  const { email, archive } = prepared;
  async function recordOutcome(
    status: "SENT" | "FAILED" | "UNCONFIRMED",
    description: string,
    result: QuotationMetadata,
  ) {
    await prisma.$transaction([
      prisma.activityLog.updateMany({
        where: {
          id: quotationId,
          metadata: { path: ["deliveryAttemptAt"], equals: deliveryAttemptAt },
        },
        data: {
          action: status === "SENT" ? "QUOTATION_SENT" : "QUOTATION_SEND_" + status,
          description,
          metadata: json(result),
        },
      }),
      prisma.activityLog.update({
        where: { id: mailId },
        data: {
          action: "QUOTATION_EMAIL_" + status,
          description,
          metadata: json({ ...archive, messageId: result.messageId, failure: result.lastError }),
        },
      }),
    ]);
  }

  let messageId = "";
  let mailAttempted = false;

  try {
    const pdf =
      await createQuotationPdf(
        metadata,
      );

    mailAttempted = true;
    const result = await sendEmail({
      to: recipientEmail,
      subject: email.subject,
      text: email.text,
      html: email.html,
      fromEmail: sender.email,
      fromName: sender.name,
      replyTo: sender.email,
      mailAccount: "default",
      retryOnSmtpConnectionFailure: true,
      signal: AbortSignal.timeout(25_000),
      attachments: [
        {
          filename: `Cotizacion-${number}-Vialoop.pdf`,
          content: pdf,
          contentType: "application/pdf",
        },
      ],
    });

    if (!result.accepted.length) {
      throw Object.assign(new Error("El servidor no aceptó destinatarios."), {
        code: "EENVELOPE",
        command: "RCPT TO",
      });
    }

    messageId = result.messageId;
  } catch (error) {
    const failure = quotationDeliveryFailure(number, error, mailAttempted);

    await recordOutcome(
      failure.deliveryUnconfirmed ? "UNCONFIRMED" : "FAILED",
      number + ". " + failure.message,
      {
        ...metadata,
        emailStatus: failure.deliveryUnconfirmed ? "PENDING" : "FAILED",
        lastError: failure.message,
      },
    );

    revalidatePath("/clientes/" + clientId);
    revalidatePath("/hosting/correos");
    revalidatePath("/cotizaciones");

    return {
      ok: false,
      ...failure,
      quotationId,
      quotationNumber: number,
      version: deliveryAttemptAt,
    };
  }

  const sentMetadata: QuotationMetadata = {
    ...metadata,
    emailStatus: "SENT",
    commercialStatus: "SENT",
    messageId,
  };

  try {
    await recordOutcome("SENT", number + " enviada a " + recipientEmail + ".", sentMetadata);
  } catch (error) {
    console.error(
      `La cotización ${number} fue enviada, pero no se pudo actualizar su registro:`,
      error,
    );

    revalidatePath("/cotizaciones");

    return {
      ok: true,
      message: `${number} fue enviada a ${recipientEmail}, pero el registro interno quedó pendiente de actualización.`,
      quotationId,
      quotationNumber: number,
    };
  }

  revalidatePath("/");
  revalidatePath("/cotizaciones");
  revalidatePath("/pagos");
  revalidatePath("/hosting/correos");
  revalidatePath(`/clientes/${clientId}`);

  return {
    ok: true,
    message: `${number} ${existingQuotation ? "actualizada y reenviada" : "enviada"} a ${recipientEmail}.`,
    quotationId,
    quotationNumber: number,
  };
}

export async function acceptQuotation(
  quotationId: string,
  version?: string,
): Promise<AcceptQuotationResult> {
  const user = await requireUser();
  const quotationLog = await prisma.activityLog.findFirst({
    where: {
      id: quotationId,
      entityType: "Quotation",
    },
  });
  const quotation = quotationLog
    ? parseQuotationMetadata(quotationLog.metadata)
    : null;

  if (!quotationLog || !quotation) {
    return {
      ok: false,
      message: "La cotización ya no existe o su registro no es válido.",
    };
  }

  if (version !== undefined && version !== (quotation.deliveryAttemptAt ?? "")) {
    return { ok: false, message: "El folio cambió en otra ventana. Actualiza la página para revisar la versión vigente." };
  }
  if (deliveryInProgress(quotation) || accepting(quotationLog)) {
    return { ok: false, message: "Ya se está procesando esta cotización. Espera a que termine." };
  }

  // Two operators may accept the same version. Claim it before creating any
  // charge, without keeping a database transaction open while waiting for Flow.
  const acceptingAt = new Date().toISOString();
  const claim = await prisma.activityLog.updateMany({
    where: {
      id: quotationId,
      action: quotationLog.action,
      metadata: { equals: json(quotationLog.metadata) },
    },
    data: {
      action: "QUOTATION_ACCEPTING",
      metadata: json({ ...quotation, acceptingAt }),
    },
  });
  if (!claim.count) {
    return { ok: false, message: "Esta cotización cambió. Revisa la versión actual antes de aceptarla." };
  }
  try {
    return await completeAcceptance(quotationLog, quotation, user);
  } finally {
    // Successful acceptance replaces the claim. Release it on any early return.
    await prisma.activityLog.updateMany({
      where: {
        id: quotationId,
        action: "QUOTATION_ACCEPTING",
        metadata: { path: ["acceptingAt"], equals: acceptingAt },
      },
      data: {
        action: quotationLog.action,
        metadata: json(quotationLog.metadata),
      },
    });
  }
}

async function completeAcceptance(
  quotationLog: { id: string },
  quotation: QuotationMetadata,
  user: { id: string; name: string },
): Promise<AcceptQuotationResult> {
  const existingPayment = await prisma.payment.findFirst({
    where: {
      clientId: quotation.clientId,
      AND: [{ OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] }],
      status: {
        in: ["PENDING", "OVERDUE", "PAID"],
      },
      OR: [
        { reference: `quotation:${quotationLog.id}` },
        ...(quotation.flowPaymentId
          ? [{ id: quotation.flowPaymentId }]
          : []),
      ],
    },
    orderBy: {
      createdAt: "desc",
    },
    include: {
      flowOrders: {
        where: { status: "PENDING" },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (quotation.saleId) {
    const currentSale = await prisma.sale.findFirst({
      where: { id: quotation.saleId, clientId: quotation.clientId },
      select: { number: true, status: true, payments: { select: { id: true }, take: 1 } },
    });
    if (currentSale?.status === "CANCELLED") {
      return { ok: false, message: "La venta está anulada. Duplica la propuesta para generar una nueva cotización." };
    }
    if (currentSale?.payments.length) {
      return {
        ok: true,
        message: `La venta N.º ${currentSale.number} ya registra pagos. Gestiona el saldo desde Ventas.`,
      };
    }
  }

  if (
    quotation.commercialStatus === "PAID" ||
    existingPayment?.status === "PAID"
  ) {
    const reconciliation = await prisma.$transaction(async (transaction) => {
      const paidAt =
        existingPayment?.paidAt ??
        quotationPaidAt(quotation);
      let paidPayment: Pick<
        NonNullable<typeof existingPayment>,
        "id" | "paidAt" | "amount" | "method"
      > | null =
        existingPayment?.status === "PAID"
          ? existingPayment
          : null;

      if (
        !paidPayment &&
        quotation.commercialStatus === "PAID"
      ) {
        paidPayment =
          existingPayment &&
          (existingPayment.status === "PENDING" ||
            existingPayment.status === "OVERDUE")
            ? await transaction.payment.update({
                where: { id: existingPayment.id },
                data: {
                  status: "PAID",
                  paidAt,
                  method: existingPayment.method ?? "OTHER",
                  notes: appendNote(
                    existingPayment.notes,
                    `Pago histórico conciliado desde ${quotation.number}.`,
                  ),
                },
              })
            : await transaction.payment.create({
                data: {
                  clientId: quotation.clientId,
                  description: `Pago histórico de cotización ${quotation.number}`,
                  amount: quotation.totalAmount,
                  dueDate: new Date(
                    `${quotation.validUntil || chileDateKey()}T12:00:00.000Z`,
                  ),
                  paidAt,
                  status: "PAID",
                  method: "OTHER",
                  reference: `quotation:${quotationLog.id}`,
                  notes: `Cobro histórico creado al conciliar ${quotation.number} con Ventas.`,
                },
              });
      }

      if (paidPayment) {
        return synchronizeQuotationPaymentToSale(transaction, {
          quotationId: quotationLog.id,
          paymentId: paidPayment.id,
          paidAt: paidPayment.paidAt ?? paidAt,
          amount: Number(paidPayment.amount),
          method: paidPayment.method ?? "OTHER",
        });
      }

      return { synchronized: false as const };
    });

    revalidatePath("/");
    revalidatePath("/cotizaciones");
    revalidatePath("/ventas");
    revalidatePath(`/clientes/${quotation.clientId}`);

    return {
      ok: reconciliation.synchronized,
      message: reconciliation.synchronized
        ? `${quotation.number} está pagada y vinculada con su venta.`
        : `No fue posible conciliar ${quotation.number} con su venta.`,
    };
  }

  if (
    quotation.commercialStatus !== "SENT" &&
    quotation.commercialStatus !== "ACCEPTED"
  ) {
    return {
      ok: false,
      message:
        "Primero envía correctamente la cotización. Luego podrás aceptar la versión que recibió el cliente.",
    };
  }

  const today = chileDateKey();
  const dueDate =
    quotation.validUntil && quotation.validUntil >= today
      ? quotation.validUntil
      : today;
  let paymentId = existingPayment?.status === "PENDING" ||
      existingPayment?.status === "OVERDUE"
    ? existingPayment.id
    : "";
  let paymentUrl = existingPayment?.flowOrders[0]?.paymentUrl ?? "";

  if (!paymentId) {
    if (quotation.paymentOption === "TRANSFER_FLOW") {
      try {
        const flow = await createQuotationFlowPayment({
          quotationId: quotationLog.id,
          quotationNumber: quotation.number,
          clientId: quotation.clientId,
          recipientEmail: quotation.recipientEmail,
          amount: quotation.totalAmount,
          dueDate,
        });
        paymentId = flow.paymentId;
        paymentUrl = flow.paymentUrl;
      } catch (error) {
        return {
          ok: false,
          message: `No fue posible preparar el cobro Flow: ${errorMessage(error)}`,
        };
      }
    } else {
      const payment = await prisma.payment.create({
        data: {
          clientId: quotation.clientId,
          description: `Pago de cotización ${quotation.number}`,
          amount: quotation.totalAmount,
          dueDate: new Date(`${dueDate}T12:00:00.000Z`),
          status: "PENDING",
          method: "BANK_TRANSFER",
          reference: `quotation:${quotationLog.id}`,
          notes: `${quotation.number} aceptada; pago pendiente por transferencia.`,
        },
      });
      paymentId = payment.id;
    }
  }

  const newlyAccepted = quotation.commercialStatus !== "ACCEPTED";
  const acceptedAt = quotation.acceptedAt ?? new Date().toISOString();
  const candidates = await prisma.activityLog.findMany({
    where: {
      entityType: "Prospect",
      OR: [
        ...(quotation.followUpId ? [{ id: quotation.followUpId }] : []),
        { clientId: quotation.clientId },
        { entityId: quotation.recipientEmail },
        { entityId: quotation.clientName },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 30,
  });
  const linkedProspect = candidates
    .map((log) => ({
      log,
      metadata: parseProspectMetadata(log.metadata),
    }))
    .find(
      (candidate) =>
        candidate.metadata?.quotations.some(
          (item) =>
            item.id === quotationLog.id ||
            item.number === quotation.number,
        ),
    );
  const acceptedMetadata: QuotationMetadata = {
    ...quotation,
    commercialStatus: "ACCEPTED",
    paymentStatus: "PENDING",
    acceptedAt,
    acceptedBy: quotation.acceptedBy ?? user.name,
    flowPaymentId: paymentId,
    flowPaymentUrl: paymentUrl || undefined,
  };

  const acceptedSale = await prisma.$transaction(async (transaction) => {
    const sale = await ensureQuotationSale(
      transaction,
      quotationLog.id,
      acceptedMetadata,
    );
    const linkedMetadata: QuotationMetadata = {
      ...acceptedMetadata,
      saleId: sale.id,
    };

    await transaction.activityLog.update({
      where: { id: quotationLog.id },
      data: {
        userId: user.id,
        action: "QUOTATION_ACCEPTED",
        description: `${quotation.number} aceptada por ${user.name}; cobro pendiente.`,
        metadata: json(linkedMetadata),
      },
    });

    if (linkedProspect?.metadata && newlyAccepted) {
      const prospectMetadata: ProspectMetadata = {
        ...linkedProspect.metadata,
        status: "WON",
        lastContactAt: today,
        nextFollowUp: "",
        nextAction: `Cobro pendiente de ${quotation.number}`,
        updatedAt: acceptedAt,
        activities: [
          {
            id: randomUUID(),
            contactedAt: today,
            nextFollowUp: "",
            action: "Cotización aceptada",
            note: `${quotation.number} aceptada internamente. Se generó el cobro pendiente por ${quotation.totalAmount.toLocaleString("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 })}.`,
            responsible: user.name,
            createdAt: acceptedAt,
          },
          ...linkedProspect.metadata.activities,
        ].slice(0, 100),
      };

      await transaction.activityLog.update({
        where: { id: linkedProspect.log.id },
        data: {
          userId: user.id,
          action: "PROSPECT_QUOTATION_ACCEPTED",
          description: `${quotation.number} aceptada; la oportunidad quedó ganada y el cobro pendiente.`,
          metadata: json(prospectMetadata),
        },
      });
    }

    // Legacy acceptances can match a sale that was already partly paid.
    await transaction.$queryRaw`SELECT id FROM "Sale" WHERE id = ${sale.id} FOR UPDATE`;
    const payments = await transaction.salePayment.aggregate({
      where: { saleId: sale.id }, _sum: { amount: true },
    });
    const collected = Number(payments._sum.amount ?? 0);
    if (collected) await updateQuotationFromSale(transaction, sale.id);
    return { ...sale, collected };
  });

  revalidatePath("/");
  revalidatePath("/cotizaciones");
  revalidatePath("/pagos");
  revalidatePath("/ventas");
  revalidatePath(`/clientes/${quotation.clientId}`);

  return {
    ok: true,
    message: acceptedSale.collected
      ? `${quotation.number} vinculada a la venta N.º ${acceptedSale.number} con sus abonos registrados.`
      : newlyAccepted
      ? `${quotation.number} quedó aceptada, registrada como venta N.º ${acceptedSale.number} y pendiente de pago.`
      : `${quotation.number} quedó vinculada con la venta N.º ${acceptedSale.number} y mantiene su cobro pendiente.`,
  };
}

function withoutQuotationNote(
  notes: string,
  quotationNumber: string,
) {
  return notes
    .split("\n")
    .filter(
      (line) =>
        !line.includes(quotationNumber),
    )
    .join("\n")
    .trim();
}

function removeQuotationFromProspect(
  metadata: ProspectMetadata,
  quotationId: string,
  quotationNumber: string,
  validUntil: string,
): ProspectMetadata {
  const quotations =
    metadata.quotations.filter(
      (quotation) =>
        quotation.id !== quotationId &&
        quotation.number !== quotationNumber,
    );
  const remainingDeadlines = quotations
    .map((quotation) => quotation.validUntil)
    .filter(Boolean)
    .sort();
  const nextFollowUp =
    metadata.nextFollowUp === validUntil
      ? remainingDeadlines[0] || ""
      : metadata.nextFollowUp;

  return {
    ...metadata,
    nextFollowUp,
    notes: withoutQuotationNote(
      metadata.notes,
      quotationNumber,
    ),
    updatedAt: new Date().toISOString(),
    quotations,
  };
}

export async function deleteQuotation(
  quotationId: string,
  version?: string,
): Promise<DeleteQuotationResult> {
  const user = await requireUser();

  if (!quotationId.trim()) {
    return {
      ok: false,
      message: "La cotización no es válida.",
    };
  }

  const quotationLog =
    await prisma.activityLog.findFirst({
      where: {
        id: quotationId,
        entityType: "Quotation",
      },
    });
  const quotation = quotationLog
    ? parseQuotationMetadata(
        quotationLog.metadata,
      )
    : null;

  if (!quotationLog || !quotation) {
    return {
      ok: false,
      message:
        "La cotización ya no existe o su registro no es válido.",
    };
  }

  if (version !== undefined && version !== (quotation.deliveryAttemptAt ?? "")) {
    return { ok: false, message: "El folio cambió en otra ventana. Actualiza la página para revisar la versión vigente." };
  }
  if (deliveryInProgress(quotation) || accepting(quotationLog)) {
    return { ok: false, message: "El folio está en proceso. Espera a que termine antes de eliminarlo." };
  }

  const settledPayment = await prisma.payment.findFirst({
    where: {
      status: "PAID",
      OR: [
        { reference: `quotation:${quotationId}` },
        ...(quotation.flowPaymentId
          ? [{ id: quotation.flowPaymentId }]
          : []),
      ],
    },
    select: { id: true },
  });

  if (
    quotation.commercialStatus === "ACCEPTED" ||
    quotation.commercialStatus === "PAID" ||
    quotation.saleId ||
    settledPayment
  ) {
    return {
      ok: false,
      message:
        "Una cotización aceptada o pagada forma parte del historial comercial y no se elimina. Gestiona su venta o cobro asociado.",
    };
  }

  const prospectMatches: Prisma.ActivityLogWhereInput[] = [
    ...(quotation.followUpId
      ? [{ id: quotation.followUpId }]
      : []),
    ...(quotationLog.clientId
      ? [{ clientId: quotationLog.clientId }]
      : []),
    ...(quotation.recipientEmail
      ? [{ entityId: quotation.recipientEmail }]
      : []),
    ...(quotation.clientName
      ? [{ entityId: quotation.clientName }]
      : []),
  ];
  const prospectLogs =
    await prisma.activityLog.findMany({
      where: {
        entityType: "Prospect",
        OR: prospectMatches,
      },
      take: 100,
    });
  const linkedProspects = prospectLogs
    .map((log) => ({
      log,
      metadata: parseProspectMetadata(
        log.metadata,
      ),
    }))
    .filter(
      (
        item,
      ): item is {
        log: (typeof prospectLogs)[number];
        metadata: ProspectMetadata;
      } =>
        Boolean(item.metadata) &&
        item.metadata!.quotations.some(
          (itemQuotation) =>
            itemQuotation.id === quotationId ||
            itemQuotation.number ===
              quotation.number,
        ),
    );

  await prisma.$transaction(
    async (transaction) => {
      if (quotation.flowPaymentId) {
        await transaction.payment.updateMany({
          where: {
            id: quotation.flowPaymentId,
            status: { in: ["PENDING", "OVERDUE"] },
          },
          data: {
            status: "CANCELLED",
            notes: `Pago cancelado porque ${quotation.number} fue eliminada.`,
          },
        });
      }

      for (const prospect of linkedProspects) {
        const nextMetadata =
          removeQuotationFromProspect(
            prospect.metadata,
            quotationId,
            quotation.number,
            quotation.validUntil,
          );

        await transaction.activityLog.update({
          where: {
            id: prospect.log.id,
          },
          data: {
            userId: user.id,
            action:
              "PROSPECT_QUOTATION_REMOVED",
            description: `${quotation.number} eliminada del seguimiento de ${quotation.clientName}.`,
            metadata: json(nextMetadata),
          },
        });
      }

      const deleted =
        await transaction.activityLog.deleteMany({
          where: {
            id: quotationId,
            entityType: "Quotation",
            action: quotationLog.action,
            metadata: { equals: json(quotationLog.metadata) },
          },
        });

      if (deleted.count !== 1) {
        throw new Error(
          "La cotización cambió mientras se intentaba eliminar.",
        );
      }

      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId:
            quotationLog.clientId || undefined,
          action: "QUOTATION_DELETED",
          entityType: "QuotationAudit",
          entityId: quotation.number,
          description: `${quotation.number} eliminada del historial de cotizaciones.`,
          metadata: {
            quotationId,
            quotationNumber: quotation.number,
            clientName: quotation.clientName,
            deletedAt: new Date().toISOString(),
          },
        },
      });
    },
  );

  revalidatePath("/");
  revalidatePath("/cotizaciones");
  revalidatePath("/pagos");

  if (quotationLog.clientId) {
    revalidatePath(
      `/clientes/${quotationLog.clientId}`,
    );
  }

  return {
    ok: true,
    message: `${quotation.number} fue eliminada correctamente.`,
  };
}
