import Link from "next/link";
import styles from "./record-search.module.css";

type SearchProps = {
  path: "/pagos" | "/renovaciones";
  filter: string;
  query: string;
};

export function searchKey(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export default function RecordSearch({ path, filter, query }: SearchProps) {
  const placeholder = path === "/pagos" ? "Cliente, servicio o factura" : "Cliente, servicio o dominio";
  return (
    <form action={path} className={styles.search} role="search" key={query}>
      <input type="hidden" name="filtro" value={filter} />
      <input
        type="search"
        name="buscar"
        aria-label={placeholder}
        placeholder={placeholder}
        defaultValue={query}
        maxLength={120}
      />
      <button type="submit">Buscar</button>
      {query && <Link href={`${path}?filtro=${filter}`}>Limpiar</Link>}
    </form>
  );
}
