import RequestForm from "../RequestForm";
import { maskMailCredentials } from "@/lib/mail-archive";
import { replyEnvelope } from "../reply-delivery";
import { mailSummary, requestNumber, formatDate, formatDateTime, getPriorityClass, getPriorityLabel, getStatusClass, getStatusLabel } from "../request-view";
import MailReader from "@/app/hosting/correos/MailReader";
import ClientProjectSelector from "../nuevo/ClientProjectSelector";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import {
  addSupportComment,
  completeSupportReplyRecord,
  updateSupportRequest,
} from "../actions";
import DeleteSupportRequestButton from "../DeleteSupportRequestButton";
import SupportReplyForm from "../SupportReplyForm";
import styles from "../solicitudes.module.css";

export const maxDuration = 60;

type SupportRequestDetailPageProps = {
  params: Promise<{
    id: string;
  }>;

  searchParams: Promise<{
    resultado?: string;
  }>;
};

function formatDateInput(
  date: Date | null | undefined,
) {
  if (!date) {
    return "";
  }

  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "America/Santiago",
  }).format(date);
}

function getAuthorTypeLabel(authorType: string) {
  const labels: Record<string, string> = {
    ADMIN: "Administrador",
    COLLABORATOR: "Colaborador",
    CLIENT: "Cliente",
  };

  return labels[authorType] ?? authorType;
}

function getActivityLabel(action: string) {
  const labels: Record<string, string> = {
    SUPPORT_REQUEST_CREATED_FROM_EMAIL: "Solicitud recibida por correo",
    SUPPORT_EMAIL_REPLY_RECEIVED: "Respuesta del cliente",
    SUPPORT_REQUEST_CREATED:
      "Solicitud creada",
    SUPPORT_REQUEST_UPDATED:
      "Solicitud actualizada",
    SUPPORT_COMMENT_CREATED:
      "Comentario agregado",
    SUPPORT_REPLY_SENT:
      "Respuesta enviada al cliente",
    SUPPORT_REPLY_SENDING:
      "Envío de respuesta iniciado",
    SUPPORT_REPLY_FAILED:
      "Falló el envío de la respuesta",
    SUPPORT_REPLY_UNCONFIRMED:
      "Envío pendiente de confirmación",
    SUPPORT_REPLY_ACCEPTED:
      "Correo aceptado, actualización por registrar",
  };

  return labels[action] ?? "Actividad registrada";
}

export default async function SupportRequestDetailPage({
  params,
  searchParams,
}: SupportRequestDetailPageProps) {
  const { id } = await params;

  const currentUser =
    await requireUser();

  const resolvedSearchParams =
    await searchParams;

  const [
    request,
    availableUsers,
    availableClients,
    availableProjects,
  ] =
    await Promise.all([
      prisma.supportRequest.findUnique({
        where: {
          id,
        },
        include: {
          client: { select: { id: true, businessName: true, tradeName: true, email: true, mainContactName: true } },
          project: { select: { id: true, clientId: true, domain: true, name: true } },
          assignedTo: { select: { name: true, role: true } },
          comments: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          },
          activityLogs: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 50,
            include: {
              user: { select: { name: true } },
            },
          },
          _count: { select: { attachments: true } },
        },
      }),

      prisma.user.findMany({
        where: {
          active: true,
          role: {
            in: ["ADMIN", "COLLABORATOR"],
          },
        },
        orderBy: {
          name: "asc",
        },
        select: {
          id: true,
          name: true,
          role: true,
        },
      }),

      prisma.client.findMany({
        where: {
          status: "ACTIVE",
        },
        orderBy: {
          businessName: "asc",
        },
        select: {
          id: true,
          businessName: true,
          tradeName: true,
        },
      }),

      prisma.project.findMany({
        where: {
          status: {
            in: ["DEVELOPMENT", "ACTIVE", "MAINTENANCE"],
          },
        },
        orderBy: {
          name: "asc",
        },
        select: {
          id: true,
          name: true,
          domain: true,
          clientId: true,
        },
      }),
    ]);

  if (!request) {
    notFound();
  }

  const linkedClients = [...availableClients];
  const linkedProjects = [...availableProjects];
  if (request.client && !linkedClients.some((item) => item.id === request.clientId)) {
    linkedClients.push(request.client);
  }
  if (request.project && !linkedProjects.some((item) => item.id === request.projectId)) {
    linkedProjects.push(request.project);
  }
  const envelope = replyEnvelope(request);
  const customer = request.client?.tradeName || request.client?.businessName || request.requesterName || "Sin cliente asociado";
  const latestContact = request.activityLogs.find(entry => entry.clientId === request.clientId && mailSummary[entry.action]);
  const latestReply = request.activityLogs.find(entry => entry.action.startsWith("SUPPORT_REPLY_"));
  const canRecover = latestReply?.action === "SUPPORT_REPLY_FAILED" &&
    latestReply.userId === currentUser.id && latestReply.clientId === request.clientId;
  const contacts = new Map<string, string>();
  let lastSender: string | undefined;
  for (const entry of request.activityLogs) {
    if (entry.clientId !== request.clientId) continue;
    const copy = entry.metadata as { commentId?: string; recipientEmail?: string; fromEmail?: string } | null;
    if (entry.action === "SUPPORT_REPLY_SENT" && copy?.commentId && copy.recipientEmail) {
      contacts.set(copy.commentId, copy.recipientEmail);
    }
    if (entry.action === "SUPPORT_EMAIL_REPLY_RECEIVED" && copy?.commentId && copy.fromEmail) {
      contacts.set(copy.commentId, copy.fromEmail);
      if (latestContact?.id === entry.id) lastSender = copy.fromEmail;
    }
  }
  const lastNote = request.activityLogs.find(entry => entry.action === "SUPPORT_COMMENT_CREATED");

  const updateAction =
    updateSupportRequest.bind(
      null,
      request.id,
    );

  const commentAction =
    addSupportComment.bind(
      null,
      randomUUID(),
      request.id,
    );

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <Link className={styles.textLink} href="/solicitudes">← Solicitudes</Link>
          <div className={styles.ticketMeta}>
            <span className={styles.eyebrow}>Solicitud {requestNumber(request.number)}</span>
            <span className={`${styles.status} ${getStatusClass(request.status)}`}>{getStatusLabel(request.status)}</span>
            <span className={`${styles.priority} ${getPriorityClass(request.priority)}`}>
              Prioridad {getPriorityLabel(request.priority).toLowerCase()}
            </span>
          </div>
          <h1>{envelope.subject}</h1>
          <p>{customer} · {formatDateTime(request.createdAt)}</p>
        </div>

        <div className={styles.headerActions}>
          <a className={styles.primaryButton} href="#respuesta">Responder</a>
          {request.clientId && (
            <Link
              className={styles.secondaryButton}
              href={`/clientes/${request.clientId}?vista=solicitudes`}
            >
              Ver cliente
            </Link>
          )}

          {currentUser?.role === "ADMIN" && (
            <DeleteSupportRequestButton
              requestId={request.id}
              requestNumber={request.number}
            />
          )}
        </div>
      </header>

      {resolvedSearchParams.resultado === "cambio-reciente" && (
        <p role="alert" className={styles.replyFeedback + " " + styles.replyAttention}>
          La solicitud cambió mientras la editabas. Revisa la versión actual antes de volver a guardar.
        </p>
      )}

      {resolvedSearchParams.resultado ===
        "actualizada" && (
        <div role="status" className={styles.successMessage}>
          La solicitud fue actualizada y el cambio quedó
          registrado en el historial.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "creada" && (
        <div role="status" className={styles.successMessage}>
          La solicitud fue creada correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "comentario" && (
        <div role="status" className={styles.successMessage}>
          El comentario fue agregado correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "respuesta-enviada" && (
        <div role="status" className={styles.successMessage}>
          La respuesta fue enviada desde Soporte Hosting Vialoop y el estado quedó actualizado.
        </div>
      )}

      <section className={`${styles.summary} ${styles.ticketSummary}`} aria-label="Datos de atención">
        <article>
          <span>Solicitante</span>
          <strong className={styles.summaryText}>{envelope.email || "Sin correo registrado"}</strong>
        </article>
        <article>
          <span>Servicio</span>
          <strong className={styles.summaryText}>{request.project?.domain || request.project?.name || "Solicitud general"}</strong>
          {request.clientId && (
            <Link className={styles.textLink}
              href={`/clientes/${request.clientId}#acceso${request.projectId ? "-" + request.projectId : ""}`}
              target="_blank" rel="noopener noreferrer" prefetch={false}>
              Acceso a hosting <span aria-hidden="true">↗</span>
            </Link>
          )}
        </article>
        <article>
          <span>Responsable</span>
          <strong className={styles.summaryText}>{request.assignedTo?.name || "Sin asignar"}</strong>
        </article>
        <article>
          <span>Entrega estimada</span>
          <strong className={styles.summaryText}>{formatDate(request.estimatedDelivery)}</strong>
        </article>
      </section>

      <div className={styles.detailLayout}>
        <div className={styles.mainColumn}>
          <section className={styles.panel} id="historial">
            <div className={styles.threadHeader}>
              <h2>Conversación</h2>
              {request._count.attachments > 0 && <small>Archivos adjuntos ({request._count.attachments})</small>}
            </div>
            <div className={styles.commentsList}>
              {request.comments.map(comment => {
                const address = contacts.get(comment.id);
                const inbound = comment.authorType === "CLIENT";
                const label = comment.internal ? "Interno" : inbound ? "Cliente" : address ? "Correo enviado" : "Visible";
                return (
                  <article className={styles.commentItem} key={comment.id}>
                    <div className={styles.commentHeader}>
                      <div>
                        <strong>{comment.authorName}</strong>
                        {address && address !== comment.authorName && <span>{inbound ? "De " : "Para "}{address}</span>}
                        {!address && !inbound && <span>{getAuthorTypeLabel(comment.authorType)}</span>}
                      </div>
                      <span className={comment.internal ? styles.commentInternal : styles.commentVisible}>{label}</span>
                    </div>
                    <p className={styles.commentMessage}>{maskMailCredentials(comment.message)}</p>
                    <time dateTime={comment.createdAt.toISOString()}>{formatDateTime(comment.createdAt)}</time>
                  </article>
                );
              })}
              <article className={styles.commentItem}>
                <div className={styles.commentHeader}>
                  <strong>{request.requesterName || customer}</strong>
                  <span className={styles.original}>Solicitud inicial</span>
                </div>
                <p className={styles.commentMessage}>{maskMailCredentials(request.description)}</p>
                <time dateTime={request.createdAt.toISOString()}>{formatDateTime(request.createdAt)}</time>
              </article>
            </div>
          </section>

          <details className={`${styles.panel} ${styles.management}`}>
            <summary>Gestión de la solicitud</summary>
            <RequestForm action={updateAction} key={request.updatedAt.toISOString()}>
              <input type="hidden" name="version" value={request.updatedAt.toISOString()} />
              <section className={styles.formSection}>
                <div className={styles.formGrid}>
                  <ClientProjectSelector
                    clients={linkedClients.map((client) => ({
                      id: client.id,
                      name: client.tradeName ? client.businessName + " · " + client.tradeName : client.businessName,
                    }))}
                    projects={linkedProjects.map((project) => ({
                      id: project.id, clientId: project.clientId, name: project.domain || project.name,
                    }))}
                    initialClientId={request.clientId || ""}
                    initialProjectId={request.projectId || ""}
                    required={false}
                  />

                  <label className={styles.field}>
                    <span>Estado *</span>

                    <select
                      defaultValue={request.status}
                      name="status"
                      required
                    >
                      <option value="RECEIVED">
                        Recibida
                      </option>

                      <option value="UNDER_REVIEW">
                        En revisión
                      </option>

                      <option value="WAITING_FOR_CLIENT">
                        Esperando cliente
                      </option>

                      <option value="APPROVED">
                        Aprobada
                      </option>

                      <option value="IN_PROGRESS">
                        En proceso
                      </option>

                      <option value="READY_FOR_REVIEW">
                        Lista para revisión
                      </option>

                      <option value="COMPLETED">
                        Completada
                      </option>

                      <option value="REJECTED">
                        Rechazada
                      </option>

                      <option value="OUT_OF_SCOPE">
                        Fuera de alcance
                      </option>
                    </select>
                  </label>

                  <label className={styles.field}>
                    <span>Prioridad *</span>

                    <select
                      defaultValue={request.priority}
                      name="priority"
                      required
                    >
                      <option value="LOW">Baja</option>
                      <option value="NORMAL">
                        Normal
                      </option>
                      <option value="HIGH">Alta</option>
                      <option value="URGENT">
                        Urgente
                      </option>
                    </select>
                  </label>

                  <label className={styles.field}>
                    <span>Responsable</span>

                    <select
                      defaultValue={
                        request.assignedToId ?? ""
                      }
                      name="assignedToId"
                    >
                      <option value="">
                        Sin responsable asignado
                      </option>

                      {request.assignedToId && !availableUsers.some((user) => user.id === request.assignedToId) && (
                        <option value={request.assignedToId}>{request.assignedTo?.name} · Inactivo</option>
                      )}
                      {availableUsers.map((user) => (
                        <option
                          key={user.id}
                          value={user.id}
                        >
                          {user.name} ·{" "}
                          {user.role === "ADMIN"
                            ? "Administrador"
                            : "Colaborador"}
                        </option>
                      ))}
                    </select>

                    {availableUsers.length === 0 && (
                      <small>
                        Todavía no existen administradores o
                        colaboradores activos registrados.
                      </small>
                    )}
                  </label>

                  <label className={styles.field}>
                    <span>Entrega estimada</span>

                    <input
                      defaultValue={formatDateInput(
                        request.estimatedDelivery,
                      )}
                      name="estimatedDelivery"
                      type="date"
                    />
                  </label>

                  <label
                    className={`${styles.field} ${styles.fullWidth}`}
                  >
                    <span>Notas internas</span>

                    <textarea
                      defaultValue={
                        request.internalNotes ?? ""
                      }
                      name="internalNotes"
                      placeholder="Avances, acuerdos, antecedentes técnicos o instrucciones internas."
                      rows={3}
                    />
                  </label>
                </div>
              </section>

              <footer className={styles.formFooter}>
                <button
                  className={styles.primaryButton}
                  type="submit"
                >
                  Guardar cambios
                </button>
              </footer>
            </RequestForm>
          </details>

          <section className={styles.panel}>
            <div className={styles.panelHeader}>
              <h2>Historial de actividad</h2>
            </div>

            {request.activityLogs.length === 0 ? (
              <div className={styles.emptyCompact}>
                El historial comenzará con la próxima
                actualización o comentario.
              </div>
            ) : (
              <div className={styles.activityList}>
                {request.activityLogs.map((activity) => (
                  <article
                    className={styles.activityItem}
                    key={activity.id}
                    id={"mensaje-" + activity.id}
                  >
                    <div
                      className={styles.activityMarker}
                    />

                    <div className={styles.activityContent}>
                      <strong>
                        {getActivityLabel(activity.action)}
                      </strong>

                      <p>
                        {(activity.description && maskMailCredentials(activity.description)) ||
                          "Actividad registrada en el sistema."}
                      </p>

                      {activity.clientId === request.clientId && activity.action.startsWith("SUPPORT_REPLY_") && (
                        <MailReader
                          query={new URLSearchParams({
                            tipo: "correo",
                            id: activity.id,
                            ...(activity.clientId && { cliente: activity.clientId }),
                          }).toString()}
                          subject={envelope.subject}
                        />
                      )}
                      {activity.action === "SUPPORT_REPLY_ACCEPTED" && activity.userId === currentUser.id &&
                        activity.clientId === request.clientId && (
                          <RequestForm action={completeSupportReplyRecord.bind(null, request.id, activity.id)}>
                            <button className={styles.secondaryButton} type="submit">Completar registro sin reenviar</button>
                          </RequestForm>
                        )}
                      <div className={styles.activityMeta}>
                        <span>
                          {activity.user?.name ??
                            "Portal Vialoop"}
                        </span>

                        <time>
                          {formatDateTime(
                            activity.createdAt,
                          )}
                        </time>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className={styles.sideColumn}>
          <section className={styles.panel} id="respuesta">
            <div className={styles.panelHeader}>
              <h2>Responder al cliente</h2>
              <p>Desde {envelope.from}</p>
              {latestContact && (
                <a className={styles.textLink} href={"#mensaje-" + latestContact.id}>
                  {mailSummary[latestContact.action]} · {formatDateTime(latestContact.createdAt)}
                </a>
              )}
            </div>
            <SupportReplyForm
              key={request.id + ":" + request.clientId}
              requestId={request.id}
              version={request.updatedAt.toISOString()}
              failedId={canRecover ? latestReply.id : undefined}
              initialAttemptId={randomUUID()}
              envelope={envelope}
              lastSender={lastSender}
              initialStatus={request.status}
            />
          </section>

          <details className={`${styles.panel} ${styles.note}`}>
            <summary>Agregar comentario</summary>
            <RequestForm key={lastNote?.id || "nuevo"} action={commentAction} className={styles.commentForm}>
              <input type="hidden" name="authorName" value={currentUser.name} />
              <label className={styles.field}>
                <span>Comentario de {currentUser.name}</span>
                <textarea name="message" placeholder="Avances o acuerdos del equipo" required rows={4} />
              </label>
              <label className={styles.checkboxField}>
                <input defaultChecked name="internal" type="checkbox" />
                <span>Interno, solo para Vialoop</span>
              </label>
              <small>Se guarda en la solicitud sin enviar correo.</small>
              <button className={styles.secondaryButton} type="submit">Guardar comentario</button>
            </RequestForm>
          </details>
        </aside>
      </div>
    </main>
  );
}
