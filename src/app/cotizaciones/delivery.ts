import type { QuotationMetadata } from "@/lib/quotation";

// Also accept a single contact pasted from a mail client, e.g. Name <name@example.cl>.
export function recipientAddress(value: string) {
  const input = value.trim();
  const match = input.match(/^([^<>\r\n,;]*)<([^<>\r\n]+)>$/);
  if (!match) return input;
  const label = match[1].trim();
  const address = match[2].trim();
  if (label.includes("@") && label.toLowerCase() !== address.toLowerCase()) return input;
  return address;
}

export function deliveryInProgress(quotation: QuotationMetadata) {
  return quotation.emailStatus === "PENDING" && !quotation.lastError &&
    !!quotation.deliveryAttemptAt && Date.now() - Date.parse(quotation.deliveryAttemptAt) < 90_000;
}
