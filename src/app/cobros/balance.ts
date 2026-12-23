import { grossFromNet } from "@/lib/monthly-financials";
import type { Prisma } from "@/generated/prisma/client";

// A newer rejection must not hide a previous link that can still be paid.
export const unresolvedOrders = {
  where: { status: { in: ["PENDING", "ERROR", "PAID"] } },
  orderBy: { createdAt: "desc" },
} satisfies Prisma.SaleFlowOrderFindManyArgs;

type BalanceInput = {
  status: string;
  netAmount: unknown;
  payments: { amount: unknown }[];
  manualCharges: { id: string; status: string; amount: unknown; payment?: unknown }[];
};

export const balanceFields = {
  status: true,
  netAmount: true,
  payments: { select: { amount: true } },
  manualCharges: {
    where: { payment: null },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
    select: { id: true, status: true, amount: true },
  },
};

export function chargeBalances(sale: BalanceInput) {
  const paid = sale.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const total = grossFromNet(Number(sale.netAmount));
  const remaining = sale.status === "ACTIVE" ? Math.max(0, total - paid) : 0;
  const openIds = new Set<string>();
  let reserved = 0;

  // An unpaid request reserves its amount, even if the email needs a retry.
  // Older requests take priority when previous entries exceed the balance.
  for (const charge of sale.manualCharges) {
    const amount = Number(charge.amount);
    if (!charge.payment && ["PENDING", "SENT", "ERROR"].includes(charge.status) &&
      amount > 0 && reserved + amount <= remaining) {
      openIds.add(charge.id);
      reserved += amount;
    }
  }
  return { remaining, available: remaining - reserved, reserved, openIds };
}
