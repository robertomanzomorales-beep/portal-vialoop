"use client";

import { useEffect, useState } from "react";
import { findRenewalSalePayments } from "./actions";
import styles from "./renovaciones.module.css";

type Preview = Awaited<ReturnType<typeof findRenewalSalePayments>>;

export function useSaleMatch({
  renewalId, renewalVersion, paymentId, amount, enabled,
}: {
  renewalId?: string | null;
  renewalVersion?: string;
  paymentId?: string;
  amount: number;
  enabled: boolean;
}) {
  const [choice, setChoice] = useState("");
  const [result, setResult] = useState<{ key: string; preview: Preview | null }>();
  const key = enabled && (renewalId || paymentId) && Number.isSafeInteger(amount) && amount > 0 && amount <= 9_999_999_999
    ? JSON.stringify([renewalId, renewalVersion, paymentId, amount])
    : "";
  const current = key && result?.key === key ? result : null;
  const matches = current?.preview?.matches;
  const cycle = current?.preview?.cycle;
  const changed = Boolean(cycle && renewalVersion && cycle.version !== renewalVersion);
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
        const preview = await findRenewalSalePayments(source, amount);
        if (active) setResult({ key, preview });
      } catch {
        if (active) setResult({ key, preview: null });
      }
    }, renewalVersion && renewalId ? 100 : 230);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, current, renewalId, renewalVersion, paymentId, amount]);

  const control = key && (
    !current ? <p className={styles.paymentHint} role="status">Buscando pagos en Ventas…</p>
    : changed ? (
      <p className={styles.noticeMessage} role="alert">
        La renovación cambió. Actualiza la ficha para ver los datos vigentes.
      </p>
    )
    : !matches ? (
      <div className={styles.noticeMessage} role="alert">
        No pudimos comprobar los pagos anteriores.{" "}
        <button type="button" className={styles.viewButton} onClick={reset}>Reintentar</button>
      </div>
    ) : matches.length > 0 && (
      <div className={styles.paymentMatch}>
        <label className={styles.field}>
          <span>Pagos del cliente por el mismo monto</span>
          <select required value={choice} onChange={event => setChoice(event.target.value)}>
            <option value="">Elige un pago o registra uno nuevo</option>
            {matches.map(match => <option key={match.id} value={match.id}>{match.label}</option>)}
            <option value="new">Registrar un pago nuevo</option>
          </select>
        </label>
        {selected && (
          <>
            <input name="salePaymentId" type="hidden" value={selected.id} />
            <input name="salePaymentVersion" type="hidden" value={selected.version} />
            <input name="paidAt" type="hidden" value={selected.date} />
            <small aria-live="polite">
              {selected.detail}. El ingreso se contará una sola vez.{" "}
              <a className={styles.textLink} href={selected.href} target="_blank" rel="noopener noreferrer">Ver venta</a>
            </small>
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
    reset, control, linked: Boolean(selected), cycle: changed ? null : cycle,
    blocked: Boolean(key && (changed || !matches || (matches.length && !selected && choice !== "new"))),
  };
}
