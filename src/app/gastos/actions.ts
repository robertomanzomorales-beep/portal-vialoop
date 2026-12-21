"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { requireUser } from "@/lib/auth";
import {
  getNextExpenseDueDate,
  isExpenseCategory,
  isExpenseFrequency,
  isExpenseTaxTreatment,
  parseExpenseMetadata,
  type ExpenseMetadata,
} from "@/lib/expense";
import { prisma } from "@/lib/prisma";

export type ExpenseActionState = {
  ok: boolean;
  message: string;
  savedId?: string;
  deletedId?: string;
};

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function text(formData: FormData, field: string) {
  const value = formData.get(field);
  return typeof value === "string" ? value.trim() : "";
}

function dateKey(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : "";
}

function amount(value: string) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

function refreshExpenses() {
  revalidatePath("/");
  revalidatePath("/gastos");
  revalidatePath("/ventas");
}

function staleExpense() {
  refreshExpenses();
  return { ok: false, message: "El gasto cambió. Cierra esta ventana y vuelve a abrirlo para ver el estado actual." };
}

export async function saveExpense(
  _previousState: ExpenseActionState,
  formData: FormData,
): Promise<ExpenseActionState> {
  const user = await requireUser();
  const id = text(formData, "id");
  const concept = text(formData, "concept");
  const expenseAmount = amount(text(formData, "amount"));
  const category = text(formData, "category");
  const taxTreatment = text(formData, "taxTreatment");
  const frequency = text(formData, "frequency");
  const nextDueDate = dateKey(text(formData, "nextDueDate"));
  const notes = text(formData, "notes");

  if (
    !concept ||
    expenseAmount <= 0 ||
    !nextDueDate ||
    !isExpenseCategory(category) ||
    !isExpenseTaxTreatment(taxTreatment) ||
    !isExpenseFrequency(frequency)
  ) {
    return {
      ok: false,
      message: "Completa el concepto, monto, categoría, tratamiento de IVA, frecuencia y próximo vencimiento.",
    };
  }

  const existing = id
    ? await prisma.activityLog.findFirst({
        where: { id, entityType: "Expense" },
        select: { id: true, metadata: true },
      })
    : null;
  const previous = existing ? parseExpenseMetadata(existing.metadata) : null;

  if (id && !previous) {
    return { ok: false, message: "El gasto ya no existe." };
  }
  if (previous && text(formData, "version") !== previous.updatedAt) return staleExpense();

  const metadata: ExpenseMetadata = {
    concept,
    amount: expenseAmount,
    category,
    taxTreatment,
    frequency,
    nextDueDate,
    active: previous?.active !== false || frequency !== "ONE_TIME",
    notes,
    lastPaidAt: previous?.lastPaidAt ?? "",
    payments: previous?.payments ?? [],
    updatedAt: new Date().toISOString(),
  };

  let savedId = id;
  if (existing) {
    const saved = await prisma.activityLog.updateMany({
      where: { id, metadata: { equals: json(existing.metadata) } },
      data: {
        userId: user.id,
        action: "EXPENSE_UPDATED",
        entityId: concept,
        description: `${concept} actualizado.`,
        metadata: json(metadata),
      },
    });
    if (!saved.count) return staleExpense();
  } else {
    const saved = await prisma.activityLog.create({
      data: {
        userId: user.id,
        action: "EXPENSE_CREATED",
        entityType: "Expense",
        entityId: concept,
        description: `${concept} agregado al control de gastos.`,
        metadata: json(metadata),
      },
    });
    savedId = saved.id;
  }

  refreshExpenses();

  return {
    ok: true,
    message: `${concept} ${existing ? "actualizado" : "registrado"} correctamente.`,
    savedId,
  };
}

export async function markExpensePaid(
  id: string,
  paidAtValue: string,
  version: string,
): Promise<ExpenseActionState> {
  const user = await requireUser();
  const existing = await prisma.activityLog.findFirst({
    where: { id, entityType: "Expense" },
    select: { id: true, metadata: true },
  });
  const expense = existing ? parseExpenseMetadata(existing.metadata) : null;

  if (!existing || !expense) {
    return { ok: false, message: "El gasto ya no existe." };
  }

  if (!expense.active || version !== expense.updatedAt) return staleExpense();
  const paidAt = dateKey(paidAtValue);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  if (!paidAt || paidAt > today) {
    return { ok: false, message: "La fecha real de pago no es válida." };
  }
  const recurring = expense.frequency !== "ONE_TIME";
  if (recurring && !dateKey(expense.nextDueDate)) {
    return { ok: false, message: "Edita el gasto para indicar un vencimiento válido antes de registrar el pago." };
  }
  const metadata: ExpenseMetadata = {
    ...expense,
    active: recurring,
    lastPaidAt: paidAt,
    nextDueDate: recurring
      ? getNextExpenseDueDate(expense.nextDueDate, expense.frequency)
      : expense.nextDueDate,
    payments: [
      { id: randomUUID(), paidAt, amount: expense.amount },
      ...expense.payments,
    ].slice(0, 100),
    updatedAt: new Date().toISOString(),
  };

  const saved = await prisma.activityLog.updateMany({
    where: { id, metadata: { equals: json(existing.metadata) } },
    data: {
      userId: user.id,
      action: "EXPENSE_PAID",
      description: `${expense.concept} marcado como pagado.`,
      metadata: json(metadata),
    },
  });

  if (!saved.count) return staleExpense();
  refreshExpenses();

  return {
    ok: true,
    message: recurring
      ? `${expense.concept} pagado. Próximo vencimiento el ${metadata.nextDueDate.split("-").reverse().join("-")}.`
      : `${expense.concept} pagado y cerrado.`,
    savedId: id,
  };
}

export async function deleteExpense(id: string, version: string): Promise<ExpenseActionState> {
  await requireUser();
  const existing = await prisma.activityLog.findFirst({
    where: { id, entityType: "Expense" },
    select: { metadata: true },
  });
  if (!existing || parseExpenseMetadata(existing.metadata)?.updatedAt !== version) return staleExpense();
  const deleted = await prisma.activityLog.deleteMany({
    where: { id, entityType: "Expense", metadata: { equals: json(existing.metadata) } },
  });

  if (deleted.count !== 1) {
    return { ok: false, message: "El gasto ya no existe." };
  }

  refreshExpenses();

  return {
    ok: true,
    message: "Gasto eliminado correctamente.",
    deletedId: id,
  };
}
