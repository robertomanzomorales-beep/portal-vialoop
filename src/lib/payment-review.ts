import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getPendingRenewalIds, operationalRenewalSelect } from "@/lib/operational-renewals";
import { serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";

export const collectionFields = {
  id: true, clientId: true, status: true, reference: true, dueDate: true,
  client: { select: { status: true } },
  subscription: { select: {
    clientId: true, status: true, startsAt: true, endsAt: true,
    project: { select: { status: true } },
  } },
  _count: { select: { flowOrders: { where: { status: "PAID" } } } },
} satisfies Prisma.PaymentSelect;

type Charge = Prisma.PaymentGetPayload<{ select: typeof collectionFields }>;

// Keep the original payment accessible when a discrepancy needs reconciliation.
// These records do not belong in the active collection total or in new Flow links.
export async function reviewOpenCharges(charges: Charge[]) {
  const review = new Map<string, string>();
  const renewals = new Map<string, Charge[]>();
  const today = serviceDay(new Date());
  for (const payment of charges) {
    if (payment.status !== "PENDING" && payment.status !== "OVERDUE") continue;
    const plan = payment.subscription;
    const due = payment.dueDate && serviceDay(payment.dueDate);
    if (payment._count.flowOrders) {
      review.set(payment.id, "Flow confirmó el pago. Falta conciliarlo.");
    } else if (payment.client.status !== "ACTIVE") {
      review.set(payment.id, "Cliente inactivo. Revisa su ficha.");
    } else if (plan && (plan.clientId !== payment.clientId || plan.status !== "ACTIVE" ||
        subscriptionTermEnded(plan.endsAt, today) || plan.project?.status === "FINISHED" ||
        plan.project?.status === "SUSPENDED" ||
        (due && (due < serviceDay(plan.startsAt) || subscriptionTermEnded(plan.endsAt, due))))) {
      review.set(payment.id, "Revisa la vigencia de la cuota y del plan.");
    } else if (payment.reference?.startsWith("renewal:")) {
      const id = payment.reference.slice("renewal:".length);
      const group = renewals.get(id) ?? [];
      group.push(payment);
      renewals.set(id, group);
    }
  }
  if (!renewals.size) return review;

  const cycles = await prisma.renewal.findMany({
    where: { id: { in: [...renewals.keys()] } },
    select: operationalRenewalSelect,
  });
  const open = await getPendingRenewalIds(cycles);
  const owners = new Map(cycles.map(row => [row.id, row.clientId]));
  for (const [id, group] of renewals) {
    for (const charge of group) {
      if (!open.has(id) || owners.get(id) !== charge.clientId) {
        review.set(charge.id, "Revisa el pago y la vigencia de la renovación.");
      } else if (group.length > 1) {
        review.set(charge.id, "Hay varios cobros para una misma renovación.");
      }
    }
  }
  return review;
}
