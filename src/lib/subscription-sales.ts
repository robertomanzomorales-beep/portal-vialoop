import "server-only";

import type { Prisma, Subscription } from "@/generated/prisma/client";
import { grossFromNet } from "@/lib/monthly-financials";
import { InvalidRenewalPayment, linkSalePayment, salePaymentDate, salePaymentForRenewalWhere } from "@/lib/renewal-lifecycle";
import { planPeriodPayment, planPeriodSelect } from "@/lib/plan-period";
import { advanceCycle, serviceDay } from "@/lib/renewal-calendar";
import { subscriptionTermEnded, syncSubscriptionCycle } from "@/lib/subscription-renewals";

function saleDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

// The sale may precede the start date or be paid late. Match the service
// month by the original sale date and keep the actual payment date for cash.
export async function subscriptionSales(db: Prisma.TransactionClient, plan: Subscription) {
  const start = serviceDay(plan.startsAt).slice(0, 7);
  const today = serviceDay(new Date());
  const end = plan.endsAt && subscriptionTermEnded(plan.endsAt, today) ? serviceDay(plan.endsAt).slice(0, 7) : today.slice(0, 7);
  const netAmount = Number(plan.agreedPrice);
  const paidThrough = new Date(today);
  const payments = await db.payment.findMany({
    ...planPeriodSelect.payments,
    where: { ...planPeriodSelect.payments.where, clientId: plan.clientId, subscriptionId: plan.id },
    select: { ...planPeriodSelect.payments.select, description: true },
  });
  const cycles = await db.renewal.findMany({
    where: { clientId: plan.clientId, subscriptionId: plan.id, status: { not: "CANCELLED" } },
    select: { dueDate: true },
  });
  const paid = payments.filter(payment => payment.status === "PAID" && payment.paidAt);
  const canClose = plan.status === "ACTIVE" && subscriptionTermEnded(plan.endsAt, today)
    && !payments.some(payment => payment.status === "PENDING" || payment.status === "OVERDUE");
  if (plan.billingCycle !== "MONTHLY" || netAmount <= 0) {
    return { paid, payments, canClose, candidates: [] };
  }

  const occupied = new Set(cycles.map(row => serviceDay(row.dueDate).slice(0, 7)));
  for (const row of payments) {
    const date = row.dueDate ?? row.paidAt;
    if (date) occupied.add(serviceDay(date).slice(0, 7));
  }
  const sales = await db.salePayment.findMany({
    where: {
      AND: [salePaymentForRenewalWhere(plan.clientId, grossFromNet(netAmount))],
      sale: { netAmount, saleDate: { gte: new Date(start + "-01"), lte: paidThrough } },
      paidAt: { lte: paidThrough },
    },
    include: { sale: { select: {
      number: true, service: true, saleDate: true, updatedAt: true,
      payments: {
        orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: { id: true, amount: true },
      },
    } } },
    orderBy: { sale: { saleDate: "asc" } },
  });
  const candidates = sales.flatMap(row => {
    const month = saleDay(row.sale.saleDate).slice(0, 7);
    // Use the first full settlement. Leave any excess cash on the original sale.
    const [first, ...additional] = row.sale.payments;
    if (first?.id !== row.id || month > end || occupied.has(month)) return [];
    const excess = additional.reduce((sum, entry) => sum + Number(entry.amount), 0);
    const version = [row.id, row.updatedAt.getTime(), row.sale.updatedAt.getTime(), excess].join(":");
    return [{ ...row, month, version, excess }];
  });
  return { paid, payments, candidates, canClose };
}

export async function reconcilePlanSales(
  tx: Prisma.TransactionClient,
  id: string,
  userId: string,
  version: string,
  selected: string[],
  close: boolean,
) {
  await tx.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${id} FOR UPDATE`;
  const plan = await tx.subscription.findUnique({
    where: { id },
    include: { client: { select: { status: true } }, project: { select: { status: true } } },
  });
  if (!plan || plan.updatedAt.toISOString() !== version || (!selected.length && !close)) {
    throw new InvalidRenewalPayment();
  }
  const { candidates, canClose, paid, payments } = await subscriptionSales(tx, plan);
  const rows = candidates.filter(row => selected.includes(row.version));
  const months = new Set(rows.map(row => row.month));
  if (rows.length !== selected.length || months.size !== selected.length) throw new InvalidRenewalPayment();
  if (close && (!canClose || await tx.renewal.count({
    where: { subscriptionId: id, status: { in: ["UPCOMING", "EXPIRED", "NOTIFIED"] } },
  }))) throw new InvalidRenewalPayment();

  for (const row of rows) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Sale" WHERE id = ${row.saleId} AND "updatedAt" = ${row.sale.updatedAt} FOR UPDATE
    `;
    if (!locked.length) throw new InvalidRenewalPayment();
    const amount = Number(row.amount);
    const paidAt = salePaymentDate(row);
    const payment = await tx.payment.create({
      data: {
        clientId: plan.clientId, subscriptionId: id, amount, paidAt, method: row.method, status: "PAID",
        description: `Venta #${row.sale.number} · ${row.sale.service}`,
        reference: `sale:${row.saleId}`,
        dueDate: new Date(saleDay(row.sale.saleDate) + "T12:00:00Z"),
      },
    });
    await linkSalePayment(tx, row, payment.id, plan.clientId, amount);
  }
  // Only advance an explicitly scheduled installment selected by the operator.
  // Linking unrelated history must not restart a finished or unscheduled plan.
  const covered = plan.renewsAt && months.has(serviceDay(plan.renewsAt).slice(0, 7));
  let renewsAt = close || covered ? null : plan.renewsAt;
  let schedule = false;
  if (plan.renewsAt && covered && !close && plan.status === "ACTIVE" &&
      plan.client.status === "ACTIVE" && !subscriptionTermEnded(plan.endsAt, serviceDay(new Date())) &&
      plan.project?.status !== "SUSPENDED" && plan.project?.status !== "FINISHED") {
    for (const payment of paid) {
      if (payment.dueDate) months.add(serviceDay(payment.dueDate).slice(0, 7));
    }
    let next = advanceCycle(plan.renewsAt, plan.billingCycle);
    while (months.has(serviceDay(next).slice(0, 7))) {
      next = advanceCycle(next, plan.billingCycle, plan.renewsAt);
    }

    const existing = await tx.renewal.findFirst({
      where: { subscriptionId: id, type: "SUBSCRIPTION", dueDate: { gte: plan.renewsAt } },
      orderBy: { dueDate: "asc" },
      select: { dueDate: true, status: true },
    });
    // Respect manually scheduled dates and avoid a second bill for a legacy charge.
    const charge = planPeriodPayment({
      subscriptionId: id, clientId: plan.clientId, dueDate: next,
      subscription: { billingCycle: plan.billingCycle, payments },
    }, { includeUnsettled: true });
    const due = existing?.dueDate ?? charge?.dueDate ?? next;
    const stopped = existing && ["CANCELLED", "PAID", "RENEWED"].includes(existing.status);
    if (!stopped && !subscriptionTermEnded(plan.endsAt, serviceDay(due))) {
      renewsAt = due;
      schedule = !existing && !charge;
    }
  }
  await tx.subscription.update({
    where: { id },
    data: {
      status: close ? "EXPIRED" : plan.status,
      renewsAt,
      requestsUsed: schedule ? 0 : undefined,
    },
  });
  if (schedule) await syncSubscriptionCycle(tx, id, { userId });
  await tx.activityLog.create({
    data: {
      clientId: plan.clientId, userId, projectId: plan.projectId, entityId: id, entityType: "Subscription",
      action: "SUBSCRIPTION_SALES_RECONCILED",
      description: close ? "Plan finalizado y pagos revisados." : "Ventas anteriores vinculadas al plan.",
      metadata: {
        closed: close,
        previousDue: plan.renewsAt?.toISOString() ?? null,
        nextDue: renewsAt?.toISOString() ?? null,
        scheduled: schedule,
        sales: rows.map(row => ({ saleId: row.saleId, saleNumber: row.sale.number, salePaymentId: row.id })),
      },
    },
  });
  return plan.clientId;
}
