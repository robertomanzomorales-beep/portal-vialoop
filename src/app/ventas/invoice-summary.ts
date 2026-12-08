import type { Prisma } from "@/generated/prisma/client";

export const saleInvoiceSummarySelect = {
  invoiceNumber: true,
  recipientEmail: true,
  fileName: true,
  totalAmount: true,
  emailStatus: true,
  sendAttempts: true,
  lastAttemptAt: true,
  lastError: true,
} satisfies Prisma.SalePaymentInvoiceSelect;

export function saleInvoiceSummary(
  invoice: Prisma.SalePaymentInvoiceGetPayload<{
    select: typeof saleInvoiceSummarySelect;
  }>,
) {
  return {
    ...invoice,
    totalAmount: Number(invoice.totalAmount),
    lastAttemptAt: invoice.lastAttemptAt?.toISOString() ?? null,
    lastError: invoice.lastError ?? "",
  };
}

export type SaleInvoiceSummary = ReturnType<typeof saleInvoiceSummary>;
export const SALE_INVOICE_ATTEMPT_WINDOW = 60_000;
