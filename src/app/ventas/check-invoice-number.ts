import type { Prisma } from "@/generated/prisma/client";

// Ventas and Pagos store invoices in different tables but share the same folios.
export async function checkInvoiceNumber(tx: Prisma.TransactionClient, invoiceNumber: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('vialoop-invoice'), hashtext(${invoiceNumber}))`;
  const saleInvoice = await tx.salePaymentInvoice.findUnique({
    where: { invoiceNumber },
    select: { id: true },
  });
  const paymentInvoice = await tx.paymentInvoice.findUnique({
    where: { invoiceNumber },
    select: { id: true },
  });
  if (saleInvoice || paymentInvoice) throw new Error("Ese número de factura ya está registrado.");
}
