import "server-only";

import type { Prisma, Subscription } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { salePaymentForRenewalWhere } from "@/lib/renewal-lifecycle";
import { serviceDay } from "@/lib/renewal-calendar";
import { planPeriodKey, planPeriodPayment, planPeriodSelect } from "@/lib/plan-period";

export { serviceDay };

export function subscriptionTermEnded(endsAt: Date | null | undefined, today: string) {
  return Boolean(endsAt && serviceDay(endsAt) < today);
}

export function subscriptionViewStatus(
  subscription: Pick<Subscription, "status" | "startsAt" | "endsAt">,
  clientActive: boolean,
  today: string,
) {
  if (subscription.status === "CANCELLED") return "CANCELLED";
  if (subscriptionTermEnded(subscription.endsAt, today)) return "ENDED";
  if (subscription.status !== "ACTIVE") return subscription.status;
  if (!clientActive) return "PAUSED";
  if (serviceDay(subscription.startsAt) > today) return "SCHEDULED";
  return "ACTIVE";
}

// Charges linked to renewals are checked with getPendingRenewalIds. A stale
// charge must not reappear as a separate installment after its cycle closes.
export const pendingPlanPayment = {
  where: {
    status: { in: ["PENDING", "OVERDUE"] },
    flowOrders: { none: { status: "PAID" } },
    AND: [
      { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
      { OR: [{ reference: null }, { NOT: { reference: { startsWith: "renewal:" } } }] },
    ],
  },
  orderBy: { dueDate: "asc" },
  take: 1,
  select: { id: true, dueDate: true, amount: true },
} satisfies Prisma.PaymentFindManyArgs;

export const openSubscriptionCycle = {
  type: "SUBSCRIPTION",
  status: { in: ["UPCOMING", "NOTIFIED", "EXPIRED"] },
} satisfies Prisma.RenewalWhereInput;

export class CycleConflict extends Error {}

type CycleOptions = {
  previous?: Subscription;
  manual?: { dueDate: Date; netAmount: number };
  recover?: boolean;
  excludePaymentId?: string;
  userId?: string;
};

// A manual sale is a reason to pause collection, never proof of payment for a specific cycle.
export async function possibleManualPayment(
  database: Prisma.TransactionClient,
  renewal: { clientId: string; dueDate: Date; amount: unknown },
) {
  const day = Date.parse(serviceDay(renewal.dueDate));
  const margin = 14 * 86_400_000;

  return database.salePayment.findFirst({
    where: {
      ...salePaymentForRenewalWhere(renewal.clientId, Number(renewal.amount)),
      paidAt: { gte: new Date(day - margin), lte: new Date(day + margin) },
    },
    select: { sale: { select: { number: true } } },
  });
}

// Serialize scheduling and payment on the same subscription. A paid or notified
// cycle is historical evidence, so editing a plan must never rewrite it.
export async function syncSubscriptionCycle(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  { previous, manual, recover, userId, excludePaymentId }: CycleOptions = {},
) {
  await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${subscriptionId} FOR UPDATE`;
  const subscription = await tx.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    include: {
      client: { select: { businessName: true, status: true } },
      project: { select: { domain: true, name: true, status: true, clientId: true } },
      plan: { select: { name: true } },
    },
  });

  const dueDate = manual?.dueDate ?? subscription.renewsAt;
  const today = serviceDay(new Date());
  const { project } = subscription;
  const active = subscription.status === "ACTIVE" && subscription.client.status === "ACTIVE" &&
    (!project || (project.clientId === subscription.clientId && project.status !== "FINISHED" && project.status !== "SUSPENDED"));
  if (manual && !active) throw new CycleConflict("inactiva");
  if (subscriptionTermEnded(subscription.endsAt, today)) {
    if (manual) throw new CycleConflict("fuera-de-vigencia");
    return null;
  }
  if (!dueDate || (!active && !previous)) return null;
  const due = serviceDay(dueDate);
  if (due < serviceDay(subscription.startsAt) ||
      (subscription.endsAt && due > serviceDay(subscription.endsAt))) {
    if (recover) return null;
    throw new CycleConflict("fuera-de-vigencia");
  }
  if (recover && due < today) return null;

  const current = await tx.renewal.findMany({
    where: { subscriptionId, type: "SUBSCRIPTION" },
    orderBy: { dueDate: "desc" },
    select: { id: true, status: true, dueDate: true, notifiedAt: true, _count: { select: { notifications: true } } },
  });

  // Legacy subscriptions with closed records require explicit scheduling.
  if (recover && current.length) return null;
  const open = current.filter((row) =>
    openSubscriptionCycle.status.in.some((state) => state === row.status),
  );
  if (!open.length && !active) return null;
  const changed = previous && (
    previous.planId !== subscription.planId ||
    previous.clientId !== subscription.clientId ||
    previous.projectId !== subscription.projectId ||
    !previous.renewsAt || serviceDay(previous.renewsAt) !== due ||
    Number(previous.agreedPrice) !== Number(subscription.agreedPrice)
  );
  if (open.length && manual) throw new CycleConflict("renovacion-duplicada");
  if (open.length && !changed) return null;
  if (open.length > 1) throw new CycleConflict("ciclo-emitido");

  // A date change within a paid month cannot open a second installment.
  const period = planPeriodKey(dueDate, subscription.billingCycle);
  const closed = current.some((row) =>
    (row.status === "PAID" || row.status === "RENEWED") &&
    planPeriodKey(row.dueDate, subscription.billingCycle) >= period,
  );
  const payments = await tx.payment.findMany({
    ...planPeriodSelect.payments,
    where: { ...planPeriodSelect.payments.where, subscriptionId },
  });
  const direct = planPeriodPayment({
    id: open[0]?.id, subscriptionId, clientId: subscription.clientId, dueDate,
    subscription: { billingCycle: subscription.billingCycle, payments },
  }, { includeUnsettled: true, excludePaymentId });
  if (closed || direct) {
    if (manual || changed) throw new CycleConflict("renovacion-duplicada");
    return null;
  }

  const netAmount = Math.round(manual?.netAmount ?? Number(subscription.agreedPrice));
  if (netAmount <= 0) throw new CycleConflict("monto");
  const amount = netAmount + Math.round(netAmount * 0.19);
  const reference = subscription.project?.domain || subscription.project?.name || subscription.client.businessName;
  const data = {
    subscriptionId,
    clientId: subscription.clientId,
    projectId: subscription.projectId,
    type: "SUBSCRIPTION",
    description: `Renovación de suscripción ${subscription.plan.name} · ${reference}`,
    dueDate,
    amount,
    status: due < today ? "EXPIRED" : "UPCOMING",
  } satisfies Prisma.RenewalUncheckedCreateInput;

  const cycle = open[0];
  if (cycle) {
    const linkedPayment = await tx.payment.findFirst({
      where: { reference: `renewal:${cycle.id}`, status: { not: "CANCELLED" } },
      select: { id: true },
    });
    if (cycle.notifiedAt || cycle._count.notifications || linkedPayment) {
      throw new CycleConflict("ciclo-emitido");
    }
  }

  if (manual) {
    await tx.subscription.update({ where: { id: subscriptionId }, data: { renewsAt: dueDate } });
  }
  const renewal = cycle
    ? await tx.renewal.update({ where: { id: cycle.id }, data })
    : await tx.renewal.create({ data });

  await tx.activityLog.create({
    data: {
      userId,
      clientId: subscription.clientId,
      projectId: subscription.projectId,
      action: cycle ? "SUBSCRIPTION_RENEWAL_UPDATED" : "SUBSCRIPTION_RENEWAL_CREATED",
      entityType: "Renewal",
      entityId: renewal.id,
      description: `${subscription.plan.name} · Vencimiento ${due}`,
      metadata: {
        subscriptionId, renewalId: renewal.id, planId: subscription.planId,
        billingCycle: subscription.billingCycle, dueDate: dueDate.toISOString(),
        netAmount, vatAmount: amount - netAmount, totalWithVat: amount,
        automatic: !manual, recovered: Boolean(recover),
      },
    },
  });
  return renewal;
}

export async function recoverSubscriptionCycles() {
  const candidates = await prisma.subscription.findMany({
    where: {
      status: "ACTIVE",
      client: { status: "ACTIVE" },
      renewsAt: { gte: new Date(serviceDay(new Date())) },
      renewals: { none: { type: "SUBSCRIPTION" } },
    },
    select: { id: true },
    orderBy: { renewsAt: "asc" },
  });

  let created = 0;
  let errors = 0;
  for (const { id } of candidates) {
    try {
      const renewal = await prisma.$transaction((tx) =>
        syncSubscriptionCycle(tx, id, { recover: true }),
      );
      if (renewal) created += 1;
    } catch {
      console.error("No se pudo programar el vencimiento de la suscripción", { id });
      errors += 1;
    }
  }
  return { created, errors };
}
