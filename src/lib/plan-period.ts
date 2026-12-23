import "server-only";

import type { Prisma, Renewal } from "@/generated/prisma/client";
import { serviceDay } from "@/lib/renewal-calendar";

export const planPeriodSelect = {
  billingCycle: true,
  payments: {
    where: {
      status: { not: "CANCELLED" },
      OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
    },
    select: {
      id: true, clientId: true, status: true, reference: true, amount: true, dueDate: true, paidAt: true,
      flowOrders: { where: { status: "PAID" }, take: 1, select: { id: true, paidAt: true } },
    },
    orderBy: [{ paidAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
  },
} satisfies Prisma.SubscriptionSelect;

type Plan = Prisma.SubscriptionGetPayload<{ select: typeof planPeriodSelect }>;
type Period = Pick<Renewal, "clientId" | "subscriptionId"> & { id?: string; dueDate: Date | null };

export function planPeriodKey(due: Date, cycle: Plan["billingCycle"]) {
  return serviceDay(due).slice(0, cycle === "MONTHLY" ? 7 : 10);
}

// Legacy installments may be linked directly to the plan or through a sale.
// A late deposit still belongs to the period that was billed.
export function planPeriodPayment(
  renewal: Period & { subscription: Plan | null },
  { includeUnsettled = false, excludePaymentId }: { includeUnsettled?: boolean; excludePaymentId?: string } = {},
) {
  const { subscription, dueDate } = renewal;
  if (!subscription || !dueDate) return null;
  const period = planPeriodKey(dueDate, subscription.billingCycle);
  return subscription.payments.find(payment => {
    if (payment.clientId !== renewal.clientId || payment.id === excludePaymentId) return false;
    if (renewal.id && payment.reference === `renewal:${renewal.id}`) return false;
    const flow = payment.flowOrders[0];
    if (!includeUnsettled && payment.status !== "PAID" && (!flow || payment.status === "REFUNDED")) return false;
    const date = payment.dueDate ?? payment.paidAt ?? flow?.paidAt;
    return date && planPeriodKey(date, subscription.billingCycle) === period;
  }) ?? null;
}

// Read after locking the subscription so simultaneous confirmations see each other.
export async function findPlanPeriodPayment(tx: Prisma.TransactionClient, renewal: Period, excludePaymentId?: string) {
  if (!renewal.subscriptionId || !renewal.dueDate) return null;
  const subscription = await tx.subscription.findUnique({
    where: { id: renewal.subscriptionId, clientId: renewal.clientId },
    select: planPeriodSelect,
  });
  return planPeriodPayment({ ...renewal, subscription }, { excludePaymentId });
}
