import Form from "next/form";
import Link from "next/link";
import styles from "./ServiceList.module.css";

type Filter = { value: string; label: string; count: number };

export default function ServiceFilters({
  path, filters, selected, search, placeholder, planId,
}: {
  path: "/planes" | "/suscripciones";
  filters: Filter[];
  selected: string;
  search: string;
  placeholder: string;
  planId?: string;
}) {
  const isFiltered = search || selected !== filters[0].value;
  const clearPath = planId ? `${path}?plan=${encodeURIComponent(planId)}` : path;
  return (
    <Form className={styles.filters} action={path} role="search" key={JSON.stringify([search, selected, planId])}>
      {planId && <input name="plan" type="hidden" value={planId} />}
      <input name="q" defaultValue={search} type="search" maxLength={120} aria-label={placeholder} placeholder={placeholder} />
      <select name="estado" defaultValue={selected} aria-label="Filtrar por estado">
        {filters.map(({ value, label, count }) => (
          <option key={value} value={value}>{label} ({count})</option>
        ))}
      </select>
      <button type="submit" className={styles.secondary}>Buscar</button>
      {isFiltered && <Link className={styles.link} href={clearPath}>Limpiar</Link>}
    </Form>
  );
}

export function serviceFilterUrl(path: string, status: string, query: string, planId?: string) {
  const params = new URLSearchParams({ estado: status });
  if (planId) params.set("plan", planId);
  if (query) params.set("q", query);
  return `${path}?${params}`;
}
