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
    invoiceNumber: invoice.invoiceNumber,
    recipientEmail: invoice.recipientEmail,
    fileName: invoice.fileName,
    emailStatus: invoice.emailStatus,
    sendAttempts: invoice.sendAttempts,
    totalAmount: Number(invoice.totalAmount),
    lastAttemptAt: invoice.lastAttemptAt?.toISOString() ?? null,
    lastError: invoice.lastError ?? "",
  };
}

export type SaleInvoiceSummary = ReturnType<typeof saleInvoiceSummary>;
export const SALE_INVOICE_ATTEMPT_WINDOW = 60_000;
export const MAX_INVOICE_BYTES = 4 * 1024 * 1024;
export const pendingChargeWhere = {
  status: { in: ["PENDING", "SENT", "ERROR"] },
  payment: null,
} satisfies Prisma.ManualChargeWhereInput;
