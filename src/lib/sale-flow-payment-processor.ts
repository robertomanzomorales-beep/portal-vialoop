import { updateQuotationFromSale } from "@/lib/quotation-sales";
import type { Prisma } from "@/generated/prisma/client";
import {
  getFlowPaymentStatus,
  parseFlowPaidAt,
  type FlowPaymentStatusResponse,
} from "@/lib/flow";
import { grossFromNet } from "@/lib/monthly-financials";
import { prisma } from "@/lib/prisma";

export type SaleFlowSynchronizationResult = {
  manualChargeId: string;
  salePaymentId: string | null;
  flowOrder: number;
  commerceOrder: string;
  state: "paid" | "pending" | "rejected" | "cancelled";
  alreadyProcessed: boolean;
};

const chileCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Santiago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// Every writer that posts a charge must read its balance after locking the
// sale. Different payment links can belong to the same sale or charge.
export async function lockSaleCharge(tx: Prisma.TransactionClient, chargeId: string) {
  await tx.$queryRaw`SELECT s.id FROM "Sale" s
    JOIN "ManualCharge" c ON c."saleId" = s.id
    WHERE c.id = ${chargeId} FOR UPDATE OF s, c`;
}

async function applyStatus(
  tx: Prisma.TransactionClient,
  chargeId: string,
  token: string,
  flow: FlowPaymentStatusResponse,
): Promise<SaleFlowSynchronizationResult> {
  await lockSaleCharge(tx, chargeId);
  const order = await tx.saleFlowOrder.findUnique({
    where: { token },
    include: {
      manualCharge: {
        include: {
          payment: true,
          sale: {
            select: {
              clientId: true,
              status: true,
              netAmount: true,
              payments: { select: { amount: true } },
            },
          },
          flowOrders: {
            orderBy: { createdAt: "desc" },
            select: { id: true },
            take: 1,
          },
        },
      },
    },
  });
  if (
    !order ||
    order.manualChargeId !== chargeId ||
    order.commerceOrder !== flow.commerceOrder ||
    order.flowOrder !== flow.flowOrder ||
    order.manualCharge.method !== "FLOW"
  ) {
    throw new Error("La confirmación de Flow no corresponde a este cobro.");
  }

  const charge = order.manualCharge;
  const { flowOrder, commerceOrder, amount, currency, status } = flow;
  if (
    currency !== "CLP" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    Number(order.amount) !== amount ||
    Number(charge.amount) !== amount ||
    (status === 2 && flow.paymentData?.amount != null && Number(flow.paymentData.amount) !== amount) ||
    (status === 2 && flow.paymentData?.currency != null && flow.paymentData.currency !== currency)
  ) {
    throw new Error("El monto o moneda informado por Flow no coincide con el cobro.");
  }

  const result = {
    manualChargeId: charge.id,
    salePaymentId: charge.payment?.id ?? null,
    flowOrder,
    commerceOrder,
  };
  if (order.status === "PAID" && charge.payment) {
    return { ...result, state: "paid", alreadyProcessed: true };
  }

  const rawResponse = { flowOrder, commerceOrder, amount, currency, status };
  if (status !== 2) {
    // Return and confirmation can finish out of order. A stale status must
    // never reopen a paid, cancelled or superseded link.
    if (order.status === "PAID") {
      return { ...result, state: "paid", alreadyProcessed: true };
    }
    if (charge.status === "CANCELLED" || order.status === "CANCELLED") {
      return { ...result, state: "cancelled", alreadyProcessed: true };
    }
    if (order.status === "REJECTED" && status === 1) {
      return { ...result, state: "rejected", alreadyProcessed: true };
    }

    const localState = { 1: "PENDING", 3: "REJECTED", 4: "CANCELLED" } as const;
    const publicState = { 1: "pending", 3: "rejected", 4: "cancelled" } as const;
    await tx.saleFlowOrder.update({
      where: { id: order.id },
      data: { status: localState[status], rawResponse },
    });
    // A confirmed transfer closes the request, not the external order.
    // Report Flow's actual status and preserve the transfer if its link expires.
    if (!charge.payment && charge.status !== "PAID" && charge.flowOrders[0]?.id === order.id && status !== 1) {
      await tx.manualCharge.update({
        where: { id: charge.id },
        data: { status: localState[status] },
      });
    }
    return { ...result, state: publicState[status], alreadyProcessed: false };
  }

  const paidAt = parseFlowPaidAt(flow);
  const posted = charge.sale.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const balance = grossFromNet(Number(charge.sale.netAmount)) - posted;
  if (!charge.payment && (charge.sale.status !== "ACTIVE" || amount > balance)) {
    throw new Error("La venta requiere revisar su saldo antes de aplicar este pago.");
  }
  const payment = charge.payment ?? await tx.salePayment.create({
    data: {
      saleId: charge.saleId,
      manualChargeId: charge.id,
      amount,
      paidAt: new Date(chileCalendar.format(paidAt)),
      method: "FLOW",
      reference: String(flowOrder),
      notes: `Pago confirmado automáticamente por Flow para el cobro manual N.º ${charge.number}.`,
    },
  });
  await tx.saleFlowOrder.update({
    where: { id: order.id },
    data: { status: "PAID", paidAt, rawResponse },
  });
  await tx.manualCharge.update({
    where: { id: charge.id },
    data: { status: "PAID", lastError: null },
  });
  if (!charge.payment) await updateQuotationFromSale(tx, charge.saleId);
  await tx.activityLog.create({
    data: {
      clientId: charge.sale.clientId,
      action: charge.payment ? "MANUAL_SALE_CHARGE_FLOW_REVIEW" : "MANUAL_SALE_CHARGE_PAID_BY_FLOW",
      entityType: "ManualCharge",
      entityId: charge.id,
      description: charge.payment
        ? "Flow confirmó un cobro que ya tenía un pago registrado. Revisa la conciliación."
        : "Flow confirmó el pago de un cobro asociado a una venta.",
      metadata: { saleId: charge.saleId, salePaymentId: payment.id, ...rawResponse },
    },
  });

  return {
    ...result,
    salePaymentId: payment.id,
    state: "paid",
    alreadyProcessed: Boolean(charge.payment),
  };
}

export async function synchronizeSaleFlowPayment(
  token: string,
): Promise<SaleFlowSynchronizationResult> {
  const normalized = token.trim();
  if (!normalized || normalized.length > 1024 || /\s/.test(normalized)) {
    throw new Error("Token de pago inválido.");
  }

  // Only query Flow for tokens originally issued for a local order. Keep the
  // external request out of the database transaction and its locks.
  const order = await prisma.saleFlowOrder.findUnique({
    where: { token: normalized },
    select: { manualChargeId: true },
  });
  if (!order) throw new Error("No se encontró una orden para este enlace de pago.");

  const flow = await getFlowPaymentStatus(normalized).catch(() => {
    throw new Error("Flow no pudo verificar la orden. Vuelve a consultarla.");
  });
  return prisma.$transaction((tx) => applyStatus(tx, order.manualChargeId, normalized, flow));
}
