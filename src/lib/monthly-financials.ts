import "server-only";

import type { RenewalType } from "@/generated/prisma/client";
import { parseExpenseMetadata } from "@/lib/expense";
import { prisma } from "@/lib/prisma";

export type MonthlyFinancialSummary = {
  period: string;
  manualSalesNet: number;
  hostingSalesNet: number;
  subscriptionSalesNet: number;
  otherRenewalsNet: number;
  netSales: number;
  outputVat: number;
  grossSales: number;
  cashCollected: number;
  accountsReceivable: number;
  operatingExpenseNet: number;
  operatingExpenseVat: number;
  operatingExpenseGross: number;
  estimatedVatPayable: number;
  operatingResult: number;
  operatingMargin: number;
  collectionRate: number;
  expenseRatio: number;
  saleCount: number;
  averageTicket: number;
  paidExpenseCount: number;
};

export function parseFinancialPeriod(value: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(value);

  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);

  if (year < 2020 || year > 2100 || month < 1 || month > 12) {
    return null;
  }

  return { year, month, period: `${year}-${String(month).padStart(2, "0")}` };
}

export function createFinancialDateOnly(
  year: number,
  month: number,
  day = 1,
) {
  return new Date(Date.UTC(year, month - 1, day));
}

export function getFinancialMonthRange(year: number, month: number) {
  return {
    start: createFinancialDateOnly(year, month),
    end: createFinancialDateOnly(year, month + 1),
  };
}

export function grossFromNet(netAmount: number) {
  return netAmount + Math.round(netAmount * 0.19);
}

export function netFromGross(grossAmount: number) {
  return Math.round(grossAmount / 1.19);
}

const chileCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Santiago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function recurringKind(
  payment: { description: string; notes: string | null; reference: string | null; subscriptionId: string | null },
  renewalTypes?: ReadonlyMap<string, RenewalType>,
): RenewalType | null {
  const reference = payment.reference?.trim() ?? "";
  if (/^quotation:/i.test(reference)) return null;

  const renewalId = /^renewal:(.+)$/i.exec(reference)?.[1];
  const type = renewalId && renewalTypes?.get(renewalId);
  if (type) return type;
  if (payment.subscriptionId) return "SUBSCRIPTION";

  // Older hosting charges were recorded without a renewal or subscription.
  const text = [payment.description, payment.notes].join(" ");
  return /\b(hosting|alojamiento web|servidor web)\b/i.test(text) ? "HOSTING" : null;
}

export async function getRecurringSales(start: Date, end: Date, linkedPaymentIds: string[] = []) {
  const startKey = start.toISOString().slice(0, 10);
  const endKey = end.toISOString().slice(0, 10);
  // Payment uses timestamps. Unlike Sale and SalePayment dates, a late Chilean
  // payment can land on the next UTC day. Filter the padded boundary in local time.
  const payments = await prisma.payment.findMany({
    where: {
      status: "PAID",
      OR: [
        { paidAt: { gte: start, lt: new Date(end.getTime() + 86_400_000) } },
        { id: { in: linkedPaymentIds } },
      ],
    },
    orderBy: { paidAt: "desc" },
    select: {
      id: true,
      clientId: true,
      description: true,
      notes: true,
      amount: true,
      paidAt: true,
      method: true,
      reference: true,
      subscriptionId: true,
      client: { select: { businessName: true, tradeName: true } },
    },
  });
  const linkedKinds = new Map<string, RenewalType>();
  if (!payments.length) return { recurringSales: [], linkedKinds };

  // A linked sale may be from a different accounting period.
  const [links, renewals] = await Promise.all([
    prisma.salePayment.findMany({
      where: {
        sale: { status: "ACTIVE" },
        reference: { in: payments.map(({ id }) => `payment:${id}`) },
      },
      select: { reference: true },
    }),
    prisma.renewal.findMany({
      where: {
        id: {
          in: payments.flatMap(({ reference }) => {
            const id = /^renewal:(.+)$/i.exec(reference?.trim() ?? "")?.[1];
            return id ? [id] : [];
          }),
        },
      },
      select: { id: true, type: true },
    }),
  ]);
  const linked = new Set(links.map(({ reference }) => reference));
  const renewalTypes = new Map(renewals.map(({ id, type }) => [id, type]));
  const recurringSales = payments.flatMap((payment) => {
    if (!payment.paidAt || payment.notes?.includes("[PRUEBA]")) return [];
    const kind = recurringKind(payment, renewalTypes);
    if (!kind) return [];
    if (linked.has(`payment:${payment.id}`)) {
      linkedKinds.set(payment.id, kind);
      return [];
    }
    const date = chileCalendar.format(payment.paidAt);
    if (date < startKey || date >= endKey) return [];

    const gross = Number(payment.amount);
    const net = netFromGross(gross);
    return [{
      id: payment.id,
      clientId: payment.clientId,
      clientName: payment.client.tradeName || payment.client.businessName,
      description: payment.description,
      method: payment.method,
      date,
      kind,
      gross,
      net,
    }];
  });
  return { recurringSales, linkedKinds };
}

export async function getSalesTrend(start: Date, end: Date) {
  const [sales, { recurringSales }] = await Promise.all([
    prisma.sale.findMany({
      where: { status: "ACTIVE", saleDate: { gte: start, lt: end } },
      select: { saleDate: true, netAmount: true },
    }),
    getRecurringSales(start, end),
  ]);
  const totals = new Map<string, number>();
  for (const sale of sales) {
    const key = sale.saleDate.toISOString().slice(0, 7);
    totals.set(key, (totals.get(key) ?? 0) + Number(sale.netAmount));
  }
  for (const sale of recurringSales) {
    const key = sale.date.slice(0, 7);
    totals.set(key, (totals.get(key) ?? 0) + sale.net);
  }
  return totals;
}

export type CashMovement = {
  date: string;
  clientName: string;
  service: string;
  method: string | null;
  amount: number;
  excess: number;
  saleDate: string;
  saleNumber?: number;
  saleTotal?: number;
  origin: "sale" | RenewalType;
  originId: string;
  id: string;
};

async function loadCashSales(range: { start: Date; end: Date }, includeCash: boolean) {
  const where = {
    paidAt: { gte: range.start, lt: range.end },
    sale: { status: "ACTIVE" as const },
  };
  const entries: CashMovement[] = [];
  if (!includeCash) {
    const result = await prisma.salePayment.aggregate({ where, _sum: { amount: true } });
    return { entries, total: Number(result._sum.amount ?? 0) };
  }

  const payments = await prisma.salePayment.findMany({
    where,
    orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true, amount: true, method: true, paidAt: true,
      sale: {
        select: {
          id: true, number: true, service: true, saleDate: true, netAmount: true,
          client: { select: { tradeName: true, businessName: true } },
          payments: {
            where: { paidAt: { lt: range.start } },
            select: { amount: true },
          },
        },
      },
    },
  });
  // Apply deposits chronologically before displaying the most recent ones first.
  const paidBySale = new Map<string, number>();
  let total = 0;
  for (const { id, amount, method, paidAt, sale } of payments) {
    const paid = paidBySale.get(sale.id) ?? sale.payments.reduce((sum, row) => sum + Number(row.amount), 0);
    const saleTotal = grossFromNet(Number(sale.netAmount));
    const remaining = Math.max(0, saleTotal - paid);
    paidBySale.set(sale.id, paid + Number(amount));
    total += Number(amount);
    entries.push({
      id, origin: "sale", originId: sale.id, saleNumber: sale.number, saleTotal,
      date: paidAt.toISOString().slice(0, 10),
      saleDate: sale.saleDate.toISOString().slice(0, 10),
      service: sale.service, clientName: sale.client.tradeName || sale.client.businessName,
      method, amount: Number(amount), excess: Math.max(0, Number(amount) - remaining),
    });
  }
  return { entries, total };
}

// Link one service payment to the sale even if a second transfer created an excess.
export function linkedServicePayment(sale: {
  netAmount: unknown;
  payments: { reference: string | null; amount: unknown }[];
}) {
  const linked = sale.payments.filter(payment => payment.reference?.startsWith("payment:"));
  if (linked.length !== 1 || Number(linked[0].amount) !== grossFromNet(Number(sale.netAmount))) return;
  return linked[0].reference?.slice("payment:".length);
}

export async function getMonthlyFinancials(year: number, month: number, includeCash = false) {
  const period = `${year}-${String(month).padStart(2, "0")}`;
  const range = getFinancialMonthRange(year, month);
  const startKey = range.start.toISOString().slice(0, 10);
  const endKey = range.end.toISOString().slice(0, 10);

  const [
    manualSales,
    cashSales,
    expenseLogs,
  ] = await Promise.all([
    prisma.sale.findMany({
      where: {
        status: "ACTIVE",
        saleDate: { gte: range.start, lt: range.end },
      },
      select: {
        id: true,
        netAmount: true,
        payments: { select: { amount: true, reference: true, paidAt: true } },
      },
    }),
    loadCashSales(range, includeCash),
    prisma.activityLog.findMany({
      where: { entityType: "Expense" },
      select: { metadata: true },
    }),
  ]);

  // Classify a fully linked sale once. Extra deposits contribute to cash
  // on their original dates, but never increase service revenue.
  const fullPaymentIds = new Map<string, string>();
  for (const sale of manualSales) {
    const id = linkedServicePayment(sale);
    if (id) fullPaymentIds.set(sale.id, id);
  }
  const { recurringSales, linkedKinds } = await getRecurringSales(
    range.start,
    range.end,
    [...fullPaymentIds.values()],
  );
  const linkedSales = new Map<string, RenewalType>();
  let manualSalesNet = 0;
  let hostingSalesNet = 0;
  let subscriptionSalesNet = 0;
  let otherRenewalsNet = 0;
  for (const sale of manualSales) {
    const kind = linkedKinds.get(fullPaymentIds.get(sale.id) ?? "");
    if (kind) linkedSales.set(sale.id, kind);
    if (kind === "HOSTING") hostingSalesNet += Number(sale.netAmount);
    else if (kind === "SUBSCRIPTION") subscriptionSalesNet += Number(sale.netAmount);
    else if (kind) otherRenewalsNet += Number(sale.netAmount);
    else manualSalesNet += Number(sale.netAmount);
  }
  let recurringGross = 0;
  for (const sale of recurringSales) {
    if (sale.kind === "HOSTING") hostingSalesNet += sale.net;
    else if (sale.kind === "SUBSCRIPTION") subscriptionSalesNet += sale.net;
    else otherRenewalsNet += sale.net;
    recurringGross += sale.gross;
  }
  const netSales = manualSalesNet + hostingSalesNet + subscriptionSalesNet + otherRenewalsNet;
  // Round per transaction and preserve the exact gross amount that was paid.
  const grossSales = manualSales.reduce(
    (sum, sale) => sum + grossFromNet(Number(sale.netAmount)),
    recurringGross,
  );
  const outputVat = grossSales - netSales;
  // Later transfers settle the live sale but do not rewrite an earlier month.
  const accountsReceivable = manualSales.reduce((total, sale) => {
    const paid = sale.payments.reduce(
      (sum, payment) => payment.paidAt < range.end ? sum + Number(payment.amount) : sum,
      0,
    );
    return total + Math.max(grossFromNet(Number(sale.netAmount)) - paid, 0);
  }, 0);
  const cashCollected = cashSales.total + recurringGross;

  const cashMovements = cashSales.entries;
  if (includeCash) {
    for (const payment of recurringSales) {
      cashMovements.push({
        id: payment.id, origin: payment.kind, originId: payment.id,
        date: payment.date, saleDate: payment.date,
        service: payment.description, clientName: payment.clientName,
        method: payment.method, amount: payment.gross, excess: 0,
      });
    }
    cashMovements.sort((a, b) => b.date.localeCompare(a.date));
  }

  let operatingExpenseNet = 0;
  let operatingExpenseVat = 0;
  let operatingExpenseGross = 0;
  let paidExpenseCount = 0;

  for (const log of expenseLogs) {
    const expense = parseExpenseMetadata(log.metadata);
    if (!expense || expense.category !== "VIALOOP") continue;

    for (const payment of expense.payments) {
      if (payment.paidAt < startKey || payment.paidAt >= endKey) continue;

      const gross = Math.max(0, Math.round(payment.amount));
      const net =
        expense.taxTreatment === "TAXABLE" ? netFromGross(gross) : gross;
      const vat = expense.taxTreatment === "TAXABLE" ? gross - net : 0;

      operatingExpenseGross += gross;
      operatingExpenseNet += net;
      operatingExpenseVat += vat;
      paidExpenseCount += 1;
    }
  }

  const operatingResult = netSales - operatingExpenseNet;
  const saleCount = manualSales.length + recurringSales.length;
  const summary: MonthlyFinancialSummary = {
    period,
    manualSalesNet,
    hostingSalesNet,
    subscriptionSalesNet,
    otherRenewalsNet,
    netSales,
    outputVat,
    grossSales,
    cashCollected,
    accountsReceivable,
    operatingExpenseNet,
    operatingExpenseVat,
    operatingExpenseGross,
    estimatedVatPayable: outputVat - operatingExpenseVat,
    operatingResult,
    operatingMargin: netSales > 0 ? (operatingResult / netSales) * 100 : 0,
    collectionRate: grossSales > 0 ? ((grossSales - accountsReceivable) / grossSales) * 100 : 0,
    expenseRatio: netSales > 0 ? (operatingExpenseNet / netSales) * 100 : 0,
    saleCount,
    averageTicket: saleCount > 0 ? netSales / saleCount : 0,
    paidExpenseCount,
  };

  return {
    summary,
    manualSales,
    linkedSales,
    recurringSales,
    cashMovements,
  };
}

// A later classification as hosting or plan is not a new financial movement.
export const closingMetrics = [
  ["saleCount", "Ventas"],
  ["netSales", "Venta neta"],
  ["outputVat", "IVA de ventas"],
  ["grossSales", "Ventas con IVA"],
  ["cashCollected", "Caja cobrada"],
  ["accountsReceivable", "Saldo al fin de mes"],
  ["paidExpenseCount", "Gastos pagados"],
  ["operatingExpenseNet", "Gastos netos"],
  ["operatingExpenseVat", "IVA de gastos"],
  ["estimatedVatPayable", "IVA estimado"],
  ["operatingResult", "Resultado operativo"],
] as const;

export function financialSummaryFingerprint(summary: MonthlyFinancialSummary) {
  return JSON.stringify(closingMetrics.map(([key]) => summary[key]));
}

export function latestClosingQuery(period: string) {
  return {
    where: {
      entityType: "FinancialMonth",
      entityId: period,
      action: { in: ["FINANCIAL_MONTH_CLOSED", "FINANCIAL_MONTH_REOPENED"] },
    },
    orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
  };
}

export function parseClosedFinancialSummary(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const metadata = value as Record<string, unknown>;
  const summary = metadata.summary;

  if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
    return null;
  }

  const candidate: Record<string, unknown> = { subscriptionSalesNet: 0, otherRenewalsNet: 0, ...summary };
  const period = typeof candidate.period === "string" ? candidate.period : "";
  const numericKeys: Array<keyof Omit<MonthlyFinancialSummary, "period">> = [
    "manualSalesNet",
    "hostingSalesNet",
    "subscriptionSalesNet",
    "otherRenewalsNet",
    "netSales",
    "outputVat",
    "grossSales",
    "cashCollected",
    "accountsReceivable",
    "operatingExpenseNet",
    "operatingExpenseVat",
    "operatingExpenseGross",
    "estimatedVatPayable",
    "operatingResult",
    "operatingMargin",
    "collectionRate",
    "expenseRatio",
    "saleCount",
    "averageTicket",
    "paidExpenseCount",
  ];

  if (!period || numericKeys.some((key) => !Number.isFinite(Number(candidate[key])))) {
    return null;
  }

  return numericKeys.reduce(
    (result, key) => ({ ...result, [key]: Number(candidate[key]) }),
    { period } as MonthlyFinancialSummary,
  );
}
