"use client";

import { useEffect, useState } from "react";
import { findRenewalSalePayments } from "./actions";
import styles from "./renovaciones.module.css";

type Matches = Awaited<ReturnType<typeof findRenewalSalePayments>>;

export function useSaleMatch({
  renewalId, paymentId, amount, enabled,
}: {
  renewalId?: string | null;
  paymentId?: string;
  amount: number;
  enabled: boolean;
}) {
  const [choice, setChoice] = useState("");
  const [result, setResult] = useState<{ key: string; matches: Matches | null }>();
  const key = enabled && (renewalId || paymentId) && Number.isSafeInteger(amount) && amount > 0 && amount <= 9_999_999_999
    ? JSON.stringify([renewalId, paymentId, amount])
    : "";
  const current = key && result?.key === key ? result : null;
  const matches = current?.matches;
  const selected = matches?.find(item => item.id === choice);

  function reset() {
    setChoice("");
    setResult(undefined);
  }

  useEffect(() => {
    if (!key || current || (!paymentId && !renewalId)) return;
    const source = paymentId ? { paymentId } : { renewalId: renewalId! };
    let active = true;
    // Allow entry of an amount when an older renewal has no price.
    const timer = window.setTimeout(async () => {
      try {
        const rows = await findRenewalSalePayments(source, amount);
        if (active) setResult({ key, matches: rows });
      } catch {
        if (active) setResult({ key, matches: null });
      }
    }, 230);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, current, renewalId, paymentId, amount]);

  const control = key && (
    !current ? <p role="status">Buscando pagos en Ventas…</p>
    : !matches ? (
      <div className={styles.noticeMessage} role="alert">
        No pudimos comprobar los pagos anteriores.{" "}
        <button type="button" className={styles.viewButton} onClick={reset}>Reintentar</button>
      </div>
    ) : matches.length > 0 && (
      <div className={styles.paymentMatch}>
        <label className={styles.field}>
          <span>Hay pagos de este cliente por el mismo monto</span>
          <select required value={choice} onChange={event => setChoice(event.target.value)}>
            <option value="">Selecciona un pago existente o registra uno nuevo</option>
            {matches.map(match => <option key={match.id} value={match.id}>{match.label}</option>)}
            <option value="new">Es un pago nuevo</option>
          </select>
        </label>
        {selected && (
          <>
            <input name="salePaymentId" type="hidden" value={selected.id} />
            <input name="salePaymentVersion" type="hidden" value={selected.version} />
            <input name="paidAt" type="hidden" value={selected.date} />
            <small>{selected.detail} El ingreso se contará una sola vez.</small>
          </>
        )}
        {choice === "new" && (
          <>
            <input name="separatePayment" type="hidden" value="yes" />
            <small>Se sumará un ingreso adicional en Ventas y en caja.</small>
          </>
        )}
      </div>
    )
  );
  return {
    reset, control, linked: Boolean(selected),
    blocked: Boolean(key && (!matches || (matches.length && !selected && choice !== "new"))),
  };
}
