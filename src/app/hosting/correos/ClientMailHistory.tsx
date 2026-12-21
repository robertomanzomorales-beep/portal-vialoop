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

const views: { label: string; filter?: MailFilter }[] = [
  { label: "Todos" },
  { label: "Enviados", filter: "enviados" },
  { label: "No enviados", filter: "fallidos" },
  { label: "Pendientes", filter: "pendientes" },
];

export default async function ClientMailHistory({
  clientId, clientName, allClients = false, full = false, filter, before, search, mailClass,
}: {
  clientId?: string;
  clientName?: string;
  allClients?: boolean;
  full?: boolean;
  filter?: MailFilter;
  mailClass?: MailClass;
  before?: string;
  search?: string;
}) {
  const { rows, next } = await getMailHistory({
    clientId: allClients ? undefined : clientId, filter, before, search, mailClass, limit: full ? 25 : 8,
  });

  function historyUrl(options: { status?: MailFilter; clear?: boolean; cursor?: string; everyone?: boolean }) {
    const params = new URLSearchParams();
    if (clientId) params.set("cliente", clientId);
    if (options.everyone ?? allClients) params.set("alcance", "todos");
    if (options.status) params.set("estado", options.status);
    if (search && !options.clear) params.set("buscar", search);
    if (mailClass && !options.clear) params.set("clase", mailClass);
    if (options.cursor) params.set("antes", options.cursor);
    return "/hosting/correos" + (params.size ? "?" + params : "") + "#historial";
  }

  return (
    <section aria-labelledby="hosting-history-title" className={styles.history} id="historial">
      <header className={styles.panelHeader}>
        <div>
          <h2 id="hosting-history-title">Historial de envíos</h2>
          {full && clientId && (
            <p>
              {allClients ? "Todos los clientes" : clientName} ·{" "}
              <Link className={styles.textLink} href={historyUrl({ status: filter, everyone: !allClients })}>
                {allClients ? "Solo " + clientName : "Todos los clientes"}
              </Link>
            </p>
          )}
        </div>
        {full ? (
          <nav className={styles.historyLinks} aria-label="Filtrar correos">
            {views.map((view) => (
              <Link key={view.label} aria-current={filter === view.filter ? "page" : undefined}
                href={historyUrl({ status: view.filter })}>
                {view.label}
              </Link>
            ))}
          </nav>
        ) : (
          <Link className={styles.textLink} href={historyUrl({})}>Ver historial completo</Link>
        )}
      </header>
      {full && (
        <Form action="/hosting/correos#historial" className={styles.historySearch}>
          {clientId && <input type="hidden" name="cliente" value={clientId} />}
          {allClients && <input type="hidden" name="alcance" value="todos" />}
          {filter && <input type="hidden" name="estado" value={filter} />}
          <input key={search} type="search" name="buscar" defaultValue={search} maxLength={150}
            placeholder="Asunto, destinatario o cliente" aria-label="Buscar en el historial" />
          <select key={mailClass || "todos"} name="clase" aria-label="Tipo de correo" defaultValue={mailClass || ""}>
            <option value="">Todos los tipos</option>
            {Object.entries(mailClasses).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
          </select>
          <button type="submit">Buscar</button>
          {(search || mailClass || filter) && <Link href={historyUrl({ clear: true })} className={styles.textLink}>Limpiar</Link>}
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
                  {(!clientId || allClients) && row.clientId && (
                    <Link href={`/clientes/${row.clientId}?vista=correos`} prefetch={false}>{row.clientName}</Link>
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
      {full && (next || before) && (
        <footer className={styles.historyLinks}>
          {before && <Link href={historyUrl({ status: filter })}>Más recientes</Link>}
          {next && <Link href={historyUrl({ status: filter, cursor: next })}>Ver anteriores</Link>}
        </footer>
      )}
    </section>
  );
}
