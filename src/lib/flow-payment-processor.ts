import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  getFlowPaymentStatus,
  parseFlowPaidAt,
  type FlowPaymentStatusResponse,
} from "@/lib/flow";
import { InvalidQuotationLink, lockQuotationPayment } from "@/lib/quotation-balances";
import { synchronizeQuotationPaymentToSale } from "@/lib/quotation-sales";

import { directPlanCharge, resolvePlanCycle } from "@/lib/subscription-charge";
import { lockRenewal, settleRenewalInTransaction } from "@/lib/renewal-lifecycle";

type LocalFlowOrderStatus =
  | "PENDING"
  | "PAID"
  | "REJECTED"
  | "CANCELLED"
  | "ERROR";

type TransactionOperation<T> = (
  transaction: Prisma.TransactionClient,
) => Promise<T>;

export type FlowSynchronizationResult = {
  paymentId: string;
  flowOrder: number;
  commerceOrder: string;
  state:
    | "paid"
    | "pending"
    | "rejected"
    | "cancelled";
  alreadyProcessed: boolean;
  confirmationId?: string | null;
};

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

function mapFlowStatus(
  status: 1 | 2 | 3 | 4,
): LocalFlowOrderStatus {
  const statuses: Record<
    1 | 2 | 3 | 4,
    LocalFlowOrderStatus
  > = {
    1: "PENDING",
    2: "PAID",
    3: "REJECTED",
    4: "CANCELLED",
  };

  return statuses[status];
}

function mapPublicState(
  status: 1 | 2 | 3 | 4,
): FlowSynchronizationResult["state"] {
  const states: Record<
    1 | 2 | 3 | 4,
    FlowSynchronizationResult["state"]
  > = {
    1: "pending",
    2: "paid",
    3: "rejected",
    4: "cancelled",
  };

  return states[status];
}

function toPrismaJson(
  value: unknown,
): Prisma.InputJsonValue {
  const serialized =
    JSON.stringify(value);

  if (
    serialized === undefined
  ) {
    return {};
  }

  return JSON.parse(
    serialized,
  ) as Prisma.InputJsonValue;
}

function isRetryableTransactionError(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2034") return true;
  // Prisma Pg wraps serialization errors from SELECT FOR UPDATE as P2010.
  const adapter = error.meta?.driverAdapterError as { cause?: { kind?: string } } | undefined;
  return error.code === "P2010" && (
    adapter?.cause?.kind === "TransactionWriteConflict" ||
    error.meta?.code === "40001" ||
    error.meta?.code === "40P01"
  );
}

async function runSerializableTransaction<T>(
  operation: TransactionOperation<T>,
): Promise<T> {
  let lastError: unknown = null;

  for (
    let attempt = 1;
    attempt <= 3;
    attempt += 1
  ) {
    try {
      return await prisma.$transaction(
        async (transaction) =>
          operation(transaction),
        {
          isolationLevel:
            Prisma
              .TransactionIsolationLevel
              .Serializable,
        },
      );
    } catch (error) {
      lastError = error;

      if (
        !isRetryableTransactionError(
          error,
        ) ||
        attempt === 3
      ) {
        throw error;
      }
    }
  }

  if (lastError instanceof Error) {
    throw lastError;
  }

  throw new Error(
    "No fue posible completar la transacción de Flow.",
  );
}

async function registerNonPaidStatus({
  localFlowOrderId,
  paymentId,
  clientId,
  flowStatus,
  previousStatus,
}: {
  localFlowOrderId: string;
  paymentId: string;
  clientId: string;
  flowStatus: FlowPaymentStatusResponse;
  previousStatus: string;
}) {
  const mappedStatus =
    mapFlowStatus(
      flowStatus.status,
    );

  return prisma.$transaction(
    async (transaction) => {
      const changed = await transaction.flowOrder.updateMany({
        where: {
          id: localFlowOrderId,
          status: { notIn: ["PAID", "CANCELLED"] },
        },
        data: {
          status: mappedStatus,
          rawResponse:
            toPrismaJson(
              flowStatus,
            ),
        },
      });

      if (!changed.count) {
        const current = await transaction.flowOrder.findUniqueOrThrow({
          where: { id: localFlowOrderId },
          select: { status: true },
        });
        return current.status === "PAID" ? "paid" as const : "cancelled" as const;
      }
      if (previousStatus !== mappedStatus) {
        await transaction.activityLog.create({
          data: {
            clientId,
            action:
              "FLOW_ORDER_STATUS_UPDATED",
            entityType:
              "FlowOrder",
            entityId:
              localFlowOrderId,
            description:
              `La orden Flow ${flowStatus.flowOrder} cambió al estado ${mappedStatus}.`,
            metadata:
              toPrismaJson({
                paymentId,
                flowOrder:
                  flowStatus.flowOrder,
                commerceOrder:
                  flowStatus.commerceOrder,
                flowStatus:
                  flowStatus.status,
                localStatus:
                  mappedStatus,
              }),
          },
        });
      }
      return mapPublicState(flowStatus.status);
    },
  );
}

export async function synchronizeFlowPayment(
  token: string,
): Promise<FlowSynchronizationResult> {
  const normalizedToken =
    token.trim();

  if (!normalizedToken) {
    throw new Error(
      "No se recibió el token de Flow.",
    );
  }

  const flowStatus =
    await getFlowPaymentStatus(
      normalizedToken,
    );

  const localFlowOrder =
    await prisma.flowOrder.findFirst({
      where: {
        OR: [
          {
            token:
              normalizedToken,
          },
          {
            flowOrder:
              flowStatus.flowOrder,
          },
          {
            commerceOrder:
              flowStatus.commerceOrder,
          },
        ],
      },
      include: {
        payment: true,
      },
    });

  if (!localFlowOrder) {
    throw new Error(
      `No se encontró la orden Flow ${flowStatus.flowOrder} en el portal.`,
    );
  }

  if (
    localFlowOrder.commerceOrder !== flowStatus.commerceOrder ||
    (localFlowOrder.flowOrder !== null && localFlowOrder.flowOrder !== flowStatus.flowOrder) ||
    (localFlowOrder.token && localFlowOrder.token !== normalizedToken)
  ) {
    throw new Error("La orden de Flow no coincide con el registro local.");
  }

  const flowAmount = flowStatus.amount;
  const localOrderAmount = Number(localFlowOrder.amount);
  const paymentAmount = Number(localFlowOrder.payment.amount);

  if (
    flowAmount !== localOrderAmount ||
    (flowAmount !== paymentAmount && localFlowOrder.status !== "CANCELLED" && localFlowOrder.status !== "PAID") ||
    flowStatus.currency !== "CLP" ||
    (flowStatus.status === 2 && flowStatus.paymentData?.amount != null && Number(flowStatus.paymentData.amount) !== flowAmount) ||
    (flowStatus.status === 2 && flowStatus.paymentData?.currency != null && flowStatus.paymentData.currency !== "CLP")
  ) {
    await prisma.flowOrder.updateMany({
      where: {
        id: localFlowOrder.id,
        status: { notIn: ["PAID", "CANCELLED"] },
      },
      data: {
        status: "ERROR",
        rawResponse:
          toPrismaJson(
            flowStatus,
          ),
      },
    });

    await prisma.activityLog.create({
      data: {
        clientId:
          localFlowOrder.payment
            .clientId,
        action:
          "FLOW_AMOUNT_MISMATCH",
        entityType:
          "FlowOrder",
        entityId:
          localFlowOrder.id,
        description:
          "El monto confirmado por Flow no coincide con el monto registrado en el portal.",
        metadata:
          toPrismaJson({
            paymentId:
              localFlowOrder.paymentId,
            flowOrder:
              flowStatus.flowOrder,
            flowAmount,
            localOrderAmount,
            paymentAmount,
          }),
      },
    });

    throw new Error(
      "El monto confirmado por Flow no coincide con el monto registrado en el portal.",
    );
  }

  if (
    flowStatus.status !== 2
  ) {
    const state = await registerNonPaidStatus({
      localFlowOrderId:
        localFlowOrder.id,
      paymentId:
        localFlowOrder.paymentId,
      clientId:
        localFlowOrder.payment
          .clientId,
      flowStatus,
      previousStatus:
        localFlowOrder.status,
    });

    return {
      paymentId:
        localFlowOrder.paymentId,
      flowOrder:
        flowStatus.flowOrder,
      commerceOrder:
        flowStatus.commerceOrder,
      state,
      alreadyProcessed: state === "paid",
    };
  }

  const paidAt = parseFlowPaidAt(flowStatus);

  const rawResponse =
    toPrismaJson(
      flowStatus,
    );

  const outcome =
    await runSerializableTransaction(
      async (transaction) => {
        const reference = localFlowOrder.payment.reference;
        const renewalId = reference?.startsWith("renewal:") ? reference.slice("renewal:".length) : null;
        if (renewalId) await lockRenewal(transaction, renewalId);
        const quotation = await lockQuotationPayment(transaction, localFlowOrder.payment);
        const resolvedReference = quotation ? `quotation:${quotation.id}` : reference;

        const currentFlowOrder =
          await transaction.flowOrder.findUnique({
            where: {
              id:
                localFlowOrder.id,
            },
            include: {
              payment: true,
            },
          });

        if (
          !currentFlowOrder
        ) {
          throw new Error(
            "La orden Flow dejó de existir durante la confirmación.",
          );
        }

        const payment = currentFlowOrder.payment;
        if (payment.clientId !== localFlowOrder.payment.clientId ||
            currentFlowOrder.paymentId !== localFlowOrder.paymentId || Number(currentFlowOrder.amount) !== flowAmount ||
            (payment.reference !== reference && payment.reference !== resolvedReference)) {
          throw new Error("El cobro cambió durante la verificación de Flow.");
        }

        // A transfer can close a link and reduce the balance while Flow still
        // hosts the original checkout. Keep the evidence separate from the ledger.
        const recorded = currentFlowOrder.status === "PAID";
        const latePayment = currentFlowOrder.status === "CANCELLED" || payment.status === "PAID";
        if (!recorded && latePayment) {
          await transaction.flowOrder.update({
            where: { id: currentFlowOrder.id },
            data: { status: "PAID", paidAt, rawResponse },
          });
          await transaction.activityLog.create({
            data: {
              clientId: payment.clientId, entityType: "FlowOrder", entityId: currentFlowOrder.id,
              action: "FLOW_PAYMENT_REVIEW",
              description: "Flow confirmó un pago después del cierre. Revisa la conciliación.",
              metadata: { paymentId: payment.id, flowOrder: flowStatus.flowOrder, amount: flowAmount },
            },
          });
          return { alreadyProcessed: true, confirmationId: null };
        }
        if (recorded) {
          if (quotation && payment.status === "PAID" && payment.method === "FLOW" &&
              Number(payment.amount) === flowAmount) {
            const result = await synchronizeQuotationPaymentToSale(
              transaction,
              {
                quotationId: quotation.id,
                paymentId:
                  payment.id,
                paidAt:
                  payment.paidAt ??
                  paidAt,
                amount: Number(
                  payment.amount,
                ),
                method:
                  payment.method ??
                  "FLOW",
              },
            );
            if (!result.synchronized) throw new InvalidQuotationLink();
          }

          return {
            alreadyProcessed:
              true,
            confirmationId: null,
          };
        }

        if (Number(payment.amount) !== flowAmount || (quotation?.balance && quotation.balance.available < flowAmount)) {
          throw new Error("El saldo del cobro cambió antes de confirmar el pago de Flow.");
        }

        if (
          payment.status ===
            "CANCELLED" ||
          payment.status ===
            "REFUNDED"
        ) {
          throw new Error(
            "Flow confirmó el pago, pero el cobro local se encuentra cancelado o reembolsado.",
          );
        }

        const standalone = !quotation && directPlanCharge(payment);
        const cycleId = standalone ? await resolvePlanCycle(transaction, payment) : renewalId;
        const paymentNotes =
          appendNote(
            payment.notes,
            [
              "Pago confirmado automáticamente por Flow.",
              `Fecha de confirmación: ${formatDate(
                paidAt,
              )}.`,
              `Orden Flow: ${flowStatus.flowOrder}.`,
              `Orden de comercio: ${flowStatus.commerceOrder}.`,
              flowStatus.paymentData
                ?.media
                ? `Medio informado por Flow: ${flowStatus.paymentData.media}.`
                : null,
              flowStatus.payer
                ? `Pagador informado: ${flowStatus.payer}.`
                : null,
            ]
              .filter(Boolean)
              .join("\n"),
          );

        await transaction.payment.update({
          where: {
            id:
              payment.id,
          },
          data: {
            status: "PAID",
            reference: cycleId ? `renewal:${cycleId}` : resolvedReference,
            amount:
              flowAmount,
            paidAt,
            method: "FLOW",
            notes:
              paymentNotes,
          },
        });

        if (quotation) {
          const result = await synchronizeQuotationPaymentToSale(
            transaction,
            {
              quotationId: quotation.id,
              paymentId:
                payment.id,
              paidAt,
              amount:
                flowAmount,
              method: "FLOW",
            },
          );
          if (!result.synchronized) throw new InvalidQuotationLink();
        }

        const renewal = cycleId && !payment.notes?.includes("[PRUEBA]")
          ? await settleRenewalInTransaction(transaction, {
              renewalId: cycleId,
              source: "paid-payment",
              paymentId: payment.id,
              paymentClientId: payment.clientId,
              paidAmount: flowAmount,
              settledAt: paidAt,
              confirmation: "automatic",
            })
          : null;

        await transaction.flowOrder.update({
          where: {
            id:
              currentFlowOrder.id,
          },
          data: {
            status: "PAID",
            paidAt,
            rawResponse,
          },
        });

        await transaction.activityLog.create({
          data: {
            clientId:
              payment.clientId,
            action:
              "FLOW_PAYMENT_CONFIRMED",
            entityType:
              "Payment",
            entityId:
              payment.id,
            description:
              `Pago confirmado automáticamente por Flow. Orden ${flowStatus.flowOrder}.`,
            metadata:
              toPrismaJson({
                flowOrderId:
                  currentFlowOrder.id,
                flowOrder:
                  flowStatus.flowOrder,
                commerceOrder:
                  flowStatus.commerceOrder,
                amount:
                  flowAmount,
                payer:
                  flowStatus.payer,
                paidAt:
                  paidAt.toISOString(),
              }),
          },
        });

        return {
          alreadyProcessed:
            false,
          confirmationId: renewal?.confirmationId ?? null,
        };
      },
    );

  return {
    paymentId:
      localFlowOrder.paymentId,
    flowOrder:
      flowStatus.flowOrder,
    commerceOrder:
      flowStatus.commerceOrder,
    state: "paid",
    alreadyProcessed: outcome.alreadyProcessed,
    confirmationId: outcome.confirmationId,
  };
}
