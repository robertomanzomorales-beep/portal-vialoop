import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { balanceFields, chargeBalances } from "@/app/cobros/balance";

type PaymentLink = { id: string; clientId: string; reference: string | null };
type QuotationBalance = {
  saleId: string;
  period: string;
  remaining: number;
  available: number;
  active: boolean;
};

// Older quotes may carry the link only in the sale notes. Resolve a batch at
// once so the dashboard, alerts and payment list agree on the actual balance.
export async function getQuotationBalances(
  db: Prisma.TransactionClient,
  payments: PaymentLink[],
  options: { lockSales?: boolean } = {},
) {
  const balances = new Map<string, QuotationBalance>();
  const candidates = payments.filter(row => row.reference?.startsWith("quotation:") || !row.reference);
  if (!candidates.length) return balances;
  const links = await db.$queryRaw<{ paymentId: string; saleId: string }[]>`
    SELECT p.id AS "paymentId", s.id AS "saleId"
    FROM "Payment" p
    JOIN "ActivityLog" q ON q."entityType" = 'Quotation'
      AND q.metadata->>'clientId' = p."clientId"
      AND (p.reference = 'quotation:' || q.id OR
           (COALESCE(p.reference, '') = '' AND q.metadata->>'flowPaymentId' = p.id))
    JOIN "Sale" s ON s."clientId" = p."clientId"
      AND (s.id = q.metadata->>'saleId' OR
           (COALESCE(q.metadata->>'saleId', '') = '' AND strpos(s.notes, '[quotation:' || q.id || ']') > 0))
    WHERE p.id = ANY(${candidates.map(row => row.id)}::text[])
    ORDER BY s."createdAt" DESC
  `;
  if (!links.length) return balances;
  const ids = links.map(row => row.saleId);
  if (options.lockSales) {
    await db.$queryRaw`SELECT id FROM "Sale" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
  }
  const sales = await db.sale.findMany({
    where: { id: { in: ids } },
    select: { id: true, saleDate: true, ...balanceFields },
  });
  const byId = new Map(sales.map(sale => [sale.id, sale]));
  for (const { saleId, paymentId } of links) {
    const sale = byId.get(saleId);
    if (!sale || balances.has(paymentId)) continue;
    const { remaining, available } = chargeBalances(sale);
    balances.set(paymentId, {
      saleId, period: sale.saleDate.toISOString().slice(0, 7),
      remaining, available, active: sale.status === "ACTIVE",
    });
  }
  return balances;
}
