"use client";

import Form from "next/form";
import Link from "next/link";
import styles from "./renovaciones.module.css";

type Props = {
  filters: { value: string; label: string; count: number }[];
  activeFilter: string;
  query: string;
};

export default function RenewalFilters({ filters, activeFilter, query }: Props) {
  return (
    <Form action="/renovaciones" role="search" className={styles.filters}>
      <input
        type="search"
        name="buscar"
        aria-label="Cliente, servicio o dominio"
        placeholder="Cliente, servicio o dominio"
        maxLength={120}
        key={query}
        defaultValue={query}
      />
      <select
        name="filtro"
        aria-label="Filtrar renovaciones"
        key={activeFilter}
        defaultValue={activeFilter}
        onChange={event => event.currentTarget.form?.requestSubmit()}
      >
        {filters.map(filter => (
          <option key={filter.value} value={filter.value}>{filter.label} ({filter.count})</option>
        ))}
      </select>
      <button type="submit" className={styles.secondaryButton}>Buscar</button>
      {query && <Link className={styles.textLink} href={`/renovaciones?filtro=${activeFilter}`}>Limpiar</Link>}
    </Form>
  );
}
