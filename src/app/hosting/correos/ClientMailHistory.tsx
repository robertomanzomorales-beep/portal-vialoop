import Link from "next/link";
import { getMailHistory } from "@/lib/mail-history";
import MailReader from "./MailReader";
import styles from "./correos.module.css";

const dateFormat = new Intl.DateTimeFormat("es-CL", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Santiago",
});

const labels = {
  pending: "Por verificar",
  sent: "Enviado",
  failed: "No enviado",
  queued: "En espera",
} as const;

type MailFilter = "fallidos" | "pendientes";

function historyUrl(clientId?: string, filter?: MailFilter, before?: string) {
  const params = new URLSearchParams();
  if (clientId) params.set("cliente", clientId);
  if (filter) params.set("estado", filter);
  if (before) params.set("antes", before);
  return `/hosting/correos${params.size ? `?${params}` : ""}#historial`;
}

export default async function ClientMailHistory({
  clientId, full = false, filter, before,
}: {
  clientId?: string;
  full?: boolean;
  filter?: MailFilter;
  before?: string;
}) {
  const { rows, next } = await getMailHistory({ clientId, filter, before, limit: full ? 25 : 8 });

  return (
    <section aria-labelledby="hosting-history-title" className={styles.history} id="historial">
      <header className={styles.panelHeader}>
        <h2 id="hosting-history-title">Historial de envíos</h2>
        {full ? (
          <nav className={styles.historyLinks} aria-label="Filtrar correos">
            <Link aria-current={!filter ? "page" : undefined} href={historyUrl(clientId)}>Todos</Link>
            <Link aria-current={filter === "fallidos" ? "page" : undefined} href={historyUrl(clientId, "fallidos")}>No enviados</Link>
            <Link aria-current={filter === "pendientes" ? "page" : undefined} href={historyUrl(clientId, "pendientes")}>Pendientes</Link>
          </nav>
        ) : (
          <Link className={styles.textLink} href={historyUrl(clientId)}>Ver historial completo</Link>
        )}
      </header>
      {rows.length ? (
        <ul className={styles.historyList}>
          {rows.map((row) => {
            const query = new URLSearchParams({ id: row.id, tipo: row.source });
            if (row.clientId) query.set("cliente", row.clientId);
            const recover = new URLSearchParams({ recuperar: row.id });
            if (row.clientId) recover.set("cliente", row.clientId);
            return (
              <li className={styles.historyRow} key={`${row.source}-${row.id}-${row.status}`}>
                <div className={styles.historyMessage}>
                  <strong>{row.subject}</strong>
                  <span>{row.recipient || "Sin destinatario registrado"}</span>
                </div>
                <div className={styles.historyContext}>
                  {!clientId && row.clientId && (
                    <Link href={`/clientes/${row.clientId}?vista=correos`}>{row.clientName}</Link>
                  )}
                  {row.requestId ? (
                    <Link href={`/solicitudes/${row.requestId}`}>Ver solicitud</Link>
                  ) : <span>{row.category}</span>}
                </div>
                <div className={styles.historyDate}>
                  <time dateTime={row.date.toISOString()}>{dateFormat.format(row.date)}</time>
                  {row.author && <span>{row.author}</span>}
                </div>
                <span className={`${styles.status} ${styles[row.status]}`}>{labels[row.status]}</span>
                <MailReader
                  query={query.toString()}
                  subject={row.subject}
                  recoverUrl={row.canRestore ? `/hosting/correos?${recover}` : undefined}
                />
              </li>
            );
          })}
        </ul>
      ) : <p className={styles.empty}>Sin registros de envío para esta vista.</p>}
      {full && (next || before || clientId) && (
        <footer className={styles.historyLinks}>
          {clientId && <Link href={historyUrl()}>Todos los clientes</Link>}
          {before && <Link href={historyUrl(clientId, filter)}>Más recientes</Link>}
          {next && <Link href={historyUrl(clientId, filter, next)}>Ver anteriores</Link>}
        </footer>
      )}
    </section>
  );
}
