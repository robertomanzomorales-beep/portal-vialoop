"use server";

import { preventOverlappingFlow, updateQuotationFromSale } from "@/lib/quotation-sales";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { createFlowPayment } from "@/lib/flow";
import type { Prisma } from "@/generated/prisma/client";
import { mailFailure, refreshClientMail } from "@/lib/client-mail";
import { protectMailText } from "@/lib/mail-archive";
import { balanceFields, chargeBalances, unresolvedOrders } from "./balance";
import { duplicateOperation } from "@/lib/sale-payments";
import { sendEmail } from "@/lib/mail";
import { buildManualChargeEmail } from "@/lib/manual-charge-email-template";
import { prisma } from "@/lib/prisma";
import { lockSaleCharge, synchronizeSaleFlowPayment } from "@/lib/sale-flow-payment-processor";

export type ChargeActionState = {
  ok: boolean;
  chargeId?: string;
  message: string;
};

const EMPTY_STATE: ChargeActionState = {
  ok: false,
  message: "",
};

function text(formData: FormData, field: string) {
  const value = formData.get(field);
  return typeof value === "string" ? value.trim() : "";
}

function optionalText(formData: FormData, field: string) {
  return text(formData, field) || null;
}

function parseMoney(value: string) {
  const amount = Number(value);

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("Ingresa un monto mayor que cero.");
  }

  return amount;
}

function parseOptionalDate(value: string) {
  if (!value) {
    return null;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("La fecha límite no es válida.");
  }

  const date = new Date(`${value}T12:00:00.000Z`);

  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("La fecha límite no es válida.");
  }

  return date;
}

function validEmail(value: string) {
  if (value.length > 254 || !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(value)) {
    throw new Error("El correo del destinatario no es válido.");
  }

  return value;
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.name.startsWith("Prisma")) {
    return "No se pudo consultar el cobro. Revisa su estado antes de repetir la operación.";
  }
  return error instanceof Error
    ? error.message
    : "No fue posible completar la operación.";
}

function appUrl() {
  const value = process.env.FLOW_APP_URL?.trim().replace(/\/+$/, "");

  if (!value) {
    throw new Error("Falta configurar FLOW_APP_URL.");
  }

  return value;
}

function paymentsEmail() {
  return (
    process.env.PAYMENTS_SMTP_FROM_EMAIL?.trim() ||
    process.env.PAYMENTS_SMTP_USER?.trim() ||
    "pagos@vialoop.cl"
  );
}

function commerceOrder() {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  return `PVC-${Date.now()}-${suffix}`;
}

function checkDeliveryFinished(charge: { emailStatus: string; lastAttemptAt: Date | null }) {
  if (charge.emailStatus === "PENDING" && charge.lastAttemptAt &&
      Date.now() - charge.lastAttemptAt.getTime() < 60_000) {
    throw new Error("Se está enviando este cobro. Espera a que termine el envío.");
  }
}

function flowSubject(value: string) {
  const subject = value.trim();
  return subject.length <= 120 ? subject : `${subject.slice(0, 117)}...`;
}

function refreshCharge(clientId?: string) {
  revalidatePath("/");
  revalidatePath("/ventas");
  revalidatePath("/cotizaciones");
  revalidatePath("/pagos");
  revalidatePath("/cobros");
  if (clientId) refreshClientMail(clientId);
}

async function readOpenCharge(tx: Prisma.TransactionClient, id: string) {
  await lockSaleCharge(tx, id);
  const charge = await tx.manualCharge.findUnique({
    where: { id },
    include: {
      payment: { select: { id: true } },
      sale: {
        select: {
          ...balanceFields,
          clientId: true,
          client: { select: { businessName: true, tradeName: true } },
        },
      },
      flowOrders: { ...unresolvedOrders, select: { id: true, status: true, paymentUrl: true } },
    },
  });
  if (!charge || charge.payment || charge.status === "CANCELLED" || charge.status === "PAID") {
    throw new Error("El cobro ya no está abierto.");
  }
  if (charge.flowOrders.length > 1 || charge.flowOrders[0]?.status === "PAID") {
    throw new Error("Revisa las órdenes de Flow de este cobro antes de continuar.");
  }
  const { openIds, available } = chargeBalances(charge.sale);
  const canReopen = charge.status === "REJECTED" && Number(charge.amount) <= available;
  if (!openIds.has(id) && !canReopen) {
    throw new Error("El saldo de la venta cambió. Revisa sus pagos y cobros abiertos antes de continuar.");
  }
  return charge;
}

async function ensureFlowOrderForCharge(chargeId: string) {
  const charge = await prisma.manualCharge.findUnique({
    where: { id: chargeId },
    include: {
      flowOrders: {
        where: {
          status: "PENDING",
        },
        orderBy: {
          createdAt: "desc",
        },
      },
    },
  });

  if (!charge) {
    throw new Error("El cobro seleccionado ya no existe.");
  }

  if (charge.status === "PAID" || charge.status === "CANCELLED") {
    throw new Error("El cobro ya no se encuentra abierto.");
  }
  if (charge.method !== "FLOW") return null;

  const reusableOrder = charge.flowOrders.find((order) =>
    Boolean(order.paymentUrl),
  );

  if (reusableOrder?.paymentUrl) {
    return reusableOrder.paymentUrl;
  }

  if (charge.flowOrders.length) throw new Error("Existe una orden de Flow pendiente sin enlace. Verifica la orden antes de volver a cobrar.");

  const orderReference = commerceOrder();
  const subject = flowSubject(charge.concept);
  const baseUrl = appUrl();
  const flow = await createFlowPayment({
    commerceOrder: orderReference,
    subject,
    amount: Number(charge.amount),
    email: charge.recipientEmail,
    urlConfirmation: `${baseUrl}/api/cobros/flow/confirmacion`,
    urlReturn: `${baseUrl}/api/cobros/flow/retorno`,
    signal: AbortSignal.timeout(8_000),
  }).catch(() => {
    throw new Error("Flow no confirmó la creación del enlace de pago.");
  });

  await prisma.saleFlowOrder.create({
    data: {
      manualChargeId: charge.id,
      commerceOrder: orderReference,
      flowOrder: flow.flowOrder,
      token: flow.token,
      paymentUrl: flow.url,
      status: "PENDING",
      amount: charge.amount,
      payerEmail: charge.recipientEmail,
      subject,
      rawResponse: {
        source: "manual-sale-charge",
        flowOrder: flow.flowOrder,
        token: flow.token,
        paymentUrl: flow.url,
      },
    },
  });

  return flow.url;
}

type Attempt = {
  id: string;
  userId: string;
  clientId: string;
  number: number;
  lastAttemptAt: Date;
};

async function prepareDelivery(attempt: Attempt, paymentUrl: string | null) {
  return prisma.$transaction(async (tx) => {
    const charge = await readOpenCharge(tx, attempt.id);
    if (charge.lastAttemptAt?.getTime() !== attempt.lastAttemptAt.getTime() ||
        charge.status === "REJECTED" || charge.emailStatus !== "PENDING") {
      throw new Error("El estado del cobro cambió durante el envío.");
    }
    if (charge.method === "FLOW" && (!paymentUrl ||
        charge.flowOrders[0]?.status !== "PENDING" || charge.flowOrders[0].paymentUrl !== paymentUrl)) {
      throw new Error("El enlace de Flow ya no está disponible. Verifica el pago.");
    }

    const email = buildManualChargeEmail({
      chargeNumber: charge.number,
      recipientName: charge.recipientName,
      clientName: charge.sale.client.tradeName || charge.sale.client.businessName,
      concept: charge.concept,
      amount: Number(charge.amount),
      // PostgreSQL DATE arrives at midnight UTC. Keep the date in Chile.
      dueDate: charge.dueDate && new Date(charge.dueDate.toISOString().slice(0, 10) + "T12:00:00Z"),
      paymentUrl,
      message: charge.message,
    });
    const logId = randomUUID();
    const metadata = {
      saleId: charge.saleId,
      chargeId: charge.id,
      amount: Number(charge.amount),
      method: charge.method,
      recipient: charge.recipientEmail,
      recipientEmail: charge.recipientEmail,
      subject: email.subject,
      protectedText: protectMailText(logId, email.text),
    };
    await tx.activityLog.create({
      data: {
        id: logId,
        userId: attempt.userId,
        clientId: charge.sale.clientId,
        action: "MANUAL_SALE_CHARGE_SENDING",
        entityType: "ManualCharge",
        entityId: charge.id,
        description: email.subject,
        metadata,
      },
    });
    await tx.manualCharge.update({
      where: { id: charge.id },
      data: { sendAttempts: { increment: 1 } },
    });
    return { logId, metadata, email };
  });
}

async function deliverCharge(attempt: Attempt): Promise<ChargeActionState> {
  const { id, lastAttemptAt, clientId } = attempt;
  const chargeNumber = String(attempt.number).padStart(4, "0");
  let delivery;
  try {
    const paymentUrl = await ensureFlowOrderForCharge(id);
    delivery = await prepareDelivery(attempt, paymentUrl);
  } catch (error) {
    const message = errorMessage(error);
    await prisma.manualCharge.updateMany({
      where: { id, lastAttemptAt, status: { in: ["PENDING", "SENT", "ERROR"] }, payment: null },
      data: { status: "ERROR", emailStatus: "FAILED", lastError: message },
    }).catch(() => console.error("No se pudo guardar la preparación del cobro", { id }));
    refreshCharge(clientId);
    return { ok: false, chargeId: id, message: `Cobro n.º ${chargeNumber} registrado. ${message}` };
  }

  const { metadata, email, logId } = delivery;
  let messageId;
  let failure;
  try {
    const result = await sendEmail({
      ...email,
      mailAccount: "payments",
      to: metadata.recipient,
      fromEmail: paymentsEmail(),
      fromName: "Pagos Vialoop",
      replyTo: paymentsEmail(),
    });
    messageId = result.messageId;
  } catch (error) {
    failure = mailFailure(error);
  }

  // A late payment must never be overwritten by an SMTP result. Keep an
  // ambiguous acknowledgement separate from a definite delivery failure.
  const emailStatus = !failure ? "SENT" : failure.status === "failed" ? "FAILED" : "PENDING";
  const action = emailStatus === "PENDING" ? "UNCONFIRMED" : emailStatus;
  try {
    await prisma.$transaction([
      prisma.activityLog.update({
        where: { id: logId },
        data: {
          action: `MANUAL_SALE_CHARGE_${action}`,
          metadata: { ...metadata, messageId, failure: failure?.message },
        },
      }),
      prisma.manualCharge.updateMany({
        where: { id, lastAttemptAt },
        data: {
          emailStatus,
          lastError: failure?.message ?? null,
          ...(messageId ? { sentAt: new Date(), messageId } : {}),
        },
      }),
      prisma.manualCharge.updateMany({
        where: { id, lastAttemptAt, status: { in: ["PENDING", "SENT", "ERROR"] }, payment: null },
        data: { status: failure ? "ERROR" : "SENT" },
      }),
    ]);
  } catch {
    console.error("Resultado de correo de cobro pendiente de registro", { id, logId });
    refreshCharge(clientId);
    return {
      ok: !failure, chargeId: id,
      message: failure?.message ?? "El servidor aceptó el correo. Quedó pendiente actualizar el historial.",
    };
  }
  refreshCharge(clientId);
  return {
    ok: !failure, chargeId: id,
    message: failure
      ? `Cobro n.º ${chargeNumber} registrado. ${failure.message}`
      : `Cobro n.º ${chargeNumber} enviado a ${metadata.recipient}.`,
  };
}

export async function createAndSendManualCharge(
  _previousState: ChargeActionState = EMPTY_STATE,
  formData: FormData,
): Promise<ChargeActionState> {
  void _previousState;
  const user = await requireUser();
  try {
    const saleId = text(formData, "saleId");
    const amount = parseMoney(text(formData, "amount"));
    const concept = text(formData, "concept");
    const recipientName = text(formData, "recipientName");
    const recipientEmail = validEmail(text(formData, "recipientEmail"));
    const dueDate = parseOptionalDate(text(formData, "dueDate"));
    const message = optionalText(formData, "message");
    const method = text(formData, "method") === "FLOW" ? "FLOW" : "BANK_TRANSFER";
    const id = text(formData, "requestId") || randomUUID();
    if (!/^[0-9a-f-]{36}$/i.test(id) || !saleId || !concept || !recipientName || /[\r\n]/.test(concept)) {
      throw new Error("Completa la venta, el concepto y el destinatario.");
    }

    const lastAttemptAt = new Date();
    const charge = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} FOR UPDATE`;
      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        select: { clientId: true, ...balanceFields },
      });
      if (await tx.manualCharge.findFirst({ where: { id, saleId } })) return null;
      if (!sale || sale.status !== "ACTIVE") throw new Error("La venta seleccionada no está activa.");
      const { available, reserved } = chargeBalances(sale);
      if (amount > available) {
        throw new Error(`Disponible para cobrar $${available.toLocaleString("es-CL")}.` +
          (reserved ? " Revisa las solicitudes abiertas para esta venta." : ""));
      }
      await preventOverlappingFlow(tx, saleId);
      return tx.manualCharge.create({
        data: {
          id, saleId, recipientName, recipientEmail, concept, amount,
          dueDate, method, message, status: "PENDING", lastAttemptAt,
        },
        select: { number: true, sale: { select: { clientId: true } } },
      });
    });
    if (!charge) {
      revalidatePath("/cobros");
      return { ok: false, chargeId: id, message: "Este cobro ya se registró. Consulta su estado en el historial." };
    }
    return await deliverCharge({ id, number: charge.number, clientId: charge.sale.clientId, userId: user.id, lastAttemptAt });
  } catch (error) {
    revalidatePath("/cobros");
    return { ok: false, message: errorMessage(error) };
  }
}

async function checkChargeOrder(chargeId: string, version?: string) {
  const charge = await prisma.manualCharge.findUnique({
    where: { id: chargeId },
    select: {
      updatedAt: true, status: true, method: true, recipientEmail: true,
      lastAttemptAt: true, emailStatus: true, sale: { select: { clientId: true } },
      flowOrders: { ...unresolvedOrders, select: { id: true, token: true, status: true } },
    },
  });
  if (!charge || charge.status === "PAID" || charge.status === "CANCELLED") {
    throw new Error("El cobro ya no está abierto.");
  }
  if (version && charge.updatedAt.toISOString() !== version) {
    throw new Error("El cobro cambió. Revisa su estado actualizado.");
  }
  const order = charge.flowOrders[0];
  if (charge.flowOrders.length > 1 || order?.status === "PAID") {
    throw new Error("Revisa las órdenes de Flow de este cobro antes de continuar.");
  }
  if (order) {
    if (!order.token) throw new Error("Falta la referencia para verificar el pago en Flow.");
    const result = await synchronizeSaleFlowPayment(order.token);
    refreshCharge(charge.sale.clientId);
    return { charge, result };
  }
  return { charge, result: null };
}

export async function verifyManualFlowPayment(
  chargeId: string,
  _previousState: ChargeActionState,
): Promise<ChargeActionState> {
  void _previousState;
  await requireUser();
  try {
    const { result } = await checkChargeOrder(chargeId);
    if (!result) throw new Error("No hay una orden pendiente de verificación.");
    const messages = {
      paid: "Flow confirmó el pago y quedó registrado en la venta.",
      pending: "Flow aún mantiene este pago pendiente.",
      rejected: "Flow rechazó la operación. Puedes generar otro enlace.",
      cancelled: "Flow cerró la orden sin pago.",
    };
    return { ok: result.state === "paid" || result.state === "pending", message: messages[result.state] };
  } catch (error) {
    revalidatePath("/cobros");
    return { ok: false, message: errorMessage(error) };
  }
}

export async function resendManualCharge(
  chargeId: string,
  _previousState: ChargeActionState = EMPTY_STATE,
  formData: FormData,
): Promise<ChargeActionState> {
  void _previousState;
  const user = await requireUser();
  try {
    const { charge, result } = await checkChargeOrder(chargeId, text(formData, "version"));
    if (result?.state === "paid") {
      return { ok: true, message: "Flow confirmó el pago. El cobro quedó pagado." };
    }
    if (result?.state === "cancelled") {
      throw new Error("Flow cerró la orden sin pago. Revisa la venta para emitir una nueva solicitud.");
    }
    const recipientEmail = validEmail(formData.has("recipientEmail")
      ? text(formData, "recipientEmail")
      : charge.recipientEmail);
    const lastAttemptAt = new Date();
    const attempt = await prisma.$transaction(async (tx) => {
      const current = await readOpenCharge(tx, chargeId);
      await preventOverlappingFlow(tx, current.saleId);
      if (current.lastAttemptAt?.getTime() !== charge.lastAttemptAt?.getTime() ||
          current.emailStatus !== charge.emailStatus) {
        throw new Error("El envío se actualizó. Revisa el historial.");
      }
      if (current.lastAttemptAt && current.emailStatus === "PENDING") {
        if (Date.now() - current.lastAttemptAt.getTime() < 60_000) {
          throw new Error("Hay un envío en curso. Espera un minuto antes de volver a intentarlo.");
        }
        if (text(formData, "confirmRepeat") !== "yes") {
          throw new Error("El último envío quedó por verificar. Confirma que deseas repetirlo.");
        }
      }
      await tx.manualCharge.update({
        where: { id: chargeId },
        data: { recipientEmail, emailStatus: "PENDING", lastAttemptAt, status: "PENDING", lastError: null },
      });
      return { number: current.number, clientId: current.sale.clientId };
    });
    return await deliverCharge({ id: chargeId, ...attempt, userId: user.id, lastAttemptAt });
  } catch (error) {
    revalidatePath("/cobros");
    return { ok: false, message: errorMessage(error) };
  }
}

export async function markManualChargeAsPaid(
  chargeId: string,
  formData: FormData,
): Promise<ChargeActionState> {
  const user = await requireUser();
  try {
    const reference = optionalText(formData, "reference");
    if (reference?.startsWith("payment:")) {
      throw new Error("El número de operación utiliza una referencia reservada.");
    }
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
    const paidAt = parseOptionalDate(text(formData, "paidAt") || today);

    if (!paidAt) throw new Error("Ingresa la fecha de pago.");
    if (paidAt.toISOString().slice(0, 10) > today) throw new Error("La fecha del pago no puede ser futura.");

    const received = formData.has("amount") ? parseMoney(text(formData, "amount")) : null;
    // Query Flow outside the transaction. Recheck the exact order under the
    // sale lock in case a callback or another operator intervened.
    const { charge: before, result } = await checkChargeOrder(chargeId, text(formData, "version"));
    if (result?.state === "paid") {
      return { ok: true, message: "Flow ya confirmó este pago. La venta quedó actualizada por Flow." };
    }
    if (result && result.state !== "pending") {
      return { ok: false, chargeId, message: "Flow cerró la orden. Registra la transferencia en la venta." };
    }
    if (result && text(formData, "confirmTransfer") !== "yes") {
      throw new Error("Confirma que la transferencia llegó a la cuenta y que el cliente dejará de usar el enlace de Flow.");
    }

    const posted = await prisma.$transaction(async (transaction) => {
      const charge = await readOpenCharge(transaction, chargeId);
      if (charge.updatedAt.getTime() !== before.updatedAt.getTime() ||
          charge.flowOrders[0]?.id !== before.flowOrders[0]?.id || charge.status === "REJECTED") {
        throw new Error("El cobro cambió. Revisa su estado antes de continuar.");
      }
      checkDeliveryFinished(charge);
      const { remaining } = chargeBalances(charge.sale);
      const expectedBalance = text(formData, "expectedBalance");
      if (expectedBalance && Number(expectedBalance) !== remaining) {
        throw new Error("El saldo de la venta cambió. Vuelve a abrir el cobro para revisar el monto.");
      }
      const requested = Number(charge.amount);
      const amount = received ?? requested;
      if (amount > requested) throw new Error("El abono supera el monto de este cobro.");
      await preventOverlappingFlow(transaction, charge.saleId);
      if (await duplicateOperation(transaction, charge.saleId, "BANK_TRANSFER", reference)) {
        throw new Error("Esta venta ya tiene una transferencia con ese número de operación.");
      }
      const payment = await transaction.salePayment.create({
        data: {
          saleId: charge.saleId,
          manualChargeId: charge.id,
          amount,
          paidAt,
          method: "BANK_TRANSFER",
          reference,
          notes: `Pago registrado desde el cobro manual N.º ${charge.number}.`,
        },
      });

      // One receipt per request. Keep its original amount for correspondence
      // and release only that request's outstanding part for later installments.
      await transaction.manualCharge.update({
        where: { id: charge.id },
        data: {
          status: "PAID",
        },
      });

      await updateQuotationFromSale(transaction, charge.saleId);
      await transaction.activityLog.create({
        data: {
          userId: user.id,
          clientId: charge.sale.clientId,
          action: "MANUAL_SALE_CHARGE_PAID",
          entityType: "ManualCharge",
          entityId: charge.id,
          description:
            "Se confirmó manualmente el pago por transferencia de un cobro.",
          metadata: {
            saleId: charge.saleId,
            salePaymentId: payment.id,
            amount,
            requestedAmount: requested,
            pendingFlowOrder: result?.flowOrder ?? null,
            reference,
          },
        },
      });
      return { amount, balance: remaining - amount };
    });
    refreshCharge(before.sale.clientId);
    const receipt = `Transferencia registrada por $${posted.amount.toLocaleString("es-CL")}.`;
    const summary = posted.balance > 0
      ? `Saldo pendiente de la venta $${posted.balance.toLocaleString("es-CL")}.`
      : "Venta pagada.";
    return { ok: true, message: `${receipt} ${summary}` };
  } catch (error) {
    revalidatePath("/cobros");
    return { ok: false, message: errorMessage(error) };
  }
}

export async function cancelManualCharge(formData: FormData): Promise<ChargeActionState> {
  await requireUser();
  try {
    const chargeId = text(formData, "chargeId");

    if (!chargeId) throw new Error("Selecciona el cobro que deseas cancelar.");

    const version = text(formData, "version");
    const clientId = await prisma.$transaction(async (tx) => {
      await lockSaleCharge(tx, chargeId);
      const charge = await tx.manualCharge.findUnique({
        where: { id: chargeId },
        select: {
          updatedAt: true, lastAttemptAt: true, emailStatus: true,
          sale: { select: { clientId: true } },
          flowOrders: { ...unresolvedOrders, select: { id: true } },
        },
      });
      if (!charge || (version && charge.updatedAt.toISOString() !== version)) {
        throw new Error("El cobro cambió. Revisa su estado actualizado.");
      }
      if (charge.flowOrders.length) {
        throw new Error("Verifica la orden en Flow antes de liberar el saldo de la venta.");
      }
      checkDeliveryFinished(charge);
      const closed = await tx.manualCharge.updateMany({
        where: { id: chargeId, status: { notIn: ["PAID", "CANCELLED"] }, payment: null },
        data: { status: "CANCELLED" },
      });
      if (!closed.count) throw new Error("El cobro fue pagado o cancelado antes de esta operación.");
      return charge.sale.clientId;
    });
    refreshCharge(clientId);
    return { ok: true, message: "Cobro cancelado." };
  } catch (error) {
    revalidatePath("/cobros");
    return { ok: false, message: errorMessage(error) };
  }
}
