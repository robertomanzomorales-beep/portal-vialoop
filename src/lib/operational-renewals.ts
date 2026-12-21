import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { planPeriodPayment, planPeriodSelect } from "@/lib/plan-period";
import { prisma } from "@/lib/prisma";
import { serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";

const openStatuses = ["UPCOMING", "NOTIFIED", "EXPIRED"] as const;
const activeProjects = ["DEVELOPMENT", "ACTIVE", "MAINTENANCE"] as const;

export const operationalRenewalWhere = {
  status: { in: [...openStatuses] },
  client: { status: "ACTIVE" },
  AND: [
    { OR: [{ projectId: null }, { project: { status: { in: [...activeProjects] } } }] },
    { OR: [{ subscriptionId: null }, { subscription: { status: "ACTIVE" } }] },
  ],
} satisfies Prisma.RenewalWhereInput;

export const operationalRenewalSelect = {
  id: true, status: true, type: true, dueDate: true,
  clientId: true, projectId: true, subscriptionId: true,
  client: { select: { status: true } },
  project: { select: {
    clientId: true, status: true, hostingRenewalDate: true, domainRenewalDate: true,
  } },
  subscription: { select: {
    ...planPeriodSelect,
    clientId: true, status: true, startsAt: true, renewsAt: true, endsAt: true,
  } },
} satisfies Prisma.RenewalSelect;

type Renewal = Prisma.RenewalGetPayload<{ select: typeof operationalRenewalSelect }>;

export function isCurrentCycle(renewal: Renewal, today: string, includeEndedPlans = false) {
  const { client, clientId, project, subscription, type } = renewal;
  if (client.status !== "ACTIVE" || !openStatuses.some(status => status === renewal.status)) return false;
  if (project && (project.clientId !== clientId || !activeProjects.some(status => status === project.status))) return false;

  const due = serviceDay(renewal.dueDate);
  if (type === "SUBSCRIPTION" && !subscription) return false;
  if (subscription) {
    if (subscription.clientId !== clientId || due < serviceDay(subscription.startsAt)) return false;
    if (subscription.endsAt && due > serviceDay(subscription.endsAt)) return false;
    if (planPeriodPayment(renewal)) return false;
    // A historic installment remains payable in the client file after a contract
    // expires. It must not reappear in the active reminders or directory.
    if (subscriptionTermEnded(subscription.endsAt, today)) {
      return includeEndedPlans && (subscription.status === "ACTIVE" || subscription.status === "EXPIRED");
    }
    if (subscription.status !== "ACTIVE" || !subscription.renewsAt || serviceDay(subscription.renewsAt) !== due) return false;
  }
  const current = type === "HOSTING" ? project?.hostingRenewalDate
    : type === "DOMAIN" ? project?.domainRenewalDate : null;
  return !current || serviceDay(current) <= due;
}

export async function getPendingRenewalIds(
  renewals: Renewal[],
  { includeEndedPlans = false } = {},
) {
  const today = serviceDay(new Date());
  const pending = renewals.filter(row => isCurrentCycle(row, today, includeEndedPlans));
  if (pending.length === 0) return new Set<string>();

  // Payment and renewal status may briefly differ while Flow is being reconciled.
  const paid = await prisma.payment.findMany({
    where: {
      reference: { in: pending.map(row => `renewal:${row.id}`) },
      status: { notIn: ["CANCELLED", "REFUNDED"] },
      AND: [
        { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
        { OR: [{ status: "PAID" }, { flowOrders: { some: { status: "PAID" } } }] },
      ],
    },
    select: { reference: true, clientId: true },
  });
  const settled = new Set(paid.map(payment => `${payment.clientId}:${payment.reference}`));
  return new Set(pending
    .filter(row => !settled.has(`${row.clientId}:renewal:${row.id}`))
    .map(row => row.id));
}
