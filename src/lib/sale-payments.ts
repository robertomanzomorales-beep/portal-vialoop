import "server-only";

import type { PaymentMethod, Prisma } from "@/generated/prisma/client";

// Call while holding the sale lock. Separate transfers may have the same amount.
export async function duplicateOperation(
  tx: Prisma.TransactionClient,
  saleId: string,
  method: PaymentMethod,
  reference: string | null,
) {
  if (!reference?.trim()) return false;
  const existing = await tx.salePayment.findFirst({
    where: { saleId, method, reference: { equals: reference.trim(), mode: "insensitive" } },
    select: { id: true },
  });
  return Boolean(existing);
}
