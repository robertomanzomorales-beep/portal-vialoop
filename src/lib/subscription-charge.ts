import "server-only";

import type { Payment, Prisma } from "@/generated/prisma/client";
import { grossFromNet } from "@/lib/monthly-financials";
import { planPeriodPayment, planPeriodSelect } from "@/lib/plan-period";
import { serviceDay } from "@/lib/renewal-calendar";
import { openSubscriptionCycle, subscriptionTermEnded, syncSubscriptionCycle } from "@/lib/subscription-renewals";

type Charge = Pick<Payment, "id" | "clientId" | "subscriptionId" | "dueDate" | "reference" | "amount" | "notes">;

// A charge issued before renewals were linked must be settled from Pagos.
// Creating another Payment would leave the first charge and its Flow link open.
export function pendingPlanCharge(cycle: Parameters<typeof planPeriodPayment>[0]) {
  if (!cycle.subscription) return null;
  const { payments, billingCycle } = cycle.subscription;
  const pending = payments.filter(payment =>
    (payment.status === "PENDING" || payment.status === "OVERDUE") && !payment.reference?.startsWith("renewal:"),
  );
  return planPeriodPayment({ ...cycle, subscription: { billingCycle, payments: pending } }, { includeUnsettled: true });
}

export function directPlanCharge(charge: Pick<Charge, "subscriptionId" | "reference" | "dueDate" | "notes">) {
  return Boolean(charge.subscriptionId && !charge.reference && charge.dueDate && !charge.notes?.includes("[PRUEBA]"));
}

export const unsettledOrderCount = {
  select: { flowOrders: { where: { status: { in: ["PENDING", "ERROR"] } } } },
} satisfies Prisma.PaymentCountOutputTypeDefaultArgs;

export function chargeForReview(
  cycle: Parameters<typeof planPeriodPayment>[0],
  linked?: { id: string; _count: { flowOrders: number } },
) {
  if (linked?._count.flowOrders) return { id: linked.id, label: "Revisar Flow" };
  const direct = pendingPlanCharge(cycle);
  return direct ? { id: direct.id, label: "Gestionar cuota" } : null;
}

// Both a transfer and a verified Flow transaction must close the exact same
// installment. Never infer the period from the date the money arrived.
export async function resolvePlanCycle(tx: Prisma.TransactionClient, charge: Charge, userId?: string) {
  const { subscriptionId, dueDate, clientId } = charge;
  if (!directPlanCharge(charge) || !subscriptionId || !dueDate) return null;
  await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${subscriptionId} FOR UPDATE`;
  const plan = await tx.subscription.findUnique({
    where: { id: subscriptionId, clientId, status: "ACTIVE", client: { status: "ACTIVE" } },
    select: {
      ...planPeriodSelect, renewsAt: true, agreedPrice: true, startsAt: true, endsAt: true,
      project: { select: { clientId: true, status: true } },
      renewals: {
        where: openSubscriptionCycle,
        select: { id: true, amount: true, clientId: true, dueDate: true },
        take: 2,
      },
    },
  });
  const due = serviceDay(dueDate);
  if (!plan?.renewsAt || due !== serviceDay(plan.renewsAt) || due < serviceDay(plan.startsAt) ||
      subscriptionTermEnded(plan.endsAt, due) || subscriptionTermEnded(plan.endsAt, serviceDay(new Date())) ||
      plan.renewals.length > 1 || (plan.project && (plan.project.clientId !== clientId ||
        plan.project.status === "FINISHED" || plan.project.status === "SUSPENDED"))) return null;

  const other = planPeriodPayment({ clientId, subscriptionId, dueDate, subscription: plan },
    { excludePaymentId: charge.id, includeUnsettled: true });
  if (other) return null;
  const cycle = plan.renewals[0];
  if (cycle) {
    if (cycle.clientId !== clientId || serviceDay(cycle.dueDate) !== due ||
        Number(cycle.amount) !== Number(charge.amount)) return null;
    const linked = await tx.payment.findFirst({
      where: {
        reference: `renewal:${cycle.id}`, status: { not: "CANCELLED" },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      select: { id: true },
    });
    return linked ? null : cycle.id;
  }
  if (Number(charge.amount) !== grossFromNet(Math.round(Number(plan.agreedPrice)))) return null;
  const created = await syncSubscriptionCycle(tx, subscriptionId, { userId, excludePaymentId: charge.id });
  return created?.id ?? null;
}
