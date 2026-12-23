import "server-only";

import { grossFromNet } from "@/lib/monthly-financials";
import { Prisma } from "@/generated/prisma/client";
import {
  parseQuotationMetadata,
  type QuotationMetadata,
} from "@/lib/quotation";

type PaymentMethodValue =
  | "BANK_TRANSFER"
  | "FLOW"
  | "CREDIT_CARD"
  | "DEBIT_CARD"
  | "CASH"
  | "OTHER";

type QuotationPaymentInput = {
  quotationId: string;
  paymentId: string;
  paidAt: Date;
  amount: number;
  method: PaymentMethodValue;
};

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export function quotationReference(quotationId: string) {
  return `[quotation:${quotationId}]`;
}

function appendNote(current: string | null, note: string) {
  return [current, note].filter(Boolean).join("\n");
}

function chileBusinessDate(value: Date) {
  const key = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Santiago",
  }).format(value);
  return new Date(`${key}T12:00:00Z`);
}

function saleDate(quotation: QuotationMetadata) {
  const source = quotation.acceptedAt || quotation.issuedAt;
  if (source.includes("T") && Number.isFinite(Date.parse(source))) {
    return chileBusinessDate(new Date(source));
  }
  const dateKey = source.slice(0, 10);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(dateKey)
    ? new Date(`${dateKey}T12:00:00.000Z`)
    : new Date();

  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function serviceName(quotation: QuotationMetadata) {
  return (
    quotation.referenceName.trim() ||
    quotation.projectName.trim() ||
    quotation.items
      .map((item) => item.description.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(" · ") ||
    `Servicios de ${quotation.number}`
  );
}

export async function findQuotationSale(
  db: Prisma.TransactionClient,
  quotationId: string,
  quotation: QuotationMetadata,
) {
  if (quotation.saleId) {
    const direct = await db.sale.findUnique({
      where: { id: quotation.saleId, clientId: quotation.clientId },
    });
    if (direct) return direct;
  }
  return db.sale.findFirst({
    where: { clientId: quotation.clientId, notes: { contains: quotationReference(quotationId) } },
    orderBy: { createdAt: "desc" },
  });
}

export async function ensureQuotationSale(
  transaction: Prisma.TransactionClient,
  quotationId: string,
  quotation: QuotationMetadata,
) {
  const reference = quotationReference(quotationId);
  const linkedSale = await findQuotationSale(transaction, quotationId, quotation);
  if (linkedSale?.status === "CANCELLED") {
    throw new Error("La venta de esta cotización está anulada.");
  }
  if (linkedSale) return linkedSale;

  /*
   * Las cotizaciones aceptadas antes de incorporar el vínculo explícito
   * pueden tener una venta creada manualmente. Sólo reutilizamos una
   * coincidencia inequívoca para no duplicar ingresos ni unir operaciones
   * distintas por error.
   */
  const legacyCandidates = await transaction.sale.findMany({
    where: {
      clientId: quotation.clientId,
      status: "ACTIVE",
      saleDate: saleDate(quotation),
      netAmount: quotation.netAmount,
      service: serviceName(quotation),
      OR: [{ notes: null }, { notes: { not: { contains: "[quotation:" } } }],
      payments: { none: { reference: { startsWith: "payment:" } } },
      manualCharges: { none: {} },
    },
    orderBy: { createdAt: "desc" },
    take: 2,
  });

  if (legacyCandidates.length === 1) {
    return transaction.sale.update({
      where: { id: legacyCandidates[0].id, updatedAt: legacyCandidates[0].updatedAt, status: "ACTIVE" },
      data: {
        notes: appendNote(
          legacyCandidates[0].notes,
          `Vinculada automáticamente con ${quotation.number}. Referencia de origen: ${reference}.`,
        ),
      },
    });
  }

  return transaction.sale.create({
    data: {
      clientId: quotation.clientId,
      service: serviceName(quotation),
      saleDate: saleDate(quotation),
      netAmount: quotation.netAmount,
      notes: [
        `Venta creada automáticamente desde ${quotation.number}.`,
        `Referencia de origen: ${reference}.`,
        "La aceptación comercial y sus pagos se administran desde este registro.",
      ].join("\n"),
    },
  });
}

// Called after the caller locks the Sale row. The quotation, its open
// Payment and the sale ledger must change in the same transaction.
export async function saleQuotation(tx: Prisma.TransactionClient, saleId: string) {
  const links = await tx.$queryRaw<{ id: string; metadata: Prisma.JsonValue; action: string }[]>`
    SELECT q.id, q.metadata, q.action
    FROM "Sale" s JOIN "ActivityLog" q ON q."entityType" = 'Quotation'
      AND q.metadata->>'clientId' = s."clientId"
      AND (q.metadata->>'saleId' = s.id OR
           (COALESCE(q.metadata->>'saleId', '') = '' AND strpos(s.notes, '[quotation:' || q.id || ']') > 0))
    WHERE s.id = ${saleId}
    FOR UPDATE OF q
  `;
  if (!links.length) return null;
  const [log] = links;
  const quotation = parseQuotationMetadata(log.metadata);
  if (links.length > 1 || !quotation || log.action === "QUOTATION_ACCEPTING") {
    throw new Error("Revisa el vínculo de la venta en Cotizaciones antes de continuar.");
  }
  const chargeWhere = {
    clientId: quotation.clientId,
    status: { in: ["PENDING", "OVERDUE"] },
    AND: [
      { OR: [{ reference: `quotation:${log.id}` }, ...(quotation.flowPaymentId ? [{ id: quotation.flowPaymentId }] : [])] },
      { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
    ],
  } satisfies Prisma.PaymentWhereInput;
  return { id: log.id, quotation, chargeWhere };
}

export async function preventOverlappingFlow(tx: Prisma.TransactionClient, saleId: string) {
  const link = await saleQuotation(tx, saleId);
  if (!link) return;
  const issued = await tx.payment.findFirst({
    where: { ...link.chargeWhere, flowOrders: { some: { status: { in: ["PENDING", "ERROR", "PAID"] } } } },
    select: { id: true },
  });
  if (issued) {
    throw new Error("La cotización ya tiene una orden Flow. Revisa ese enlace en Pagos y hosting antes de emitir otro cobro.");
  }
}

export async function updateQuotationFromSale(tx: Prisma.TransactionClient, saleId: string) {
  const link = await saleQuotation(tx, saleId);
  if (!link) return;
  const { quotation, chargeWhere } = link;
  const sale = await tx.sale.findUniqueOrThrow({
    where: { id: saleId },
    select: {
      number: true, netAmount: true,
      payments: { orderBy: { paidAt: "desc" }, select: { amount: true, paidAt: true, method: true, reference: true } },
    },
  });
  const total = grossFromNet(Number(sale.netAmount));
  if (quotation.totalAmount !== total) {
    throw new Error("El total de la cotización difiere de su venta. Revisa ambos importes antes de registrar el pago.");
  }
  const pending = await tx.payment.findMany({
    where: chargeWhere,
    orderBy: { createdAt: "desc" },
    select: { id: true, updatedAt: true, flowOrders: { where: { status: "PAID" }, select: { id: true } } },
  });
  if (pending.some(row => row.flowOrders.length)) {
    throw new Error("Flow ya confirmó este cobro. Revisa el pago en Pagos y hosting.");
  }
  const charge = pending.find(row => row.id === quotation.flowPaymentId) ?? pending[0];
  const outstanding = Math.max(0, total - sale.payments.reduce((sum, row) => sum + Number(row.amount), 0));
  const paid = outstanding === 0;
  const last = sale.payments[0];
  if (!last) return;
  const paidAt = new Date(last.paidAt.toISOString().slice(0, 10) + "T12:00:00Z");

  if (charge) {
    // Old forms allowed an individual installment to be marked paid in Pagos.
    // Count that linked receipt once; preserve its original banking reference.
    const previouslySettled = sale.payments.reduce((sum, row) =>
      sum + (row.reference?.startsWith("payment:") ? Number(row.amount) : 0), 0);
    const updated = await tx.payment.updateMany({
      where: { ...chargeWhere, id: charge.id, updatedAt: charge.updatedAt },
      data: paid ? {
        amount: total - previouslySettled, status: "PAID", paidAt,
        method: sale.payments.every(row => row.method === last.method) ? last.method : "OTHER",
      } : { amount: outstanding },
    });
    if (!updated.count) throw new Error("El cobro cambió mientras se registraba el abono. Revisa el saldo en Ventas.");
    await tx.payment.updateMany({
      where: { ...chargeWhere, id: { not: charge.id } },
      data: { status: "CANCELLED" },
    });
    await tx.flowOrder.updateMany({
      where: { paymentId: { in: pending.map(row => row.id) }, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
  }
  await tx.activityLog.update({
    where: { id: link.id },
    data: {
      action: paid ? "QUOTATION_PAID" : "QUOTATION_PARTIALLY_PAID",
      description: paid ? `${quotation.number} pagada en la venta N.º ${sale.number}.` :
        `${quotation.number} con abono en la venta N.º ${sale.number}.`,
      metadata: json({
        ...quotation, saleId, flowPaymentId: charge?.id ?? quotation.flowPaymentId, flowPaymentUrl: undefined,
        paymentStatus: paid ? "PAID" : "PENDING", commercialStatus: paid ? "PAID" : "ACCEPTED",
        paidAt: paid ? paidAt.toISOString() : undefined,
      } satisfies QuotationMetadata),
    },
  });
}

export async function synchronizeQuotationPaymentToSale(
  transaction: Prisma.TransactionClient,
  input: QuotationPaymentInput,
) {
  const quotationLog = await transaction.activityLog.findFirst({
    where: {
      id: input.quotationId,
      entityType: "Quotation",
    },
  });
  const quotation = quotationLog
    ? parseQuotationMetadata(quotationLog.metadata)
    : null;

  if (!quotationLog || !quotation) {
    return { synchronized: false as const };
  }

  const sale = await ensureQuotationSale(
    transaction,
    quotationLog.id,
    quotation,
  );
  await transaction.$queryRaw`SELECT id FROM "Sale" WHERE id = ${sale.id} FOR UPDATE`;
  const paymentReference = `payment:${input.paymentId}`;
  const existingSalePayment = await transaction.salePayment.findFirst({
    where: {
      saleId: sale.id,
      reference: paymentReference,
    },
  });

  const previous = await transaction.salePayment.aggregate({
    where: { saleId: sale.id },
    _sum: { amount: true },
  });
  const posted = Number(previous._sum.amount ?? 0);
  if (!existingSalePayment && posted >= quotation.totalAmount) {
    // A transfer registered through Ventas already closed the quotation.
    return { synchronized: true as const, saleId: sale.id, saleNumber: sale.number, fullyPaid: true, totalPaid: posted };
  }
  const totalPaid = posted - Number(existingSalePayment?.amount ?? 0) + input.amount;
  if (totalPaid > quotation.totalAmount) {
    throw new Error("El pago excede el saldo de la cotización. Revisa sus abonos en Ventas.");
  }
  if (existingSalePayment) {
    await transaction.salePayment.update({
      where: { id: existingSalePayment.id },
      data: {
        amount: input.amount,
        paidAt: chileBusinessDate(input.paidAt),
        method: input.method,
      },
    });
  } else {
    await transaction.salePayment.create({
      data: {
        saleId: sale.id,
        amount: input.amount,
        paidAt: chileBusinessDate(input.paidAt),
        method: input.method,
        reference: paymentReference,
        notes: `Pago sincronizado automáticamente desde el cobro de ${quotation.number}.`,
      },
    });
  }

  const fullyPaid = totalPaid >= quotation.totalAmount;
  const paidAt = input.paidAt.toISOString();

  await transaction.activityLog.update({
    where: { id: quotationLog.id },
    data: {
      action: fullyPaid ? "QUOTATION_PAID" : "QUOTATION_PARTIALLY_PAID",
      description: fullyPaid
        ? `${quotation.number} pagada y conciliada con la venta N.º ${sale.number}.`
        : `${quotation.number} recibió un abono y mantiene saldo pendiente en la venta N.º ${sale.number}.`,
      metadata: json({
        ...quotation,
        commercialStatus: fullyPaid ? "PAID" : "ACCEPTED",
        paymentStatus: fullyPaid ? "PAID" : "PENDING",
        paidAt: fullyPaid ? paidAt : quotation.paidAt,
        flowPaymentId: input.paymentId,
        saleId: sale.id,
      } satisfies QuotationMetadata),
    },
  });

  if (!existingSalePayment) {
    await transaction.activityLog.create({
      data: {
        clientId: quotation.clientId,
        action: fullyPaid
          ? "QUOTATION_SALE_PAID"
          : "QUOTATION_SALE_PARTIAL_PAYMENT",
        entityType: "Sale",
        entityId: sale.id,
        description: fullyPaid
          ? `La venta N.º ${sale.number} quedó pagada desde ${quotation.number}.`
          : `Se registró un abono en la venta N.º ${sale.number} desde ${quotation.number}.`,
        metadata: json({
          quotationId: quotationLog.id,
          quotationNumber: quotation.number,
          paymentId: input.paymentId,
          saleId: sale.id,
          amount: input.amount,
          totalPaid,
          quotationTotal: quotation.totalAmount,
          paidAt,
        }),
      },
    });
  }

  return {
    synchronized: true as const,
    saleId: sale.id,
    saleNumber: sale.number,
    fullyPaid,
    totalPaid,
  };
}
