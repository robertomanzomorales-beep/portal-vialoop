import Form from "next/form";
import Link from "next/link";
import { getMailHistory, mailClasses, type MailClass, type MailFilter } from "@/lib/mail-history";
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

function historyUrl(clientId?: string, filter?: MailFilter, search?: string, mailClass?: MailClass, before?: string) {
  const params = new URLSearchParams();
  if (clientId) params.set("cliente", clientId);
  if (filter) params.set("estado", filter);
  if (search) params.set("buscar", search);
  if (mailClass) params.set("clase", mailClass);
  if (before) params.set("antes", before);
  return `/hosting/correos${params.size ? `?${params}` : ""}#historial`;
}

export default async function ClientMailHistory({
  clientId, full = false, filter, before, search, mailClass,
}: {
  clientId?: string;
  full?: boolean;
  filter?: MailFilter;
  mailClass?: MailClass;
  before?: string;
  search?: string;
}) {
  const { rows, next } = await getMailHistory({ clientId, filter, before, search, mailClass, limit: full ? 25 : 8 });

  return (
    <section aria-labelledby="hosting-history-title" className={styles.history} id="historial">
      <header className={styles.panelHeader}>
        <h2 id="hosting-history-title">Historial de envíos</h2>
        {full ? (
          <nav className={styles.historyLinks} aria-label="Filtrar correos">
            <Link aria-current={!filter ? "page" : undefined} href={historyUrl(clientId, undefined, search, mailClass)}>Todos</Link>
            <Link aria-current={filter === "enviados" ? "page" : undefined} href={historyUrl(clientId, "enviados", search, mailClass)}>Enviados</Link>
            <Link aria-current={filter === "fallidos" ? "page" : undefined} href={historyUrl(clientId, "fallidos", search, mailClass)}>No enviados</Link>
            <Link aria-current={filter === "pendientes" ? "page" : undefined} href={historyUrl(clientId, "pendientes", search, mailClass)}>Pendientes</Link>
          </nav>
        ) : (
          <Link className={styles.textLink} href={historyUrl(clientId)}>Ver historial completo</Link>
        )}
      </header>
      {full && (
        <Form action="/hosting/correos#historial" className={styles.historySearch}>
          {clientId && <input type="hidden" name="cliente" value={clientId} />}
          {filter && <input type="hidden" name="estado" value={filter} />}
          <input key={search} type="search" name="buscar" defaultValue={search} maxLength={150}
            placeholder="Asunto, destinatario o cliente" aria-label="Buscar en el historial" />
          <select key={mailClass || "todos"} name="clase" aria-label="Tipo de correo" defaultValue={mailClass || ""}>
            <option value="">Todos los tipos</option>
            {Object.entries(mailClasses).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
          </select>
          <button type="submit">Buscar</button>
          {(search || mailClass) && <Link href={historyUrl(clientId, filter)} className={styles.textLink}>Limpiar</Link>}
        </Form>
      )}
      {rows.length ? (
        <ul className={styles.historyList}>
          {rows.map((row) => {
            const query = new URLSearchParams({ id: row.id, tipo: row.source });
            if (row.clientId) query.set("cliente", row.clientId);
            const recover = new URLSearchParams({ recuperar: row.id });
            if (row.clientId) recover.set("cliente", row.clientId);
            return (
              <li id={row.source + "-" + row.id} className={styles.historyRow} key={`${row.source}-${row.id}-${row.status}`}>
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
                <span className={`${styles.status} ${row.retried ? styles.retried : styles[row.status]}`}>
                  {row.retried ? "Reintentado" : labels[row.status]}
                </span>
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
          {clientId && <Link href={historyUrl(undefined, filter, search, mailClass)}>Todos los clientes</Link>}
          {before && <Link href={historyUrl(clientId, filter, search, mailClass)}>Más recientes</Link>}
          {next && <Link href={historyUrl(clientId, filter, search, mailClass, next)}>Ver anteriores</Link>}
        </footer>
      )}
    </section>
  );
}
