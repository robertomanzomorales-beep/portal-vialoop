"use server";

import { collectionFields, reviewOpenCharges } from "@/lib/payment-review";
import { getQuotationBalances } from "@/lib/quotation-balances";
import { requireUser } from "@/lib/auth";

import {
  revalidatePath,
} from "next/cache";

import {
  redirect,
} from "next/navigation";

import {
  prisma,
} from "@/lib/prisma";

import {
  createFlowPayment,
} from "@/lib/flow";

function getRequiredAppUrl() {
  const value =
    process.env.FLOW_APP_URL
      ?.trim()
      .replace(/\/+$/, "");

  if (!value) {
    throw new Error(
      "Falta configurar FLOW_APP_URL.",
    );
  }

  return value;
}

function isValidEmail(
  value: string,
) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
    value.trim(),
  );
}

function createCommerceOrder(
  paymentId: string,
) {
  const timestamp =
    Date.now().toString();

  const normalizedPaymentId =
    paymentId
      .replace(
        /[^a-zA-Z0-9]/g,
        "",
      )
      .slice(-18);

  return `PV-${normalizedPaymentId}-${timestamp}`;
}

function normalizeSubject(
  description: string,
) {
  const value =
    description.trim();

  if (value.length <= 100) {
    return value;
  }

  return `${value.slice(
    0,
    97,
  )}...`;
}

export async function createFlowOrderForPayment(
  paymentId: string,
) {
  await requireUser();
  const payment =
    await prisma.payment.findUnique({
      where: {
        id: paymentId,
      },

      include: {
        client: true,
        subscription: collectionFields.subscription,
        _count: collectionFields._count,

        flowOrders: {
          where: {
            status:
              "PENDING",
          },

          orderBy: {
            createdAt:
              "desc",
          },

          take: 1,
        },
      },
    });

  if (!payment || payment.notes?.includes("[PRUEBA]")) {
    throw new Error(
      "El cobro seleccionado no existe.",
    );
  }

  if (
    payment.status !==
      "PENDING" &&
    payment.status !==
      "OVERDUE"
  ) {
    throw new Error(
      "Solo se puede generar un enlace Flow para cobros pendientes o vencidos.",
    );
  }

  const review = await reviewOpenCharges([payment]);
  const duplicate = payment.reference?.startsWith("renewal:") && await prisma.payment.findFirst({
    where: {
      id: { not: payment.id }, clientId: payment.clientId, reference: payment.reference,
      status: { in: ["PENDING", "OVERDUE"] },
      OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
    },
    select: { id: true },
  });
  if (review.has(payment.id) || duplicate) {
    redirect(`/pagos?resultado=revisar-vigencia&cobro=${payment.id}#pago-${payment.id}`);
  }

  const linked = (await getQuotationBalances(prisma, [payment])).get(payment.id);
  const existingFlowOrder = payment.flowOrders[0];
  if (linked && (linked.available !== Number(payment.amount) || linked.remaining !== linked.available ||
      (existingFlowOrder && Number(existingFlowOrder.amount) !== linked.remaining))) {
    redirect(`/pagos?resultado=saldo-cotizacion&cobro=${payment.id}`);
  }

  if (
    existingFlowOrder
      ?.paymentUrl
  ) {
    redirect(
      `/pagos?resultado=flow-existente&cobro=${payment.id}`,
    );
  }

  const payerEmail =
    payment.client.email
      ?.trim() ?? "";

  if (
    !isValidEmail(
      payerEmail,
    )
  ) {
    redirect(
      `/pagos?resultado=flow-sin-correo&cobro=${payment.id}`,
    );
  }

  const amount =
    Math.round(
      Number(
        payment.amount,
      ),
    );

  if (
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    redirect(
      `/pagos?resultado=flow-sin-monto&cobro=${payment.id}`,
    );
  }

  const appUrl =
    getRequiredAppUrl();

  const commerceOrder =
    createCommerceOrder(
      payment.id,
    );

  const subject =
    normalizeSubject(
      payment.description,
    );

  let flowResult: Awaited<
    ReturnType<
      typeof createFlowPayment
    >
  >;

  try {
    flowResult =
      await createFlowPayment({
        commerceOrder,

        subject,

        amount,

        email:
          payerEmail,

        urlConfirmation:
          `${appUrl}/api/flow/confirmacion`,

        urlReturn:
          `${appUrl}/api/flow/retorno`,

        optional: {
          paymentId:
            payment.id,

          clientId:
            payment.clientId,

          reference:
            payment.reference,

          source:
            "portal-vialoop",
        },
      });
  } catch (error) {
    console.error(
      "No fue posible crear la orden Flow:",
      error,
    );

    await prisma.activityLog.create({
      data: {
        clientId:
          payment.clientId,

        action:
          "FLOW_ORDER_CREATE_ERROR",

        entityType:
          "Payment",

        entityId:
          payment.id,

        description:
          "No fue posible crear la orden de pago en Flow.",

        metadata: {
          message:
            error instanceof Error
              ? error.message
              : "Error desconocido.",
        },
      },
    });

    redirect(
      `/pagos?resultado=flow-error&cobro=${payment.id}`,
    );
  }

  // The external request may have raced a manual transfer. Only publish a
  // link after verifying the current balance under the same lock as Ventas.
  const created = await prisma.$transaction(async tx => {
    if (linked) {
      await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${linked.saleId} FOR UPDATE`;
      const balance = (await getQuotationBalances(tx, [payment])).get(payment.id);
      if (!balance || balance.saleId !== linked.saleId || balance.available !== amount || balance.remaining !== amount) return false;
    }
    await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`;
    const current = await tx.payment.findFirst({
      where: {
        id: payment.id, updatedAt: payment.updatedAt, amount: payment.amount,
        status: { in: ["PENDING", "OVERDUE"] },
        flowOrders: { none: { status: { in: ["PAID", "PENDING"] } } },
      },
      select: { id: true },
    });
    if (!current) return false;
    const flowOrder = await tx.flowOrder.create({
      data: {
        paymentId:
          payment.id,

        commerceOrder,

        flowOrder:
          flowResult.flowOrder,

        token:
          flowResult.token,

        paymentUrl:
          flowResult.url,

        status:
          "PENDING",

        amount,

        payerEmail,

        subject,

        rawResponse: {
          flowOrder:
            flowResult.flowOrder,

          token:
            flowResult.token,

          paymentUrl:
            flowResult.url,
        },
      },
    });

    await tx.activityLog.create({
      data: {
        clientId:
          payment.clientId,

        action:
          "FLOW_ORDER_CREATED",

        entityType:
          "FlowOrder",

        entityId:
          flowOrder.id,

        description:
          `Orden Flow ${flowResult.flowOrder} creada para el cobro ${payment.id}.`,

        metadata: {
          paymentId:
            payment.id,

          commerceOrder,

          flowOrder:
            flowResult.flowOrder,

          payerEmail,

          amount,
        },
      },
    });

    return true;
  });
  if (!created) redirect(`/pagos?resultado=cobro-modificado&cobro=${payment.id}`);
  revalidatePath("/cotizaciones");
  revalidatePath("/pagos");

  revalidatePath(
    `/clientes/${payment.clientId}`,
  );

  redirect(
    `/pagos?resultado=flow-creado&cobro=${payment.id}`,
  );
}