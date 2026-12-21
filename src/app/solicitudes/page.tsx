import Link from "next/link";
import type { Prisma, SupportPriority, SupportStatus } from "@/generated/prisma/client";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { formatDate, formatDateTime, getPriorityLabel, getStatusClass, getStatusLabel, requestNumber } from "./request-view";
import styles from "./solicitudes.module.css";

const closed: SupportStatus[] = ["COMPLETED", "REJECTED", "OUT_OF_SCOPE"];
const open: Prisma.SupportRequestWhereInput = {
  status: { notIn: closed },
  OR: [{ clientId: null }, { client: { status: "ACTIVE" } }],
};

const states = {
  todas: "Todos los estados",
  abiertas: "Abiertas",
  recibidas: "Recibidas",
  revision: "En revisión o listas",
  progreso: "En proceso o aprobadas",
  espera: "Esperando al cliente",
  entregas: "Entregas programadas",
  completadas: "Completadas",
  cerradas: "Todas las cerradas",
};

const statusWhere: Record<keyof typeof states, Prisma.SupportRequestWhereInput> = {
  todas: {},
  abiertas: open,
  recibidas: { ...open, status: "RECEIVED" },
  revision: { ...open, status: { in: ["UNDER_REVIEW", "READY_FOR_REVIEW"] } },
  progreso: { ...open, status: { in: ["APPROVED", "IN_PROGRESS"] } },
  espera: { ...open, status: "WAITING_FOR_CLIENT" },
  entregas: { ...open, estimatedDelivery: { not: null } },
  completadas: { status: "COMPLETED" },
  cerradas: { status: { in: closed } },
};

const mailSummary: Record<string, string> = {
  SUPPORT_REPLY_SENT: "Respuesta enviada",
  SUPPORT_REPLY_ACCEPTED: "Correo aceptado · Registro pendiente",
  SUPPORT_REPLY_FAILED: "Respuesta sin enviar",
  SUPPORT_REPLY_UNCONFIRMED: "Envío por confirmar",
  SUPPORT_REPLY_SENDING: "Envío por confirmar",
  SUPPORT_EMAIL_REPLY_RECEIVED: "Respondió el cliente",
  SUPPORT_REQUEST_CREATED_FROM_EMAIL: "Recibida por correo",
};

function searchWhere(query: string): Prisma.SupportRequestWhereInput {
  if (!query) return {};
  const number = Number(query.replace(/^#/, ""));
  const validNumber = Number.isInteger(number) && number > 0 && number <= 2147483647;
  if (query.startsWith("#") && validNumber) return { number };
  const text = { contains: query.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
  return {
    OR: [
      ...(validNumber ? [{ number }] : []),
      { subject: text }, { description: text }, { requesterName: text }, { requesterEmail: text },
      { client: { OR: [{ businessName: text }, { tradeName: text }, { email: text }] } },
      { project: { OR: [{ domain: text }, { name: text }] } },
    ],
  };
}

const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" });
const pageSize = 25;

export default async function SupportRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [user, input] = await Promise.all([requireUser(), searchParams]);
  function param(key: string) {
    const value = input[key];
    return typeof value === "string" ? value.trim() : "";
  }
  const query = param("q").slice(0, 160);
  const state = Object.hasOwn(states, param("estado")) ? param("estado") as keyof typeof states : "todas";
  const priorities: SupportPriority[] = ["URGENT", "HIGH", "NORMAL", "LOW"];
  const priority = priorities.find((item) => item === param("prioridad"));
  const owner = ["propias", "pendientes"].includes(param("responsable")) ? param("responsable") : "";
  const ownership = owner === "propias" ? { assignedToId: user.id }
    : owner === "pendientes" ? { assignedToId: null } : {};
  const where: Prisma.SupportRequestWhereInput = {
    ...statusWhere[state],
    ...ownership, ...(priority && { priority }), AND: [searchWhere(query)],
  };
  const [total, active, urgent, unassigned, due] = await Promise.all([
    prisma.supportRequest.count({ where }),
    prisma.supportRequest.count({ where: open }),
    prisma.supportRequest.count({ where: { ...open, priority: "URGENT" } }),
    prisma.supportRequest.count({ where: { ...open, assignedToId: null } }),
    prisma.supportRequest.count({ where: statusWhere.entregas }),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pageCount, Math.max(1, Math.floor(Number(param("pagina")) || 1)));
  const requests = await prisma.supportRequest.findMany({
    where,
    skip: (page - 1) * pageSize,
    take: pageSize,
    orderBy: [
      ...(state === "entregas" ? [{ estimatedDelivery: "asc" as const }] : []),
      { updatedAt: "desc" }, { number: "desc" },
    ],
    select: {
      id: true, number: true, subject: true, status: true, priority: true, updatedAt: true,
      estimatedDelivery: true, requesterName: true, requesterEmail: true,
      client: { select: { id: true, businessName: true, tradeName: true, email: true, status: true } },
      project: { select: { name: true, domain: true } },
      assignedTo: { select: { name: true } },
      activityLogs: {
        where: { action: { in: Object.keys(mailSummary) } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { action: true, createdAt: true },
      },
    },
  });

  function pageHref(target: number) {
    const params = new URLSearchParams({ estado: state, pagina: String(target) });
    if (query) params.set("q", query);
    if (priority) params.set("prioridad", priority);
    if (owner) params.set("responsable", owner);
    return "/solicitudes?" + params;
  }

  const today = dateKey.format(new Date());
  const filtered = query || priority || state !== "todas" || owner;
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <Link className={styles.textLink} href="/clientes">← Clientes</Link>
          <h1>Solicitudes</h1>
        </div>
        <Link className={styles.primaryButton} href="/solicitudes/nuevo">Nueva solicitud</Link>
      </header>
      {input.resultado === "creada" && <p className={styles.successMessage} role="status">Solicitud creada.</p>}
      {input.resultado === "eliminada" && (
        <p className={styles.successMessage} role="status">
          Solicitud {param("numero") && "#" + param("numero").padStart(4, "0")} eliminada.
        </p>
      )}

      <nav className={styles.summary} aria-label="Solicitudes abiertas de todo el equipo">
        <Link href="/solicitudes?estado=abiertas">Abiertas<strong>{active}</strong></Link>
        <Link href="/solicitudes?estado=abiertas&prioridad=URGENT">
          Urgentes<strong className={urgent ? styles.warning : undefined}>{urgent}</strong>
        </Link>
        <Link href="/solicitudes?estado=abiertas&responsable=pendientes">Sin asignar<strong>{unassigned}</strong></Link>
        <Link href="/solicitudes?estado=entregas">Con fecha de entrega<strong>{due}</strong></Link>
      </nav>

      <section className={styles.panel}>
        <form className={styles.searchRow} method="get" key={pageHref(1)}>
          <input name="q" type="search" defaultValue={query} maxLength={160}
            aria-label="Buscar solicitud" placeholder="N.º, cliente, dominio o asunto" />
          <select name="estado" defaultValue={state} aria-label="Estado">
            {Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select name="prioridad" defaultValue={priority || "todas"} aria-label="Prioridad">
            <option value="todas">Toda prioridad</option>
            {priorities.map((key) => <option key={key} value={key}>{getPriorityLabel(key)}</option>)}
          </select>
          <select name="responsable" defaultValue={owner} aria-label="Responsable">
            <option value="">Todo el equipo</option>
            <option value="propias">Asignadas a mí</option>
            <option value="pendientes">Sin asignar</option>
          </select>
          <button className={styles.secondaryButton} type="submit">Filtrar</button>
          {filtered && <Link className={styles.textLink} href="/solicitudes">Limpiar</Link>}
        </form>
        {total === 0 ? (
          <div className={styles.emptyState}>
            <h3>{filtered ? "Sin resultados para estos filtros" : "Aún no hay solicitudes"}</h3>
            <Link className={styles.secondaryButton} href={filtered ? "/solicitudes" : "/solicitudes/nuevo"}>
              {filtered ? "Ver todas" : "Crear solicitud"}
            </Link>
          </div>
        ) : (
          <>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Solicitud</th><th>Cliente</th><th>Estado y prioridad</th>
                  <th>Responsable</th><th>Entrega</th><th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {requests.map((request) => {
                  const { client, project } = request;
                  const href = "/solicitudes/" + request.id;
                  const last = request.activityLogs[0];
                  const scheduled = request.estimatedDelivery;
                  const isClosed = closed.includes(request.status);
                  const day = scheduled && dateKey.format(scheduled);
                  const overdue = day && day < today && !isClosed;
                  return (
                    <tr key={request.id}>
                      <td>
                        <Link className={styles.subject} href={href}>
                          <span>{requestNumber(request.number)}</span> {request.subject}
                        </Link>
                        <small className={last?.action === "SUPPORT_REPLY_FAILED" ? styles.warning : undefined}>
                          {last ? mailSummary[last.action] : "Actualizada"} · {formatDateTime(last?.createdAt || request.updatedAt)}
                        </small>
                      </td>
                      <td>
                        {client ? (
                          <Link className={styles.clientLink} href={`/clientes/${client.id}?vista=solicitudes`}>
                            {client.tradeName || client.businessName}
                          </Link>
                        ) : request.requesterName || "Sin asociar"}
                        <small>{project?.domain || project?.name || request.requesterEmail || client?.email}</small>
                        {client && client.status !== "ACTIVE" && <small>Cliente inactivo</small>}
                      </td>
                      <td>
                        <span className={`${styles.status} ${getStatusClass(request.status)}`}>{getStatusLabel(request.status)}</span>
                        <small className={request.priority === "URGENT" ? styles.warning : undefined}>
                          Prioridad {getPriorityLabel(request.priority).toLowerCase()}
                        </small>
                      </td>
                      <td data-label="Responsable">{request.assignedTo?.name || "Sin asignar"}</td>
                      <td data-label="Entrega" className={overdue ? styles.warning : undefined}>
                        {day === today && !isClosed ? "Hoy" : formatDate(scheduled)}
                        {overdue && <small>Atrasada</small>}
                      </td>
                      <td>
                        <Link className={styles.textLink} href={isClosed ? href : href + "#respuesta"}>
                          {isClosed ? "Ver solicitud" : "Responder"}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <footer className={styles.pagination}>
              <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} de {total}</span>
              {page > 1 && <Link href={pageHref(page - 1)}>Anterior</Link>}
              {page < pageCount && <Link href={pageHref(page + 1)}>Siguiente</Link>}
            </footer>
          </>
        )}
      </section>
    </main>
  );
}
