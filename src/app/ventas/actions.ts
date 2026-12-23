"use server";

import { revalidatePath } from "next/cache";
import { saleQuotation } from "@/lib/quotation-sales";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getSalesGoalKey } from "@/lib/sales-goal";
import { grossFromNet, parseFinancialPeriod } from "@/lib/monthly-financials";
import { linkedSaleDocuments } from "@/app/pagos/linked-sales";
import { pendingChargeWhere } from "./invoice-summary";

type SaleActionState = {
  ok: boolean;
  message: string;
  savedPeriod?: string;
};

function getText(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value.trim() : "";
}

function parseDateOnly(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

function parseAmount(value: string) {
  if (!/^\d+$/.test(value)) return 0;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount <= 9_999_999_999 ? amount : 0;
}

export async function saveSale(
  _previousState: SaleActionState,
  formData: FormData,
): Promise<SaleActionState> {
  await requireUser();

  const saleId = getText(formData, "saleId");
  const clientId = getText(formData, "clientId");
  const service = getText(formData, "service");
  const saleDate = parseDateOnly(getText(formData, "saleDate"));
  const netAmount = parseAmount(getText(formData, "netAmount"));
  const notes = getText(formData, "notes");

  if (!clientId || !service || !saleDate || netAmount <= 0) {
    return {
      ok: false,
      message:
        "Completa el cliente, el servicio, la fecha y un monto neto mayor que cero.",
    };
  }

  const savedPeriod = saleDate.toISOString().slice(0, 7);
  if (!parseFinancialPeriod(savedPeriod)) {
    return { ok: false, message: "La fecha debe estar entre 2020 y 2100 para aparecer en el historial." };
  }

  const clientExists = await prisma.client.findUnique({
    where: {
      id: clientId,
    },
    select: {
      id: true,
    },
  });

  if (!clientExists) {
    return {
      ok: false,
      message: "El cliente seleccionado ya no existe.",
    };
  }

  if (saleId) {
    const error = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} FOR UPDATE`;
      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        select: {
          status: true, clientId: true, netAmount: true, saleDate: true,
          payments: { select: { id: true, amount: true, reference: true } },
        },
      });
      if (!sale) return "La venta que intentas editar ya no existe.";
      if (sale.status === "CANCELLED") return "Una venta anulada no puede modificarse.";
      const amountChanged = Number(sale.netAmount) !== netAmount;
      if (amountChanged || sale.clientId !== clientId || saleDate.getTime() !== sale.saleDate.getTime()) {
        const salePaymentIds = sale.payments.filter(row => row.reference?.startsWith("payment:")).map(row => row.id);
        const linked = await linkedSaleDocuments(tx, { salePaymentIds });
        if (linked.size) return "Esta venta tiene un pago vinculado. Conserva el cliente, la fecha y el monto original.";
      }
      const link = await saleQuotation(tx, saleId);
      if (link && (link.quotation.clientId !== clientId || link.quotation.netAmount !== netAmount)) {
        return "El cliente y el monto provienen de la cotización aceptada. Para modificar esas condiciones, anula la venta sin abonos y duplica la cotización.";
      }
      const paid = sale.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
      if (amountChanged && paid > grossFromNet(netAmount)) {
        return "El nuevo total de la venta no puede ser inferior a los pagos ya registrados.";
      }
      const marker = link && `[quotation:${link.id}]`;
      const updated = await tx.sale.updateMany({
        where: {
          id: saleId,
          status: "ACTIVE",
          manualCharges: { none: pendingChargeWhere },
          OR: [
            { clientId },
            { payments: { none: {} }, manualCharges: { none: {} } },
          ],
        },
        data: {
          clientId,
          service,
          saleDate,
          netAmount,
          notes: marker && !notes.includes(marker) ? [notes, marker].filter(Boolean).join("\n") : notes || null,
        },
      });
      if (!updated.count) return "Resuelve los cobros abiertos antes de editar. Una venta con abonos o cobros debe conservar su cliente.";
      return null;
    });
    if (error) return { ok: false, message: error };
  } else {
    await prisma.sale.create({
      data: {
        clientId,
        service,
        saleDate,
        netAmount,
        notes: notes || null,
      },
    });
  }

  revalidatePath("/");
  revalidatePath("/ventas");
  revalidatePath("/clientes", "layout");
  revalidatePath("/cobros");
  revalidatePath("/cotizaciones");

  return {
    ok: true,
    savedPeriod,
    message: saleId
      ? "Venta actualizada correctamente."
      : "Venta registrada correctamente.",
  };
}

export async function cancelSale(formData: FormData): Promise<SaleActionState> {
  await requireUser();
  const saleId = getText(formData, "saleId");
  if (!saleId) return { ok: false, message: "Selecciona la venta que deseas anular." };

  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} FOR UPDATE`;
    const link = await saleQuotation(tx, saleId);
    if (link) {
      const activeOrder = await tx.payment.findFirst({
        where: { ...link.chargeWhere, flowOrders: { some: { status: { in: ["PAID", "PENDING", "ERROR"] } } } },
        select: { id: true },
      });
      if (activeOrder) return { ok: false, message: "Verifica la orden Flow de la cotización en Pagos y hosting antes de anular la venta." };
    }
    const closed = await tx.sale.updateMany({
      where: {
        id: saleId, status: "ACTIVE", payments: { none: {} },
        manualCharges: { none: pendingChargeWhere },
      },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    if (!closed.count) return { ok: false, message: "Revisa los abonos y cobros activos de la venta antes de anularla." };
    if (link) {
      await tx.payment.updateMany({ where: link.chargeWhere, data: { status: "CANCELLED" } });
      await tx.activityLog.update({
        where: { id: link.id },
        data: {
          action: "QUOTATION_SALE_CANCELLED",
          description: `Venta anulada para ${link.quotation.number}.`,
          metadata: { ...link.quotation, paymentStatus: "CANCELLED", flowPaymentUrl: undefined },
        },
      });
    }
    return { ok: true, message: "Venta anulada." };
  });
  revalidatePath("/");
  revalidatePath("/ventas");
  revalidatePath("/pagos");
  revalidatePath("/cotizaciones");
  revalidatePath("/clientes", "layout");
  return result;
}

export async function deleteSale(
  _previousState: SaleActionState,
  formData: FormData,
): Promise<SaleActionState> {
  await requireUser();

  const saleId = getText(formData, "saleId");

  if (!saleId) {
    return {
      ok: false,
      message: "No se pudo identificar la venta que deseas eliminar.",
    };
  }

  const sale = await prisma.sale.findUnique({
    where: {
      id: saleId,
    },
    select: {
      id: true,
      number: true,
    },
  });

  if (!sale) {
    return {
      ok: false,
      message: "La venta que intentas eliminar ya no existe.",
    };
  }

  try {
    const deleted = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${sale.id} FOR UPDATE`;
      if (await saleQuotation(tx, sale.id)) return null;
      return tx.sale.deleteMany({
        where: {
          id: sale.id,
          payments: {
            none: {
              OR: [
                { reference: { startsWith: "payment:" } },
                { invoice: { isNot: null } },
                { receipt: { isNot: null } },
              ],
            },
          },
          manualCharges: { none: {} },
        },
      });
    });
    if (!deleted) return {
      ok: false,
      message: "Esta venta pertenece a una cotización. Puedes anularla desde el historial si aún no tiene abonos.",
    };
    if (!deleted.count) {
      return {
        ok: false,
        message: "Esta venta tiene cobros o pagos vinculados. Se conserva su historial.",
      };
    }
  } catch (error) {
    console.error(`No se pudo eliminar la venta N.º ${sale.number}.`, error);

    return {
      ok: false,
      message:
        "No fue posible eliminar la venta. Actualiza la página e inténtalo nuevamente.",
    };
  }

  revalidatePath("/");
  revalidatePath("/ventas");

  return {
    ok: true,
    message: `Venta N.º ${sale.number} eliminada correctamente.`,
  };
}

export async function updateMonthlyGoal(formData: FormData): Promise<SaleActionState> {
  await requireUser();
  const period = getText(formData, "period");
  const amount = parseAmount(getText(formData, "goal"));
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match || Number(match[1]) < 2020 || Number(match[1]) > 2100 || Number(match[2]) < 1 || Number(match[2]) > 12) {
    return { ok: false, message: "El periodo seleccionado no es válido." };
  }

  if (amount <= 0 || amount > 2_147_483_647) {
    return { ok: false, message: "Ingresa un monto entre $1 y $2.147.483.647." };
  }

  const key = getSalesGoalKey(Number(match[1]), Number(match[2]));
  await prisma.counter.upsert({
    where: { key },
    update: { nextValue: amount },
    create: { key, nextValue: amount },
  });
  revalidatePath("/");
  revalidatePath("/ventas");
  return { ok: true, message: "Meta guardada" };
}
