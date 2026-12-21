import "server-only";

import { Prisma, type EmailDeliveryStatus } from "@/generated/prisma/client";

type Link = {
  paymentId: string;
  salePaymentId: string | null;
  saleId: string;
  number: number;
  period: string;
  paymentReceipt: number | null;
  paymentInvoice: string | null;
  saleReceipt: number | null;
  saleReceiptStatus: EmailDeliveryStatus | null;
  saleInvoice: string | null;
  saleInvoiceStatus: EmailDeliveryStatus | null;
};

// Solo una referencia explícita identifica el abono. Un cobro de cotización
// puede agrupar varias transferencias del mismo cliente por el mismo valor.
export async function linkedSaleDocuments(
  db: Prisma.TransactionClient,
  scope: { paymentIds: string[] } | { salePaymentIds: string[] },
) {
  const byPayment = "paymentIds" in scope;
  const ids = byPayment ? scope.paymentIds : scope.salePaymentIds;
  const links = new Map<string, Link>();
  if (!ids.length) return links;
  const filter = byPayment
    ? Prisma.sql`p.id = ANY(${ids}::text[])`
    : Prisma.sql`a.id = ANY(${ids}::text[])`;
  const rows = await db.$queryRaw<Link[]>`
    SELECT p.id AS "paymentId", a.id AS "salePaymentId", s.id AS "saleId",
           s.number, to_char(s."saleDate", 'YYYY-MM') AS period,
           pr.number AS "paymentReceipt", pi."invoiceNumber" AS "paymentInvoice",
           ar.number AS "saleReceipt", ar."emailStatus" AS "saleReceiptStatus",
           ai."invoiceNumber" AS "saleInvoice", ai."emailStatus" AS "saleInvoiceStatus"
    FROM "Payment" p
    LEFT JOIN "SalePayment" a ON a.reference = 'payment:' || p.id
    JOIN "Sale" s ON s."clientId" = p."clientId" AND s.status = 'ACTIVE'
      AND s.id = COALESCE(a."saleId", CASE WHEN p.reference LIKE 'sale:%' THEN substr(p.reference, 6) END)
    LEFT JOIN "PaymentReceipt" pr ON pr."paymentId" = p.id
    LEFT JOIN "PaymentInvoice" pi ON pi."paymentId" = p.id
    LEFT JOIN "SalePaymentReceipt" ar ON ar."salePaymentId" = a.id
    LEFT JOIN "SalePaymentInvoice" ai ON ai."salePaymentId" = a.id
    WHERE ${filter} AND p.status = 'PAID' AND (p.notes IS NULL OR p.notes NOT LIKE '%[PRUEBA]%')
    ORDER BY s."saleDate" DESC, s.number DESC
  `;
  for (const row of rows) {
    const key = byPayment ? row.paymentId : row.salePaymentId;
    if (key && !links.has(key)) links.set(key, row);
  }
  return links;
}
