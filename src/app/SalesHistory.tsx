"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./page.module.css";

type Month = { key: string; label: string; total: number };

const pesos = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const compact = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 });

function axisLabel(amount: number) {
  if (amount >= 1_000_000) return `$${compact.format(amount / 1_000_000)} M`;
  if (amount >= 1000) return `$${compact.format(amount / 1000)} mil`;
  return pesos.format(amount);
}

function chartStep(maximum: number) {
  const scale = Math.pow(10, Math.floor(Math.log10(Math.max(1, maximum / 4))));
  return Math.ceil(maximum / (4 * scale)) * scale || 1;
}

export default function SalesHistory({ months, target }: { months: Month[]; target: number }) {
  const [range, setRange] = useState(6);
  const visible = months.slice(-range);
  const sales = visible[visible.length - 1].total;
  const percentage = target > 0 ? Math.round(sales / target * 100) : 0;
  const step = chartStep(Math.max(...visible.map(item => item.total)));
  const points = visible.map((month, i) => ({
    ...month, x: i / (visible.length - 1) * 100, y: 100 - month.total / (4 * step) * 100,
  }));
  const path = points.map(({ x, y }) => `${x},${y}`).join(" ");

  return (
    <section className={styles.history} aria-label="Ventas netas mensuales">
      <div className={styles.panelHeader}>
        <h2>Evolución de ventas</h2>
        <div className={styles.range} role="group" aria-label="Período del gráfico">
          {[6, 12].map(value => (
            <button key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)}>
              {value} meses
            </button>
          ))}
        </div>
      </div>
      <div className={styles.plot}>
        {[0, 1, 2, 3, 4].map(tick => (
          <div aria-hidden="true" className={styles.gridLine} style={{ bottom: `${tick * 25}%` }} key={tick}>
            <span>{axisLabel(step * tick)}</span>
          </div>
        ))}
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon points={`0,100 ${path} 100,100`} fill="currentColor" fillOpacity="0.065" />
          <polyline points={path} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {points.map(({ key, label, total, x, y }, i) => (
          <Link
            className={styles.point}
            href={`/ventas?periodo=${key}`}
            aria-label={`${label} ${key.slice(0, 4)} · ${pesos.format(total)} netos`}
            key={key}
            style={{ left: `${x}%`, width: `${100 / (range - 1)}%` }}
            prefetch={false}
          >
            <i style={{ top: `${y}%` }} />
            <span className={range === 12 && i % 2 === 0 ? styles.alternate : undefined}>{label}</span>
            <b aria-hidden="true" style={{ top: `${y}%` }}>{label} · {pesos.format(total)}</b>
          </Link>
        ))}
      </div>
      <div className={styles.goal}>
        <div>
          <span>Meta mensual <strong>{pesos.format(target)}</strong></span>
          <span>{sales < target ? `Faltan ${pesos.format(target - sales)}` : "Meta cumplida"} · <strong>{percentage}%</strong></span>
        </div>
        <progress aria-label="Avance de la meta mensual" value={Math.min(sales, target)} max={target || 1} />
      </div>
    </section>
  );
}
