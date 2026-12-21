"use client";

import { useState, useTransition, type FormEvent } from "react";
import { updateMonthlyGoal } from "./actions";
import styles from "./ventas.module.css";

export default function MonthlyGoalForm({ period, goal }: { period: string; goal: number }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setResult(null);
    start(async () => {
      try {
        setResult(await updateMonthlyGoal(data));
      } catch {
        setResult({ ok: false, message: "No se pudo confirmar la meta. Actualiza el mes para verificarla." });
      }
    });
  }

  return (
    <form className={styles.periodForm} onSubmit={save}>
      <input name="period" type="hidden" value={period} />
      <label>
        <span>Meta neta</span>
        <input
          defaultValue={goal} min="1" max="2147483647" name="goal" required step="1" type="number"
          disabled={pending} onChange={() => setResult(null)}
        />
      </label>
      <button type="submit" disabled={pending} aria-live="polite">
        {pending ? "Guardando…" : result?.ok ? result.message : "Guardar meta"}
      </button>
      {result && !result.ok && <span className={styles.formError} role="alert">{result.message}</span>}
    </form>
  );
}
