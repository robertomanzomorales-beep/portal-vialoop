"use client";

import Link from "next/link";
import { useState } from "react";
import type { PortalAlert } from "@/lib/portal-alerts";
import styles from "./page.module.css";

const categories = {
  request: "Solicitudes",
  task: "Tareas",
  mail: "Correos",
  payment: "Cobros",
  expense: "Gastos",
  renewal: "Renovaciones",
};

export default function DashboardQueue({
  items, renewals = false,
}: { items: PortalAlert[] | null; renewals?: boolean }) {
  const [kind, setKind] = useState("");
  const [limit, setLimit] = useState(5);
  const options = Object.entries(categories).filter(([key]) => items?.some(item => item.kind === key));
  const active = options.some(([key]) => key === kind) ? kind : "";
  const filtered = items?.filter(item => !active || active === item.kind) ?? [];
  return (
    <article className={styles.panel}>
      <div className={styles.panelHeader}>
        <h2>{renewals ? "Renovaciones" : "Pendientes del equipo"}</h2>
        {renewals ? (
          <Link className={styles.textAction} href="/renovaciones">Ver todas</Link>
        ) : options.length > 1 && (
          <select aria-label="Filtrar pendientes" className={styles.queueFilter} value={active} onChange={(event) => {
            setKind(event.target.value);
            setLimit(5);
          }}>
            <option value="">Todos ({items?.length})</option>
            {options.map(([key, label]) => (
              <option value={key} key={key}>{label} ({items?.filter(item => item.kind === key).length})</option>
            ))}
          </select>
        )}
      </div>
      {filtered.length ? (
        <div className={styles.priorityList}>
          {filtered.slice(0, limit).map((item) => (
            <Link className={styles.priorityItem} href={item.href} key={item.id} prefetch={false}>
              <span className={styles.priorityMain}>
                <span className={styles.priorityTopline}>
                  <strong title={item.title}>{item.title}</strong>
                  <small className={`${styles.urgencyBadge} ${item.tone === "critical"
                    ? styles.urgencyExpired : item.tone === "warning" ? styles.urgencyFinal : styles.urgencyUpcoming}`}>
                    {item.label}
                  </small>
                </span>
                <span title={item.detail}>{item.detail}</span>
              </span>
              <time dateTime={item.dateKey}>{item.dateLabel}</time>
            </Link>
          ))}
          {filtered.length > 5 && (
            <button className={styles.textAction} type="button" onClick={() =>
              setLimit(limit < filtered.length ? limit + 5 : 5)
            }>
              {limit < filtered.length ? `Ver más (${filtered.length - limit} restantes)` : "Mostrar menos"}
            </button>
          )}
        </div>
      ) : (
        <div className={styles.emptyState}>
          <p>{!items ? "No se pudieron consultar los avisos." :
            renewals ? "Sin vencimientos pendientes en los próximos 30 días." : "Sin pendientes por atender."}</p>
        </div>
      )}
    </article>
  );
}
