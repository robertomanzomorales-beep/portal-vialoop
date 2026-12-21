import "server-only";

import { Prisma, type SalePayment } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { queueRenewalConfirmation, type ConfirmationOptions } from "@/lib/renewal-confirmation-email";

type BillingCycleValue =
  | "MONTHLY"
  | "SEMIANNUAL"
  | "ANNUAL";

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
  nextDueDate?: Date | null;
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

function addMonthsPreservingDay(
  date: Date,
  months: number,
  anchor?: Date,
) {
  const result = new Date(date);
  const lastDayThisMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const originalDay = anchor && date.getDate() === lastDayThisMonth
    ? Math.max(date.getDate(), anchor.getDate())
    : date.getDate();

  result.setDate(1);
  result.setMonth(result.getMonth() + months);

  const lastDay = new Date(
    result.getFullYear(),
    result.getMonth() + 1,
    0,
    12,
    0,
    0,
    0,
  ).getDate();

  result.setDate(
    Math.min(originalDay, lastDay),
  );

  return result;
}

function getNextDueDate(
  dueDate: Date,
  billingCycle?: BillingCycleValue,
  anchor?: Date,
) {
  if (billingCycle === "MONTHLY") {
    return addMonthsPreservingDay(
      dueDate,
      1,
      anchor,
    );
  }

  if (billingCycle === "SEMIANNUAL") {
    return addMonthsPreservingDay(
      dueDate,
      6,
      anchor,
    );
  }

  return addMonthsPreservingDay(
    dueDate,
    12,
  );
}

function getDayBounds(date: Date) {
  const start = new Date(date);
  const end = new Date(date);

  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);

  return { start, end };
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
  await tx.$queryRaw`SELECT id FROM "Renewal" WHERE id = ${renewalId} FOR UPDATE`;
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
        project: { select: { domain: true, name: true, hostingRenewalDate: true, domainRenewalDate: true } },
        client: { select: { businessName: true, tradeName: true, mainContactName: true, email: true } },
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

  if (
    !openStatuses.includes(
      renewal.status as
        (typeof openStatuses)[number],
    )
  ) {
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

  const subscription = renewal.subscription;
  const calculatedDueDate = getNextDueDate(
    renewal.dueDate,
    subscription?.billingCycle,
    subscription?.startsAt,
  );
  const currentDueDate = renewal.type === "HOSTING"
    ? renewal.project?.hostingRenewalDate
    : renewal.type === "DOMAIN"
      ? renewal.project?.domainRenewalDate
      : subscription?.renewsAt;
  const nextDueDate = currentDueDate && currentDueDate > calculatedDueDate
    ? currentDueDate
    : input.nextDueDate ?? calculatedDueDate;
  const createNextCycle = input.createNextRenewal !== false &&
    (!subscription || subscription.status === "ACTIVE") &&
    (!subscription?.endsAt || nextDueDate <= getDayBounds(subscription.endsAt).end);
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

  if (subscription && input.source !== "advanced-service-date") {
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
    const { start, end } =
      getDayBounds(nextDueDate);
    const existingNextRenewal =
      await transaction.renewal.findFirst({
        where: {
          clientId: renewal.clientId,
          projectId: renewal.projectId,
          subscriptionId:
            renewal.subscriptionId,
          type: renewal.type,
          dueDate: {
            gte: start,
            lte: end,
          },
          status: {
            not: "CANCELLED",
          },
        },
        select: {
          id: true,
        },
      });

    if (!existingNextRenewal) {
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

export async function confirmRenewalPayment(input: {
  renewalId: string;
  paidAt: Date;
  paymentMethod: PaymentMethodValue;
  createNextRenewal: boolean;
  userId: string;
  amount?: number;
  salePaymentId?: string;
  recordOnly?: boolean;
  confirmation?: ConfirmationOptions;
}) {
  return prisma.$transaction(async (tx) => {
    await lockRenewal(tx, input.renewalId);
    const renewal = await tx.renewal.findUnique({ where: { id: input.renewalId } });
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

    const reference = `renewal:${renewal.id}`;
    const payments = await tx.payment.findMany({
      where: {
        clientId: renewal.clientId,
        reference,
        status: { in: ["PAID", "PENDING", "OVERDUE"] },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      orderBy: { updatedAt: "desc" },
    });
    const existing = payments.find(p => p.status === "PAID") ?? payments[0];
    if (input.recordOnly && existing?.status === "PAID") return alreadyClosed;
    const amount = Number(renewal.amount) || Number(existing?.amount) || input.amount;
    if (!amount || !Number.isSafeInteger(amount) || amount <= 0 || amount > 9_999_999_999) {
      throw new InvalidRenewalPayment();
    }
    if (Number(renewal.amount) !== amount) {
      await tx.renewal.update({ where: { id: renewal.id }, data: { amount } });
    }

    // An existing sale is linked only at the operator's explicit request.
    const salePayment = input.salePaymentId
      ? await tx.salePayment.findFirst({
          where: { id: input.salePaymentId, ...salePaymentForRenewalWhere(renewal.clientId, amount) },
        })
      : null;
    if (input.salePaymentId && (!salePayment || existing?.status === "PAID")) {
      throw new InvalidRenewalPayment();
    }
    const paidAt = salePayment ? salePaymentDate(salePayment) : input.paidAt;
    const paid = {
      status: "PAID" as const,
      amount,
      paidAt,
      method: salePayment?.method ?? input.paymentMethod,
      subscriptionId: renewal.subscriptionId,
      notes: appendNote(existing?.notes ?? null, `Pago confirmado el ${formatDate(paidAt)}.`),
    };

    let payment = existing;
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
    } else if (existing.status !== "PAID") {
      const updated = await tx.payment.updateMany({
        where: { id: existing.id, status: { in: ["PENDING", "OVERDUE"] } },
        data: paid,
      });
      if (!updated.count) throw new InvalidRenewalPayment();
      payment = { ...existing, paidAt };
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
      settledAt: payment.paidAt ?? paidAt,
      paymentId: payment.id,
      paymentClientId: renewal.clientId,
      paidAmount: existing?.status === "PAID" ? Number(existing.amount) : amount,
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
    let authoritativeNextDate:
      | Date
      | null = null;

    if (renewal.type === "HOSTING") {
      authoritativeNextDate =
        renewal.project
          ?.hostingRenewalDate ?? null;
    } else if (renewal.type === "DOMAIN") {
      authoritativeNextDate =
        renewal.project
          ?.domainRenewalDate ?? null;
    } else if (renewal.type === "SUBSCRIPTION") {
      authoritativeNextDate =
        renewal.subscription
          ?.renewsAt ?? null;
    }

    if (
      !authoritativeNextDate ||
      authoritativeNextDate <= getDayBounds(renewal.dueDate).end
    ) {
      continue;
    }

    result.reviewed += 1;

    try {
      const outcome = await settleRenewal({
        renewalId: renewal.id,
        settledAt: new Date(),
        source:
          "advanced-service-date",
        nextDueDate:
          authoritativeNextDate,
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
