"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import {
  expenseCategories,
  expenseFrequencies,
  expenseTaxTreatments,
  getExpenseCategoryLabel,
  getExpenseFrequencyLabel,
  getExpenseTaxTreatmentLabel,
  type ExpenseMetadata,
} from "@/lib/expense";
import {
  deleteExpense,
  markExpensePaid,
  saveExpense,
  type ExpenseActionState,
} from "./actions";
import styles from "./gastos.module.css";

export type ExpenseRecord = {
  id: string;
  createdAt: string;
  metadata: ExpenseMetadata;
};

type Operation =
  | { kind: "edit"; expense: ExpenseRecord | null }
  | { kind: "pay" | "delete"; expense: ExpenseRecord };

function normalize(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function currency(value: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(value);
}

function date(value: string) {
  if (!Number.isFinite(Date.parse(`${value}T12:00:00.000Z`))) return "Sin fecha";
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00.000Z`));
}

export default function ExpenseManager({
  expenses,
  today,
  nextThirtyDays,
}: {
  expenses: ExpenseRecord[];
  today: string;
  nextThirtyDays: string;
}) {
  const [operation, setOperation] = useState<Operation | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [feedback, setFeedback] = useState<ExpenseActionState | null>(null);
  const [pending, startTransition] = useTransition();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("ALL");
  const [status, setStatus] = useState("all");
  const editing = operation?.expense;
  const search = normalize(query.trim());
  const filtered = expenses.filter(({ metadata: item }) => {
    if (category !== "ALL" && item.category !== category) return false;
    if (status === "completed" && item.active) return false;
    if (status === "active" && !item.active) return false;
    if (status === "overdue" && !(item.active && item.nextDueDate && item.nextDueDate < today)) return false;
    if (status === "upcoming" && !(item.active && item.nextDueDate >= today && item.nextDueDate <= nextThirtyDays)) return false;
    return !search || normalize(`${item.concept} ${item.notes}`).includes(search);
  });

  function clearFilters() {
    setQuery("");
    setCategory("ALL");
    setStatus("all");
  }

  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    modal.showModal();
    return () => modal.close();
  }, [operation]);

  useEffect(() => {
    function revealExpense() {
      if (!window.location.hash.startsWith("#gasto-")) return;
      clearFilters();
      requestAnimationFrame(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "center" }));
    }
    window.addEventListener("hashchange", revealExpense);
    return () => window.removeEventListener("hashchange", revealExpense);
  }, []);

  function open(next: Operation) {
    setFeedback(null);
    setOperation(next);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!operation || pending) return;
    const data = new FormData(event.currentTarget);
    setFeedback(null);
    startTransition(async () => {
      try {
        let result: ExpenseActionState;
        if (operation.kind === "edit") {
          result = await saveExpense({ ok: false, message: "" }, data);
        } else {
          const { id, metadata } = operation.expense;
          result = operation.kind === "pay"
            ? await markExpensePaid(id, String(data.get("paidAt")), metadata.updatedAt)
            : await deleteExpense(id, metadata.updatedAt);
        }
        setFeedback(result);
        if (result.ok) {
          if (operation.kind === "edit") clearFilters();
          setOperation(null);
          requestAnimationFrame(() => document.getElementById("expense-feedback")?.scrollIntoView({ block: "nearest" }));
        }
      } catch {
        setFeedback({ ok: false, message: "Se perdió la conexión. Confirma el estado del gasto antes de repetir la operación." });
      }
    });
  }

  const hasFilters = query || status !== "all" || category !== "ALL";
  const message = feedback && (
    <p id="expense-feedback" role={feedback.ok ? "status" : "alert"} className={feedback.ok ? styles.feedbackSuccess : styles.feedbackError}>
      {feedback.message}
    </p>
  );

  return (
    <section className={styles.manager}>
      <div className={styles.managerHeader}>
        <h2>Compromisos y vencimientos</h2>
        <button className={styles.primaryButton} onClick={() => open({ kind: "edit", expense: null })} type="button">
          Registrar gasto
        </button>
      </div>

      {operation && (
        <dialog
          className={styles.dialog}
          ref={dialog}
          aria-labelledby="expense-title"
          onCancel={(event) => pending ? event.preventDefault() : setOperation(null)}
        >
          <form onSubmit={submit}>
            <fieldset className={styles.editor} disabled={pending}>
              <h2 id="expense-title">
                {operation.kind === "pay" ? "Confirmar pago del gasto" : operation.kind === "delete" ? "Eliminar gasto" : editing ? "Editar gasto" : "Nuevo gasto"}
              </h2>
              {operation.kind === "edit" ? (
                <>
                  <input name="id" type="hidden" value={editing?.id ?? ""} />
                  <input name="version" type="hidden" value={editing?.metadata.updatedAt ?? ""} />

                  <label>
                    <span>Concepto *</span>
                    <input defaultValue={editing?.metadata.concept} name="concept" required />
                  </label>
                  <label>
                    <span>Monto *</span>
                    <input defaultValue={editing?.metadata.amount} min="1" name="amount" required type="number" />
                  </label>
                  <label>
                    <span>Categoría *</span>
                    <select defaultValue={editing?.metadata.category ?? "VIALOOP"} name="category">
                      {expenseCategories.map((item) => (
                        <option key={item} value={item}>{getExpenseCategoryLabel(item)}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Tratamiento de IVA *</span>
                    <select
                      defaultValue={editing?.metadata.taxTreatment ?? "TAXABLE"}
                      name="taxTreatment"
                    >
                      {expenseTaxTreatments.map((item) => (
                        <option key={item} value={item}>
                          {getExpenseTaxTreatmentLabel(item)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Frecuencia *</span>
                    <select defaultValue={editing?.metadata.frequency ?? "MONTHLY"} name="frequency">
                      {expenseFrequencies.map((item) => (
                        <option key={item} value={item}>{getExpenseFrequencyLabel(item)}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Próximo vencimiento *</span>
                    <input defaultValue={editing?.metadata.nextDueDate ?? today} name="nextDueDate" required type="date" />
                  </label>
                  <label className={styles.wideField}>
                    <span>Notas</span>
                    <textarea defaultValue={editing?.metadata.notes} name="notes" rows={3} />
                  </label>
                </>
              ) : (
                <>
                  <p>{operation.expense.metadata.concept} · {currency(operation.expense.metadata.amount)}</p>
                  {operation.kind === "pay" ? (
                    <>
                      <label className={styles.wideField}>
                        <span>Fecha real del pago</span>
                        <input defaultValue={today} max={today} name="paidAt" required type="date" />
                      </label>
                      <p>La fecha define el mes del pago y del crédito fiscal, si corresponde.</p>
                    </>
                  ) : (
                    <p>Se eliminará el gasto con todos sus pagos. Esto puede cambiar las cifras de meses anteriores.</p>
                  )}
                </>
              )}
              {message}
              <div className={styles.editorActions}>
                <button className={styles.secondaryButton} onClick={() => setOperation(null)} type="button">Cancelar</button>
                <button className={operation.kind === "delete" ? styles.dangerButton : styles.primaryButton} type="submit">
                  {pending ? "Procesando…" : operation.kind === "pay" ? "Confirmar pago" : operation.kind === "delete" ? "Eliminar gasto" : editing ? "Guardar cambios" : "Registrar gasto"}
                </button>
              </div>
            </fieldset>
          </form>
        </dialog>
      )}

      <div className={styles.filters}>
        <input
          aria-label="Buscar gastos"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar concepto o nota"
          type="search"
          value={query}
        />
        <select
          aria-label="Filtrar por categoría"
          onChange={(event) => setCategory(event.target.value)}
          value={category}
        >
          <option value="ALL">Todas las categorías</option>
          <option value="VIALOOP">Vialoop</option>
          <option value="HOME">Casa</option>
        </select>
        <select aria-label="Filtrar por vencimiento" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="all">Todos los gastos</option>
          <option value="active">Activos</option>
          <option value="overdue">Vencidos</option>
          <option value="upcoming">Próximos 30 días</option>
          <option value="completed">Completados</option>
        </select>
        {hasFilters && <button className={styles.textButton} onClick={clearFilters} type="button">Limpiar filtros</button>}
        <span aria-live="polite">{filtered.length} {filtered.length === 1 ? "resultado" : "resultados"}</span>
      </div>
      {!operation && feedback?.ok && message}

      <div className={styles.expenseList}>
        {filtered.length === 0 ? (
          <div className={styles.emptyState}>
            <strong>No hay gastos para mostrar</strong>
            <span>Registra el primer compromiso o ajusta los filtros.</span>
          </div>
        ) : filtered.map((expense) => {
          const overdue = expense.metadata.active && expense.metadata.nextDueDate && expense.metadata.nextDueDate < today;
          return (
            <article id={`gasto-${expense.id}`} key={expense.id}>
              <div className={styles.expenseIdentity}>
                <span>{getExpenseCategoryLabel(expense.metadata.category)}</span>
                <strong>{expense.metadata.concept}</strong>
                <small>{getExpenseFrequencyLabel(expense.metadata.frequency)}</small>
              </div>
              <div className={styles.expenseAmount}>
                <strong>{currency(expense.metadata.amount)}</strong>
                <small>{getExpenseTaxTreatmentLabel(expense.metadata.taxTreatment)}</small>
              </div>
              <div className={`${styles.expenseDue} ${overdue ? styles.expenseOverdue : ""}`}>
                <span>{overdue ? "Vencido" : expense.metadata.active ? "Próximo pago" : "Estado"}</span>
                <strong>{expense.metadata.active ? date(expense.metadata.nextDueDate) : "Completado"}</strong>
                {expense.metadata.lastPaidAt && <small>Último pago · {date(expense.metadata.lastPaidAt)}</small>}
              </div>
              <div className={styles.expenseActions}>
                {expense.metadata.active ? (
                  <button
                    className={styles.secondaryButton}
                    onClick={() => open({ kind: "pay", expense })}
                    type="button"
                  >
                    Marcar pagado
                  </button>
                ) : null}
                <button className={styles.textButton} onClick={() => open({ kind: "edit", expense })} type="button">Editar</button>
                <button className={styles.dangerButton} onClick={() => open({ kind: "delete", expense })} type="button">Eliminar</button>

              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
