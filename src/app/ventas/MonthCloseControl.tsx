"use client";

import Link from "next/link";
import { useActionState } from "react";
import type { MonthlyFinancialSummary } from "@/lib/monthly-financials";
import {
  closeFinancialMonth,
  reopenFinancialMonth,
  type MonthCloseActionState,
} from "./month-close-actions";
import styles from "./ventas.module.css";

const initialState: MonthCloseActionState = { ok: false, message: "" };

function currency(value: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(value);
}

export default function MonthCloseControl({
  period,
  monthLabel,
  summary,
  closed,
  differences,
  excess,
  eventId,
  fingerprint,
  closedAt,
  closedBy,
  canManage,
}: {
  period: string;
  monthLabel: string;
  summary: MonthlyFinancialSummary;
  closed: boolean;
  differences: { label: string; before: string; after: string }[];
  excess: number;
  eventId: string;
  fingerprint: string;
  closedAt: string;
  closedBy: string;
  canManage: boolean;
}) {
  const needsReview = differences.length > 0;
  const reopening = closed && !needsReview;
  const [feedback, action, pending] = useActionState(
    reopening ? reopenFinancialMonth : closeFinancialMonth,
    initialState,
  );

  return (
    <section className={styles.closePanel} id="cierre" aria-label="Resultado del mes">
      <div className={styles.closeHeader}>
        <div>
          <h2>Cierre financiero · {monthLabel}</h2>
        </div>
        <span
          className={`${styles.closeStatus} ${
            needsReview
              ? styles.closeStatusReview
              : closed
                ? styles.closeStatusClosed
                : styles.closeStatusOpen
          }`}
        >
          {needsReview ? "Requiere revisión" : closed ? "Mes cerrado" : "Mes abierto"}
        </span>
      </div>

      <div className={styles.closeMetrics}>
        <div>
          <span>Hosting · neto</span>
          <strong>{currency(summary.hostingSalesNet)}</strong>
        </div>
        <div>
          <span>Planes · neto</span>
          <strong>{currency(summary.subscriptionSalesNet)}</strong>
        </div>
        <div>
          <span>{summary.estimatedVatPayable < 0 ? "IVA estimado a favor" : "IVA estimado por pagar"}</span>
          <strong>{currency(Math.abs(summary.estimatedVatPayable))}</strong>
        </div>
        <div>
          <span>Resultado operativo neto</span>
          <strong>{currency(summary.operatingResult)}</strong>
        </div>
      </div>
      <p className={styles.closeDetail}>
        {summary.otherRenewalsNet > 0 && `Otras renovaciones netas ${currency(summary.otherRenewalsNet)} · `}
        {summary.paidExpenseCount} {summary.paidExpenseCount === 1 ? "gasto pagado" : "gastos pagados"} ·
        Gastos netos {currency(summary.operatingExpenseNet)} · Margen {summary.operatingMargin.toFixed(1).replace(".", ",")}%
      </p>

      {needsReview && (
        <table className={styles.closeChanges}>
          <thead>
            <tr><th>Indicador</th><th>Al cerrar</th><th>Actual</th></tr>
          </thead>
          <tbody>
            {differences.map(({ label, before, after }) => (
              <tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <div className={styles.closeFooter}>
        <div>
          {needsReview ? (
            <p>
              Las cifras difieren del cierre del {closedAt}. Revisa los cambios antes de actualizarlo.
            </p>
          ) : closed ? (
            <p>
              Cierre registrado {closedAt}{closedBy ? ` por ${closedBy}` : ""}.
              Los abonos de meses posteriores se reflejan en el estado actual de cada venta.
            </p>
          ) : (
            <p>
              Antes de cerrar, revisa gastos con IVA, cobros pendientes y pagos
              de hosting y planes confirmados.
            </p>
          )}
          {excess > 0 && (
            <Link href={`/ventas?periodo=${period}&vista=excedentes#caja`} className={styles.excessLink} prefetch={false}>
              La caja incluye {currency(excess)} en excedentes. Ver abonos por venta
            </Link>
          )}
          {feedback.message ? (
            <span role="status" className={feedback.ok ? styles.closeFeedbackOk : styles.closeFeedbackError}>
              {feedback.message}
            </span>
          ) : null}
        </div>

        {canManage ? (
          reopening ? (
            <form action={action}>
              <input name="period" type="hidden" value={period} />
              <input name="eventId" type="hidden" value={eventId} />
              <button
                className={styles.secondaryButton}
                disabled={pending}
                type="submit"
              >
                {pending ? "Reabriendo…" : "Reabrir mes"}
              </button>
            </form>
          ) : (
            <form
              action={action}
              onSubmit={(event) => {
                if (
                  !window.confirm(
                    `¿Confirmas el cierre financiero de ${monthLabel} con las cifras actuales?`,
                  )
                ) {
                  event.preventDefault();
                }
              }}
            >
              <input name="period" type="hidden" value={period} />
              <input name="eventId" type="hidden" value={eventId} />
              <input name="fingerprint" type="hidden" value={fingerprint} />
              <button className={styles.primaryButton} disabled={pending} type="submit">
                {pending ? "Cerrando…" : needsReview ? "Actualizar cierre" : "Cerrar mes"}
              </button>
            </form>
          )
        ) : null}
      </div>
    </section>
  );
}
