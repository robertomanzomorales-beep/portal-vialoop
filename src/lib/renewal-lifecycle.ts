import "server-only";

import { Prisma, type Client, type Project, type Renewal, type SalePayment, type Subscription } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { isCurrentCycle, operationalRenewalSelect } from "@/lib/operational-renewals";
import { planPeriodPayment } from "@/lib/plan-period";
import { pendingPlanCharge } from "@/lib/subscription-charge";
import { queueRenewalConfirmation, type ConfirmationOptions } from "@/lib/renewal-confirmation-email";
import { advanceCycle, isShortMonthEnd, serviceDay } from "@/lib/renewal-calendar";

type PaymentMethodValue =
  | "BANK_TRANSFER"
  | "FLOW"
  | "CREDIT_CARD"
  | "DEBIT_CARD"
  | "CASH"
  | "OTHER";

type SettlementSource =
  | "paid-payment"
  | "advanced-service-date"
  | "manual";

type SettleRenewalInput = {
  renewalId: string;
  settledAt: Date;
  source: SettlementSource;
  paymentId?: string | null;
  paymentClientId?: string;
  paidAmount?: number;
  confirmation?: ConfirmationOptions | "automatic";
  createNextRenewal?: boolean;
  userId?: string | null;
};

export type RenewalReconciliationResult = {
  reviewed: number;
  reconciled: number;
  nextRenewalsCreated: number;
  errors: number;
};

const openStatuses = [
  "UPCOMING",
  "NOTIFIED",
  "EXPIRED",
] as const;

function appendNote(
  currentNotes: string | null,
  newNote: string,
) {
  return [currentNotes, newNote]
    .filter(Boolean)
    .join("\n");
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Santiago",
  }).format(date);
}

type RenewalSchedule = Pick<Renewal, "clientId" | "projectId" | "subscriptionId" | "type" | "dueDate"> & {
  client: Pick<Client, "status">;
  project: Pick<Project, "clientId" | "status" | "hostingRenewalDate" | "domainRenewalDate"> | null;
  subscription: Pick<Subscription, "clientId" | "billingCycle" | "status" | "startsAt" | "renewsAt" | "endsAt"> | null;
};

function currentServiceDate(renewal: Pick<RenewalSchedule, "type"> & {
  project: Pick<Project, "hostingRenewalDate" | "domainRenewalDate"> | null;
  subscription: Pick<Subscription, "renewsAt"> | null;
}) {
  if (renewal.type === "HOSTING") return renewal.project?.hostingRenewalDate;
  if (renewal.type === "DOMAIN") return renewal.project?.domainRenewalDate;
  return renewal.subscription?.renewsAt;
}

async function advanceRenewal(tx: Prisma.TransactionClient, renewal: RenewalSchedule) {
  const { clientId, projectId, subscriptionId, type, dueDate } = renewal;
  const cycle = renewal.subscription?.billingCycle ?? "ANNUAL";
  const startsAt = renewal.subscription?.startsAt;
  if (!isShortMonthEnd(dueDate) || (!subscriptionId && !projectId)) {
    return advanceCycle(dueDate, cycle);
  }

  // Recover the agreed day only from consecutive periods of the same service.
  // A manually rescheduled renewal breaks that chain. Leap days may be eight
  // years apart when the intervening century year is not a leap year.
  const history = await tx.renewal.findMany({
    where: { clientId, projectId, subscriptionId, type, status: "RENEWED", dueDate: { lt: dueDate } },
    select: { dueDate: true },
    orderBy: { dueDate: "desc" },
    take: cycle === "ANNUAL" ? 8 : 1,
  });
  let anchor = dueDate;
  for (const previous of history) {
    if (serviceDay(advanceCycle(previous.dueDate, cycle)) !== serviceDay(anchor)) break;
    anchor = previous.dueDate;
  }
  // A historical sale can be the previous installment without a Renewal row.
  if (subscriptionId && cycle === "MONTHLY" && anchor === dueDate) {
    const linked = await tx.activityLog.findFirst({
      where: {
        clientId, entityType: "Subscription", entityId: subscriptionId,
        action: "SUBSCRIPTION_SALES_RECONCILED",
        metadata: { path: ["nextDue"], equals: dueDate.toISOString() },
      },
      orderBy: { createdAt: "desc" },
      select: { metadata: true },
    });
    const record = linked?.metadata as { scheduled?: boolean; previousDue?: string } | null;
    if (record?.scheduled && record.previousDue && Number.isFinite(Date.parse(record.previousDue))) {
      anchor = new Date(record.previousDue);
    }
  }
  if (startsAt && serviceDay(advanceCycle(startsAt, cycle)) === serviceDay(anchor)) {
    anchor = startsAt;
  }
  return advanceCycle(dueDate, cycle, anchor);
}

// Preview and settlement must agree even for a late payment on a closed contract.
export async function nextRenewalDate(tx: Prisma.TransactionClient, renewal: RenewalSchedule) {
  const { client, clientId, project, subscription } = renewal;
  if (client.status !== "ACTIVE" || (project && (
    project.clientId !== clientId || project.status === "FINISHED" || project.status === "SUSPENDED"
  ))) return null;
  if (renewal.type === "SUBSCRIPTION" && !subscription) return null;
  const due = serviceDay(renewal.dueDate);
  const end = subscription?.endsAt && serviceDay(subscription.endsAt);
  if (subscription && (subscription.clientId !== clientId || subscription.status !== "ACTIVE" ||
      due < serviceDay(subscription.startsAt) || (end && end < serviceDay(new Date())))) return null;

  // An operator may have moved the service to a new anniversary already.
  const scheduled = currentServiceDate(renewal);
  const next = scheduled && serviceDay(scheduled) > due
    ? scheduled
    : await advanceRenewal(tx, renewal);
  return end && serviceDay(next) > end ? null : next;
}

function sourceLabel(source: SettlementSource) {
  const labels: Record<SettlementSource, string> = {
    "paid-payment":
      "el cobro asociado ya figuraba pagado",
    "advanced-service-date":
      "la fecha vigente del servicio ya había avanzado",
    manual:
      "el pago y la renovación fueron confirmados manualmente",
  };

  return labels[source];
}

function getSubscriptionAmount<Fallback>(
  agreedPrice: unknown,
  fallback: Fallback,
): number | Fallback {
  const netAmount = Math.round(
    Number(agreedPrice),
  );

  if (
    Number.isFinite(netAmount) &&
    netAmount > 0
  ) {
    return (
      netAmount +
      Math.round(netAmount * 0.19)
    );
  }

  return fallback;
}

// Serialize renewal, cron and payment writers in the same lock order.
export async function lockRenewal(tx: Prisma.TransactionClient, renewalId: string) {
  await tx.$queryRaw`SELECT id FROM "Subscription"
    WHERE id = (SELECT "subscriptionId" FROM "Renewal" WHERE id = ${renewalId}) FOR UPDATE`;
  const [cycle] = await tx.$queryRaw<Pick<Renewal, "projectId" | "type">[]>`
    SELECT "projectId", type FROM "Renewal" WHERE id = ${renewalId} FOR UPDATE`;
  // The client editor also locks the renewal before writing its project.
  if (cycle?.projectId && (cycle.type === "HOSTING" || cycle.type === "DOMAIN")) {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${cycle.projectId} FOR NO KEY UPDATE`;
  }
}

export function salePaymentForRenewalWhere(clientId: string, amount: number): Prisma.SalePaymentWhereInput {
  return {
    amount,
    AND: [
      { OR: [{ manualChargeId: null }, { manualCharge: { status: "PAID", amount } }] },
      { OR: [{ reference: null }, { reference: { not: { startsWith: "payment:" } } }] },
    ],
    sale: {
      clientId,
      status: "ACTIVE",
      payments: { none: { reference: { startsWith: "payment:" } } },
      OR: [{ notes: null }, { notes: { not: { contains: "[quotation:" } } }],
    },
  };
}

export async function settleRenewalInTransaction(
  transaction: Prisma.TransactionClient,
  input: SettleRenewalInput,
) {
  const renewal =
    await transaction.renewal.findUnique({
      where: {
        id: input.renewalId,
      },
      include: {
        project: { select: { clientId: true, status: true, domain: true, name: true, hostingRenewalDate: true, domainRenewalDate: true } },
        client: { select: { status: true, businessName: true, tradeName: true, mainContactName: true, email: true } },
        subscription: {
          include: {
            client: true,
            project: true,
            plan: true,
          },
        },
      },
    });

  if (!renewal || (input.paymentClientId && input.paymentClientId !== renewal.clientId)) {
    return {
      state: "missing" as const,
      nextRenewalCreated: false,
      confirmationId: null,
      nextDueDate: null,
      clientId: null,
      subscriptionId: null,
    };
  }

  const { subscription } = renewal;
  const currentDueDate = currentServiceDate(renewal);
  const advanced = currentDueDate && serviceDay(currentDueDate) > serviceDay(renewal.dueDate);
  const bySchedule = input.source === "advanced-service-date";
  const open = openStatuses.some(status => status === renewal.status);
  const nextDueDate = open && input.createNextRenewal !== false
    ? await nextRenewalDate(transaction, renewal)
    : null;
  // A schedule read before taking the lock may have been edited. An unpaid
  // installment from a finished plan remains available for explicit settlement.
  if (!open || (bySchedule && (!advanced || !nextDueDate))) {
    return {
      state: "already-closed" as const,
      nextRenewalCreated: false,
      confirmationId: null,
      nextDueDate: null,
      clientId: renewal.clientId,
      subscriptionId:
        renewal.subscriptionId,
    };
  }

  const createNextCycle = nextDueDate !== null;
  const reconciliationNote = [
    `Renovación cerrada el ${formatDate(
      input.settledAt,
    )}: ${sourceLabel(input.source)}.`,
    createNextCycle
      ? `Próximo vencimiento: ${formatDate(
          nextDueDate,
        )}.`
      : "El pago fue confirmado sin crear un nuevo ciclo.",
  ].join("\n");

  const closed =
    await transaction.renewal.updateMany({
      where: {
        id: renewal.id,
        status: {
          in: [...openStatuses],
        },
      },
      data: {
        status: createNextCycle
          ? "RENEWED"
          : "PAID",
        renewedAt: createNextCycle
          ? input.settledAt
          : null,
        notes: appendNote(
          renewal.notes,
          reconciliationNote,
        ),
      },
    });

  if (closed.count === 0) {
    return {
      state: "already-closed" as const,
      nextRenewalCreated: false,
      confirmationId: null,
      nextDueDate: null,
      clientId: renewal.clientId,
      subscriptionId:
        renewal.subscriptionId,
    };
  }

  if (
    createNextCycle &&
    renewal.projectId &&
    renewal.type === "HOSTING"
  ) {
    await transaction.project.update({
      where: {
        id: renewal.projectId,
      },
      data: {
        hostingRenewalDate:
          nextDueDate,
      },
    });
  }

  if (
    createNextCycle &&
    renewal.projectId &&
    renewal.type === "DOMAIN"
  ) {
    await transaction.project.update({
      where: {
        id: renewal.projectId,
      },
      data: {
        domainRenewalDate:
          nextDueDate,
      },
    });
  }

  if (subscription && !advanced) {
    await transaction.subscription.update({
      where: { id: subscription.id },
      data: createNextCycle
        ? { renewsAt: nextDueDate, requestsUsed: 0 }
        : { renewsAt: null },
    });
  }

  if (input.paymentId) {
    await transaction.payment.updateMany({
      where: {
        id: { not: input.paymentId },
        reference: `renewal:${renewal.id}`,
        clientId: renewal.clientId,
        status: { in: ["PENDING", "OVERDUE"] },
      },
      data: { status: "CANCELLED" },
    });
  }

  let nextRenewalCreated = false;

  if (createNextCycle) {
    // Late Santiago timestamps fall on the following UTC date. Keep the
    // indexed range broad and compare the actual local date, including DST.
    const nextDay = serviceDay(nextDueDate);
    const candidates =
      await transaction.renewal.findMany({
        where: {
          clientId: renewal.clientId,
          projectId: renewal.projectId,
          subscriptionId:
            renewal.subscriptionId,
          type: renewal.type,
          dueDate: {
            gte: new Date(nextDay),
            lt: new Date(Date.parse(nextDay) + 2 * 86_400_000),
          },
          status: {
            not: "CANCELLED",
          },
        },
        select: { dueDate: true },
      });

    if (!candidates.some(row => serviceDay(row.dueDate) === nextDay)) {
      const projectReference =
        subscription?.project?.domain ??
        subscription?.project?.name ??
        subscription?.client.businessName;
      const nextAmount = subscription
        ? getSubscriptionAmount(
            subscription.agreedPrice,
            renewal.amount,
          )
        : renewal.amount;
      const nextDescription = subscription
        ? `Renovación de suscripción ${subscription.plan.name} · ${projectReference}`
        : renewal.description;

      await transaction.renewal.create({
        data: {
          clientId: renewal.clientId,
          projectId: renewal.projectId,
          subscriptionId:
            renewal.subscriptionId,
          type: renewal.type,
          description: nextDescription,
          dueDate: nextDueDate,
          amount: nextAmount,
          status: "UPCOMING",
          notifiedAt: null,
          renewedAt: null,
          notes: [
            `Siguiente ciclo creado al reconciliar la renovación anterior el ${formatDate(
              input.settledAt,
            )}.`,
            `Origen: ${sourceLabel(
              input.source,
            )}.`,
            `Renovación anterior: ${renewal.id}.`,
          ].join("\n"),
        },
      });

      nextRenewalCreated = true;
    }
  }

  await transaction.activityLog.create({
    data: {
      userId: input.userId || undefined,
      clientId: renewal.clientId,
      projectId: renewal.projectId,
      action:
        input.source === "manual"
          ? "RENEWAL_CONFIRMED_MANUALLY"
          : "RENEWAL_RECONCILED",
      entityType: "Renewal",
      entityId: renewal.id,
      description:
        `Renovación regularizada porque ${sourceLabel(
          input.source,
        )}.`,
      metadata: {
        source: input.source,
        paymentId:
          input.paymentId ?? null,
        previousDueDate:
          renewal.dueDate.toISOString(),
        nextDueDate:
          createNextCycle
            ? nextDueDate.toISOString()
            : null,
        settledAt:
          input.settledAt.toISOString(),
        nextRenewalCreated,
      },
    },
  });

  const confirmationId = input.paymentId && input.confirmation && input.paidAmount
    ? await queueRenewalConfirmation(transaction, {
        renewal,
        userId: input.userId,
        paymentId: input.paymentId,
        amount: input.paidAmount,
        paidAt: input.settledAt,
        nextDueDate: createNextCycle ? nextDueDate : null,
        options: input.confirmation === "automatic" ? undefined : input.confirmation,
      })
    : null;

  return {
    state: "reconciled" as const,
    confirmationId,
    nextRenewalCreated,
    nextDueDate: createNextCycle ? nextDueDate : null,
    clientId: renewal.clientId,
    subscriptionId:
      renewal.subscriptionId,
  };
}

export async function settleRenewal(
  input: SettleRenewalInput,
) {
  return prisma.$transaction(
    async (transaction) => {
      await lockRenewal(transaction, input.renewalId);
      return settleRenewalInTransaction(transaction, input);
    },
  );
}

export class InvalidRenewalPayment extends Error {}

// SalePayment uses a SQL DATE at UTC midnight. Store the same business day
// at noon in Payment so formatting it in Santiago does not shift it back.
export function salePaymentDate(salePayment: Pick<SalePayment, "paidAt">) {
  const paidAt = new Date(salePayment.paidAt);
  paidAt.setUTCHours(12, 0, 0, 0);
  return paidAt;
}

export async function linkSalePayment(
  tx: Prisma.TransactionClient,
  salePayment: SalePayment,
  paymentId: string,
  clientId: string,
  amount: number,
) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || Number(salePayment.amount) !== amount) {
    throw new InvalidRenewalPayment();
  }

  // A sale with an overpayment still represents only one service cycle.
  await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${salePayment.saleId} FOR UPDATE`;
  if (salePayment.manualChargeId) {
    const charge = await tx.manualCharge.findFirst({
      where: { id: salePayment.manualChargeId, saleId: salePayment.saleId, status: "PAID", amount },
      select: { id: true },
    });
    if (!charge) throw new InvalidRenewalPayment();
  }

  // Serialize competing links to the same payment. The conditional write
  // below also prevents two different payments from taking the same sale.
  const [payment] = await tx.$queryRaw<{ reference: string | null }[]>`
    SELECT reference FROM "Payment"
    WHERE id = ${paymentId} AND "clientId" = ${clientId} AND amount = ${amount}
      AND status = 'PAID' AND "paidAt" IS NOT NULL
      AND (notes IS NULL OR notes NOT LIKE '%[PRUEBA]%')
    FOR UPDATE
  `;
  if (!payment || payment.reference?.startsWith("quotation:")) throw new InvalidRenewalPayment();
  const reference = `payment:${paymentId}`;
  const duplicate = await tx.salePayment.findFirst({ where: { reference }, select: { id: true } });
  if (duplicate) throw new InvalidRenewalPayment();

  const reason = payment.reference?.startsWith("renewal:")
    ? `Vinculado a renovación ${payment.reference.slice("renewal:".length)}.`
    : `Vinculado al pago ${paymentId}.`;
  const linked = await tx.salePayment.updateMany({
    where: {
      id: salePayment.id,
      ...salePaymentForRenewalWhere(clientId, amount),
      updatedAt: salePayment.updatedAt,
    },
    data: {
      reference,
      notes: appendNote(
        salePayment.notes,
        reason + (salePayment.reference ? ` Referencia previa: ${salePayment.reference}` : ""),
      ),
    },
  });
  if (!linked.count) throw new InvalidRenewalPayment();
}

type SalePaymentChoice = {
  salePaymentId?: string;
  salePaymentVersion?: string;
  separatePayment?: boolean;
};

export class ExistingPeriodPayment extends InvalidRenewalPayment {}
export class ReviewSalePayment extends InvalidRenewalPayment {}

class ReviewCharge extends InvalidRenewalPayment {
  constructor(readonly paymentId: string) {
    super();
  }

  get href() {
    const id = encodeURIComponent(this.paymentId);
    return `/pagos?cobro=${id}#pago-${id}`;
  }
}

export class ReviewRenewalFlow extends ReviewCharge {}
export class ReviewPlanCharge extends ReviewCharge {}

// Recheck the operator's choice at confirmation. Another tab can register a
// matching transfer while a payment dialog is still open.
export async function resolveSalePayment(
  tx: Prisma.TransactionClient,
  clientId: string,
  amount: number,
  choice: SalePaymentChoice,
) {
  if (choice.separatePayment && !choice.salePaymentId) return null;
  const match = await tx.salePayment.findFirst({
    where: { ...salePaymentForRenewalWhere(clientId, amount), id: choice.salePaymentId || undefined },
  });
  if (!choice.salePaymentId && !match) return null;
  if (!match || !choice.salePaymentId ||
      (choice.salePaymentVersion && match.updatedAt.toISOString() !== choice.salePaymentVersion)) {
    throw new ReviewSalePayment();
  }
  return match;
}

export async function confirmRenewalPayment(input: SalePaymentChoice & {
  renewalId: string;
  renewalVersion?: string;
  paidAt: Date;
  paymentMethod: PaymentMethodValue;
  createNextRenewal: boolean;
  userId: string;
  amount?: number;
  recordOnly?: boolean;
  confirmation?: ConfirmationOptions;
}) {
  return prisma.$transaction(async (tx) => {
    await lockRenewal(tx, input.renewalId);
    const renewal = await tx.renewal.findUnique({
      where: { id: input.renewalId },
      select: { ...operationalRenewalSelect, amount: true, description: true, updatedAt: true },
    });
    if (!renewal) throw new InvalidRenewalPayment();
    const alreadyClosed = {
      state: "already-closed" as const,
      nextRenewalCreated: false,
      confirmationId: null,
      nextDueDate: null,
      clientId: renewal.clientId,
      subscriptionId: renewal.subscriptionId,
    };
    const open = openStatuses.some(status => status === renewal.status);
    if (input.recordOnly ? !["PAID", "RENEWED"].includes(renewal.status) : !open) return alreadyClosed;
    if (input.renewalVersion && input.renewalVersion !== renewal.updatedAt.toISOString()) {
      throw new InvalidRenewalPayment();
    }
    if (planPeriodPayment(renewal)) throw new ExistingPeriodPayment();
    if (!input.recordOnly && !isCurrentCycle(renewal, serviceDay(new Date()), true)) return alreadyClosed;

    const reference = `renewal:${renewal.id}`;
    const payments = await tx.payment.findMany({
      where: {
        clientId: renewal.clientId,
        reference,
        status: { in: ["PAID", "PENDING", "OVERDUE"] },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      select: { id: true, amount: true, notes: true, status: true, updatedAt: true },
    });
    if (payments.some(p => p.status === "PAID")) {
      throw new ExistingPeriodPayment();
    }
    if (payments.length > 1) throw new InvalidRenewalPayment();
    if (renewal.subscriptionId) {
      const charge = pendingPlanCharge(renewal);
      if (charge) throw new ReviewPlanCharge(charge.id);
    }
    const existing = payments[0];
    if (existing) {
      // Link creation holds this same lock. Recheck after acquiring it so a
      // checkout opened in a second tab cannot race a manual settlement.
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${existing.id} FOR UPDATE`;
      const activeOrders = await tx.flowOrder.findMany({
        where: { paymentId: existing.id, status: { in: ["PAID", "PENDING", "ERROR"] } },
        select: { status: true },
      });
      if (activeOrders.some(order => order.status === "PAID")) throw new ExistingPeriodPayment();
      if (activeOrders.length) throw new ReviewRenewalFlow(existing.id);
    }
    const amount = Number(renewal.amount) || Number(existing?.amount) || input.amount;
    if (!amount || !Number.isSafeInteger(amount) || amount <= 0 || amount > 9_999_999_999) {
      throw new InvalidRenewalPayment();
    }
    if ((Number(existing?.amount) > 0 && Number(existing.amount) !== amount) ||
        (input.amount && input.amount !== amount)) throw new InvalidRenewalPayment();
    if (Number(renewal.amount) !== amount) {
      await tx.renewal.update({ where: { id: renewal.id }, data: { amount } });
    }

    const salePayment = await resolveSalePayment(tx, renewal.clientId, amount, input);
    const paidAt = salePayment ? salePaymentDate(salePayment) : input.paidAt;
    if (salePayment && serviceDay(paidAt) > serviceDay(new Date())) throw new InvalidRenewalPayment();
    const paid = {
      status: "PAID" as const,
      amount,
      paidAt,
      method: salePayment?.method ?? input.paymentMethod,
      subscriptionId: renewal.subscriptionId,
      notes: appendNote(existing?.notes ?? null, `Pago confirmado el ${formatDate(paidAt)}.`),
    };

    let payment: { id: string };
    if (!existing) {
      payment = await tx.payment.create({
        data: {
          ...paid,
          clientId: renewal.clientId,
          description: renewal.description,
          dueDate: renewal.dueDate,
          reference,
        },
      });
    } else {
      const updated = await tx.payment.updateMany({
        where: {
          id: existing.id, updatedAt: existing.updatedAt,
          status: { in: ["PENDING", "OVERDUE"] },
          flowOrders: { none: { status: { in: ["PAID", "PENDING", "ERROR"] } } },
        },
        data: paid,
      });
      if (!updated.count) throw new InvalidRenewalPayment();
      payment = existing;
    }

    if (salePayment) {
      await linkSalePayment(tx, salePayment, payment.id, renewal.clientId, amount);
    }

    if (input.recordOnly) {
      await tx.activityLog.create({
        data: {
          userId: input.userId,
          clientId: renewal.clientId,
          projectId: renewal.projectId,
          entityType: "Renewal",
          entityId: renewal.id,
          action: "RENEWAL_PAYMENT_LINKED",
          description: "Pago vinculado al ciclo cerrado.",
          metadata: {
            paymentId: payment.id,
            salePaymentId: salePayment?.id ?? null,
            amount,
            paidAt: paidAt.toISOString(),
          },
        },
      });
      return { ...alreadyClosed, state: "payment-linked" as const };
    }

    return settleRenewalInTransaction(tx, {
      renewalId: renewal.id,
      source: "manual",
      userId: input.userId,
      settledAt: paidAt,
      paymentId: payment.id,
      paymentClientId: renewal.clientId,
      paidAmount: amount,
      createNextRenewal: input.createNextRenewal,
      confirmation: input.confirmation,
    });
  });
}

export async function reconcileRenewalRecords(): Promise<RenewalReconciliationResult> {
  const result: RenewalReconciliationResult = {
    reviewed: 0,
    reconciled: 0,
    nextRenewalsCreated: 0,
    errors: 0,
  };
  const remainingOpenRenewals =
    await prisma.renewal.findMany({
      where: {
        status: {
          in: [...openStatuses],
        },
      },
      include: {
        project: {
          select: {
            hostingRenewalDate: true,
            domainRenewalDate: true,
          },
        },
        subscription: {
          select: {
            renewsAt: true,
          },
        },
      },
    });

  if (remainingOpenRenewals.length === 0) {
    return result;
  }

  const linkedPayments =
    await prisma.payment.findMany({
      where: {
        reference: {
          in: remainingOpenRenewals.map(
            (renewal) =>
              `renewal:${renewal.id}`,
          ),
        },
        status: { notIn: ["CANCELLED", "REFUNDED"] },
        OR: [
          {
            status: "PAID",
          },
          {
            flowOrders: {
              some: {
                status: "PAID",
              },
            },
          },
        ],
      },
      include: {
        flowOrders: {
          where: {
            status: "PAID",
          },
          orderBy: {
            paidAt: "desc",
          },
          take: 1,
        },
      },
    });

  for (const payment of linkedPayments) {
    if (
      payment.notes?.includes("[PRUEBA]") ||
      !payment.reference
    ) {
      continue;
    }

    const renewalId =
      payment.reference.replace(
        "renewal:",
        "",
      );

    if (!renewalId) {
      continue;
    }

    result.reviewed += 1;

    try {
      const paidFlowOrder =
        payment.flowOrders[0];
      const settledAt =
        payment.paidAt ??
        paidFlowOrder?.paidAt ??
        payment.updatedAt;
      const outcome =
        await prisma.$transaction(
          async (transaction) => {
            await lockRenewal(transaction, renewalId);
            const current = await transaction.payment.findUnique({
              where: { id: payment.id },
              select: { status: true, notes: true, updatedAt: true },
            });
            if (!current || current.status === "CANCELLED" || current.status === "REFUNDED" ||
                current.notes?.includes("[PRUEBA]") || current.updatedAt.getTime() !== payment.updatedAt.getTime()) {
              return null;
            }
            if (payment.status !== "PAID" || !payment.paidAt) {
              const updated = await transaction.payment.updateMany({
                where: { id: payment.id, status: current.status },
                data: {
                  status: "PAID",
                  paidAt: settledAt,
                  method: paidFlowOrder ? "FLOW" : payment.method,
                  notes: appendNote(payment.notes, "Fecha de pago reconciliada."),
                },
              });
              if (!updated.count) return null;
            }

            return settleRenewalInTransaction(
              transaction,
              {
                renewalId,
                settledAt,
                source: "paid-payment",
                paymentId: payment.id,
                paymentClientId: payment.clientId,
                createNextRenewal: true,
              },
            );
          },
        );

      if (outcome?.state === "reconciled") {
        result.reconciled += 1;
        if (outcome.nextRenewalCreated) {
          result.nextRenewalsCreated += 1;
        }
      }
    } catch (error) {
      result.errors += 1;
      console.error(
        `No fue posible reconciliar la renovación ${renewalId} con su pago:`,
        error,
      );
    }
  }

  for (const renewal of remainingOpenRenewals) {
    const authoritativeNextDate = currentServiceDate(renewal);
    if (!authoritativeNextDate || serviceDay(authoritativeNextDate) <= serviceDay(renewal.dueDate)) {
      continue;
    }

    result.reviewed += 1;

    try {
      const outcome = await settleRenewal({
        renewalId: renewal.id,
        settledAt: new Date(),
        source:
          "advanced-service-date",
        createNextRenewal: true,
      });

      if (outcome?.state === "reconciled") {
        result.reconciled += 1;
        if (outcome.nextRenewalCreated) {
          result.nextRenewalsCreated += 1;
        }
      }
    } catch (error) {
      result.errors += 1;
      console.error(
        `No fue posible reconciliar la fecha vigente de la renovación ${renewal.id}:`,
        error,
      );
    }
  }

  return result;
}
