import type { QuotationMetadata } from "@/lib/quotation";

export { recipientAddress } from "@/lib/recipient-address";

export function deliveryInProgress(quotation: QuotationMetadata) {
  return quotation.emailStatus === "PENDING" && !quotation.lastError &&
    !!quotation.deliveryAttemptAt && Date.now() - Date.parse(quotation.deliveryAttemptAt) < 90_000;
}
