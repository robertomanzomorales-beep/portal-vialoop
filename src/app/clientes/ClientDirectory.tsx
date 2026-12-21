"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useRef } from "react";
import type { Client, RenewalType } from "@/generated/prisma/client";
import { clientLabels, formatDate, serviceLabels } from "./client-view";
import styles from "./clientes.module.css";

type Entry = Pick<Client, "id" | "businessName" | "tradeName" | "mainContactName" | "rut" | "phone" | "email" | "status"> & {
  domains: string[];
  openRequests: number;
  renewal: { id: string; date: string; type: RenewalType } | null;
};

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const filters = {
  todos: "Todos los clientes",
  activos: "Activos",
  vencer: "Vencen en 30 días",
  vencidos: "Con vencimientos atrasados",
  solicitudes: "Con solicitudes abiertas",
  suspendidos: "Suspendidos",
  finalizados: "Finalizados",
};

function matchFilter(entry: Entry, filter: string, today: string, limit: string) {
  switch (filter) {
    case "activos": return entry.status === "ACTIVE";
    case "vencer": return entry.renewal && entry.renewal.date >= today && entry.renewal.date <= limit;
    case "vencidos": return entry.renewal && entry.renewal.date < today;
    case "solicitudes": return entry.openRequests > 0;
    case "suspendidos": return entry.status === "SUSPENDED";
    case "finalizados": return entry.status === "FINISHED";
    default: return true;
  }
}

const pageSize = 20;
const collator = new Intl.Collator("es-CL", { sensitivity: "base", numeric: true });

export default function ClientDirectory({ clients, today }: { clients: Entry[]; today: string }) {
  const params = useSearchParams();
  const search = useRef<HTMLInputElement>(null);
  const query = params.get("q") ?? "";
  const requestedFilter = params.get("filtro") ?? "";
  const filter = Object.hasOwn(filters, requestedFilter) ? requestedFilter : "todos";
  const order = params.get("orden") === "vencimiento" ? "vencimiento" : "nombre";
  const searchIndex = useMemo(() => clients.map((entry) => {
    const { businessName, tradeName, mainContactName, email, phone, rut, domains } = entry;
    const fields = [businessName, tradeName, mainContactName, email, phone, rut, ...domains];
    return { entry, terms: fields.map((field) => normalize(field ?? "")).join(" ") };
  }), [clients]);

  const limit = new Date(Date.parse(today) + 30 * 86_400_000).toISOString().slice(0, 10);
  const tokens = query.split(/\s+/).map(normalize).filter(Boolean);
  const matches = searchIndex
    .filter(({ entry, terms }) => matchFilter(entry, filter, today, limit) &&
      tokens.every((token) => terms.includes(token)))
    .map(({ entry }) => entry)
    .sort((a, b) => {
      if (order === "vencimiento") {
        const difference = (a.renewal?.date ?? "9999").localeCompare(b.renewal?.date ?? "9999");
        if (difference) return difference;
      }
      return collator.compare(a.tradeName || a.businessName, b.tradeName || b.businessName);
    });
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(params.get("pagina"))) || 1));
  const start = (page - 1) * pageSize;

  function update({ q = query, filtro = filter, orden = order, pagina = 1 }) {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (filtro !== "todos") next.set("filtro", filtro);
    if (orden !== "nombre") next.set("orden", orden);
    if (pagina > 1) next.set("pagina", String(pagina));
    window.history.replaceState(null, "", next.size ? `/clientes?${next}` : "/clientes");
    if (pagina !== page) search.current?.scrollIntoView({ block: "nearest" });
  }

  return (
    <section id="directorio" aria-label="Directorio de clientes" className={styles.panel}>
      <div className={styles.directoryTools}>
        <input
          aria-label="Buscar cliente"
          placeholder="Empresa, contacto, RUT, teléfono, dominio o correo"
          type="search"
          maxLength={160}
          defaultValue={query}
          name="q"
          ref={search}
          onChange={(event) => update({ q: event.target.value })}
        />
        <select aria-label="Filtrar clientes" value={filter} onChange={(event) => {
          const value = event.target.value;
          update({ filtro: value, orden: ["vencidos", "vencer"].includes(value) ? "vencimiento" : order });
        }}>
          {Object.entries(filters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="Ordenar clientes" value={order} onChange={(event) => update({ orden: event.target.value })}>
          <option value="nombre">Nombre A–Z</option>
          <option value="vencimiento">Próximo vencimiento</option>
        </select>
        <span role="status">{matches.length} {matches.length === 1 ? "cliente" : "clientes"}</span>
      </div>
      {!matches.length ? (
        <div className={styles.emptyState}>
          <h3>{clients.length ? "Sin coincidencias" : "Todavía no hay clientes registrados"}</h3>
          {clients.length ? (
            <button className={styles.secondaryButton} type="button" onClick={() => {
              const input = search.current;
              if (input) input.value = "";
              update({ q: "", filtro: "todos", orden: "nombre" });
              input?.focus();
            }}>Limpiar búsqueda y filtros</button>
          ) : <Link className={styles.secondaryButton} href="/clientes/nuevo">Crear primer cliente</Link>}
        </div>
      ) : (
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Cliente</th>
              <th scope="col">Contacto</th>
              <th scope="col">Renovación</th>
              <th scope="col">Solicitudes</th>
              <th scope="col">Estado</th>
              <th scope="col"><span className={styles.srOnly}>Acciones</span></th>
            </tr>
          </thead>
          <tbody>
            {matches.slice(start, start + pageSize).map((entry) => {
              const { id, renewal, openRequests, status } = entry;
              const name = entry.tradeName || entry.businessName;
              const ficha = `/clientes/${id}`;
              const overdue = renewal && renewal.date < today;
              const secondary = [entry.businessName, ...entry.domains, entry.rut].find((item) =>
                item && normalize(item) !== normalize(name));
              return (
                <tr key={id}>
                  <td>
                    <Link className={styles.companyLink} href={ficha} prefetch={false}>
                      <strong>{name}</strong>
                      {secondary && <span className={styles.secondaryText}>{secondary}</span>}
                    </Link>
                  </td>
                  <td>
                    <strong className={styles.contactName}>{entry.mainContactName || "Sin contacto"}</strong>
                    <span className={styles.secondaryText}>{entry.email || entry.phone || "Sin correo"}</span>
                  </td>
                  <td>
                    {renewal ? (
                      <Link href={`${ficha}#renewal-${renewal.id}`} prefetch={false} className={overdue ? styles.overdue : styles.textLink}>
                        {overdue ? "Venció " : renewal.date === today ? "Vence hoy" : ""}
                        {renewal.date !== today && formatDate(new Date(renewal.date))}
                        <span className={styles.secondaryText}>{serviceLabels[renewal.type]}</span>
                      </Link>
                    ) : <span className={styles.secondaryText}>Sin vencimiento</span>}
                  </td>
                  <td>
                    <Link href={`${ficha}?vista=solicitudes`} prefetch={false} className={openRequests ? styles.textLink : styles.secondaryText}>
                      {openRequests} {openRequests === 1 ? "abierta" : "abiertas"}
                    </Link>
                  </td>
                  <td>
                    <span className={`${styles.status} ${status === "ACTIVE" ? styles.statusActive : styles.statusInactive}`}>
                      {clientLabels[status]}
                    </span>
                  </td>
                  <td>
                    <div className={styles.rowActions}>
                      <Link className={styles.textLink} href={`/hosting/correos?cliente=${id}`} prefetch={false}>Enviar correo</Link>
                      <Link className={styles.viewButton} href={ficha} prefetch={false}>Ver ficha</Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {pages > 1 && (
        <nav className={styles.directoryPages} aria-label="Páginas de clientes">
          <span>{start + 1}–{Math.min(start + pageSize, matches.length)} de {matches.length}</span>
          <button type="button" disabled={page === 1} onClick={() => update({ pagina: page - 1 })}>Anterior</button>
          <button type="button" disabled={page === pages} onClick={() => update({ pagina: page + 1 })}>Siguiente</button>
        </nav>
      )}
    </section>
  );
}
