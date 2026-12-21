"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { requireAdmin } from "@/lib/auth";
import {
  financialSummaryFingerprint,
  getMonthlyFinancials,
  latestClosingQuery,
  parseFinancialPeriod,
} from "@/lib/monthly-financials";
import { prisma } from "@/lib/prisma";

export type MonthCloseActionState = {
  ok: boolean;
  message: string;
};

function text(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

async function recordMonthEvent(
  action: "FINANCIAL_MONTH_CLOSED" | "FINANCIAL_MONTH_REOPENED",
  formData: FormData,
): Promise<MonthCloseActionState> {
  const user = await requireAdmin();
  const parsed = parseFinancialPeriod(text(formData, "period"));

  if (!parsed) {
    return { ok: false, message: "El periodo seleccionado no es válido." };
  }

  const { period } = parsed;
  const closing = action === "FINANCIAL_MONTH_CLOSED";
  const summary = closing ? (await getMonthlyFinancials(parsed.year, parsed.month)).summary : null;
  if (summary && text(formData, "fingerprint") !== financialSummaryFingerprint(summary)) {
    revalidatePath("/ventas");
    return { ok: false, message: "Los montos cambiaron. Revisa las cifras actualizadas antes de cerrar." };
  }

  const saved = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('monthly-close'), hashtext(${period}))`;
    const previous = await tx.activityLog.findFirst({
      ...latestClosingQuery(period),
      select: { id: true, action: true },
    });
    if ((previous?.id ?? "") !== text(formData, "eventId")) return false;
    if (!closing && previous?.action !== "FINANCIAL_MONTH_CLOSED") return false;

    const now = new Date();
    await tx.activityLog.create({
      data: {
        userId: user.id, action, entityType: "FinancialMonth", entityId: period,
        description: `Cierre financiero de ${period} ${closing ? "registrado" : "reabierto"} por ${user.name}.`,
        metadata: json(closing
          ? { summary, closedAt: now.toISOString(), closedBy: user.name }
          : { reopenedAt: now.toISOString(), reopenedBy: user.name }),
      },
    });
    return true;
  });

  revalidatePath("/");
  revalidatePath("/ventas");

  if (!saved) return { ok: false, message: "Otro usuario modificó este período. Revisa el estado actualizado." };
  return { ok: true, message: closing ? "Cierre guardado." : "Mes reabierto." };
}

export async function closeFinancialMonth(
  _previousState: MonthCloseActionState,
  formData: FormData,
): Promise<MonthCloseActionState> {
  return recordMonthEvent("FINANCIAL_MONTH_CLOSED", formData);
}

export async function reopenFinancialMonth(
  _previousState: MonthCloseActionState,
  formData: FormData,
): Promise<MonthCloseActionState> {
  return recordMonthEvent("FINANCIAL_MONTH_REOPENED", formData);
}
