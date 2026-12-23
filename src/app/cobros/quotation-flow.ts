import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { getQuotationBalances } from "@/lib/quotation-balances";

// Use the same sale links as Pagos, including quotations linked via legacy notes.
export async function quotationFlowBySale(db: Prisma.TransactionClient) {
  const payments = await db.payment.findMany({
    where: {
      status: { in: ["PENDING", "OVERDUE"] },
      flowOrders: { some: { status: { in: ["PENDING", "ERROR", "PAID"] } } },
      AND: [
        { OR: [{ reference: { startsWith: "quotation:" } }, { reference: null }, { reference: "" }] },
        { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
      ],
    },
    select: { id: true, clientId: true, reference: true },
    orderBy: { createdAt: "asc" },
  });
  const balances = await getQuotationBalances(db, payments);
  const links = new Map<string, string>();
  for (const payment of payments) {
    const sale = balances.get(payment.id);
    if (sale?.active) links.set(sale.saleId, payment.id);
  }
  return links;
}
