import RequestForm from "../RequestForm";
import { formatDate, formatDateTime, getPriorityClass, getPriorityLabel, getStatusClass, getStatusLabel } from "../request-view";
import MailReader from "@/app/hosting/correos/MailReader";
import ClientProjectSelector from "../nuevo/ClientProjectSelector";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import {
  addSupportComment,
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
          client: true,
          project: true,
          assignedTo: { select: { name: true, role: true } },
          comments: {
            orderBy: {
              createdAt: "desc",
            },
          },
          activityLogs: {
            orderBy: {
              createdAt: "desc",
            },
            take: 50,
            include: {
              user: { select: { name: true } },
            },
          },
          _count: {
            select: {
              comments: true,
              attachments: true,
            },
          },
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
  const latestReply = request.activityLogs.find((entry) => entry.action.startsWith("SUPPORT_REPLY_"));
  const canRecover = latestReply?.action === "SUPPORT_REPLY_FAILED" &&
    latestReply.userId === currentUser.id && latestReply.clientId === request.clientId;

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
          <span className={styles.eyebrow}>
            Solicitud #
            {request.number
              .toString()
              .padStart(4, "0")}
          </span>

          <h1>{request.subject}</h1>

          <p>
            Registrada el{" "}
            {formatDateTime(request.createdAt)} para{" "}
            {request.client?.businessName ??
              request.requesterName ??
              request.requesterEmail ??
              "un remitente sin asociar"}.
          </p>
        </div>

        <div className={styles.headerActions}>
          <a className={styles.primaryButton} href="#respuesta">Responder</a>
          <Link
            className={styles.secondaryButton}
            href="/solicitudes"
          >
            Volver a solicitudes
          </Link>

          {request.clientId && (
            <Link
              className={styles.secondaryButton}
              href={`/clientes/${request.clientId}`}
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

      <section className={styles.summary}>
        <article>
          <span>Estado actual</span>

          <strong>
            <span
              className={`${styles.status} ${getStatusClass(
                request.status,
              )}`}
            >
              {getStatusLabel(request.status)}
            </span>
          </strong>


        </article>

        <article>
          <span>Prioridad</span>

          <strong>
            <span
              className={`${styles.priority} ${getPriorityClass(
                request.priority,
              )}`}
            >
              {getPriorityLabel(request.priority)}
            </span>
          </strong>


        </article>

        <article>
          <span>Responsable</span>

          <strong className={styles.summaryText}>
            {request.assignedTo?.name ??
              "Sin asignar"}
          </strong>


        </article>

        <article>
          <span>Actividad</span>
          <a className={styles.textLink} href="#historial">
            {request._count.comments} comentarios · {request._count.attachments} archivos
          </a>
        </article>
      </section>

      <div className={styles.detailLayout}>
        <div className={styles.mainColumn}>
          <section className={styles.formPanel}>
            <section className={styles.formSection}>
              <div className={styles.sectionHeader}>
                <h2>Información de la solicitud</h2>


              </div>

              <div className={styles.infoGrid}>
                <div className={styles.infoBlock}>
                  <span>Cliente</span>

                  <strong>
                    {request.client?.businessName ??
                      request.requesterName ??
                      "Remitente sin asociar"}
                  </strong>

                  <small>
                    {request.requesterEmail ??
                      request.client?.email ??
                      "Sin correo registrado"}
                  </small>
                </div>

                <div className={styles.infoBlock}>
                  <span>Proyecto asociado</span>

                  <strong>
                    {request.project?.domain ??
                      request.project?.name ??
                      "Sin proyecto asociado"}
                  </strong>

                  <small>
                    {request.project
                      ? request.project.name
                      : "Solicitud general del cliente"}
                  </small>
                  {request.clientId && (
                    <Link
                      className={styles.textLink}
                      href={`/clientes/${request.clientId}#acceso${request.projectId ? "-" + request.projectId : ""}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      prefetch={false}
                    >
                      Acceso a hosting <span aria-hidden="true">↗</span>
                    </Link>
                  )}
                </div>

                <div className={styles.infoBlock}>
                  <span>Fecha de registro</span>

                  <strong>
                    {formatDateTime(request.createdAt)}
                  </strong>
                </div>

                <div className={styles.infoBlock}>
                  <span>Entrega estimada</span>

                  <strong>
                    {formatDate(
                      request.estimatedDelivery,
                    )}
                  </strong>
                </div>
              </div>

              <div className={styles.descriptionBox}>
                <span>Descripción</span>

                <p>{request.description}</p>
              </div>
            </section>

            <RequestForm action={updateAction} key={request.updatedAt.toISOString()}>
              <input type="hidden" name="version" value={request.updatedAt.toISOString()} />
              <section className={styles.formSection}>
                <div className={styles.sectionHeader}>
                  <h2>Gestión de la solicitud</h2>

                  <p>
                    Actualiza el estado, responsable,
                    prioridad, plazo y observaciones internas.
                  </p>
                </div>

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
                      rows={7}
                    />
                  </label>
                </div>
              </section>

              <footer className={styles.formFooter}>
                <Link
                  className={styles.secondaryButton}
                  href="/solicitudes"
                >
                  Cancelar
                </Link>

                <button
                  className={styles.primaryButton}
                  type="submit"
                >
                  Guardar cambios
                </button>
              </footer>
            </RequestForm>
          </section>
        </div>

        <aside className={styles.sideColumn}>
          <section className={styles.panel} id="respuesta">
            <div className={styles.panelHeader}>
              <div>
                <h2>Responder al cliente</h2>
                <p>Desde hosting@vialoop.cl</p>
                {latestReply && (
                  <a className={styles.textLink} href={"#mensaje-" + latestReply.id}>
                    {getActivityLabel(latestReply.action)} · {formatDateTime(latestReply.createdAt)}
                  </a>
                )}
              </div>
            </div>

            <SupportReplyForm
              key={request.id + ":" + request.clientId}
              requestId={request.id}
              version={request.updatedAt.toISOString()}
              failedId={canRecover ? latestReply.id : undefined}
              initialAttemptId={randomUUID()}
              initialRecipient={request.requesterEmail ?? request.client?.email ?? ""}
              initialStatus={request.status}
            />
          </section>

          <section className={styles.panel}>
            <div className={styles.panelHeader}>
              <div>
                <h2>Agregar comentario</h2>

                <p>
                  El comentario se guarda en la solicitud. Para enviar un correo, usa «Responder al cliente».
                </p>
              </div>
            </div>

            <RequestForm
              key={request._count.comments}
              action={commentAction}
              className={styles.commentForm}
            >
              <label className={styles.field}>
                <span>Autor</span>

                <input
                  defaultValue={currentUser.name}
                  name="authorName"
                  required
                  type="text"
                />
              </label>

              <label className={styles.field}>
                <span>Comentario *</span>

                <textarea
                  name="message"
                  placeholder="Escribe el avance o antecedente que debe quedar registrado."
                  required
                  rows={6}
                />
              </label>

              <label className={styles.checkboxField}>
                <input
                  defaultChecked
                  name="internal"
                  type="checkbox"
                />

                <span>
                  Comentario interno, visible solo para
                  Vialoop
                </span>
              </label>

              <button
                className={styles.primaryButton}
                type="submit"
              >
                Agregar comentario
              </button>
            </RequestForm>
          </section>

          <section className={styles.panel} id="historial">
            <div className={styles.panelHeader}>
              <div>
                <h2>Comentarios</h2>

                <p>
                  {request.comments.length} registros asociados
                  a la solicitud.
                </p>
              </div>
            </div>

            {request.comments.length === 0 ? (
              <div className={styles.emptyCompact}>
                Todavía no existen comentarios registrados.
              </div>
            ) : (
              <div className={styles.commentsList}>
                {request.comments.map((comment) => (
                  <article
                    className={styles.commentItem}
                    key={comment.id}
                  >
                    <div className={styles.commentHeader}>
                      <div>
                        <strong>
                          {comment.authorName}
                        </strong>

                        <span>
                          {getAuthorTypeLabel(
                            comment.authorType,
                          )}
                        </span>
                      </div>

                      <span
                        className={
                          comment.internal
                            ? styles.commentInternal
                            : styles.commentVisible
                        }
                      >
                        {comment.internal
                          ? "Interno"
                          : "Visible"}
                      </span>
                    </div>

                    <p className={styles.commentMessage}>
                      {comment.message}
                    </p>

                    <time>
                      {formatDateTime(comment.createdAt)}
                    </time>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className={styles.panel}>
            <div className={styles.panelHeader}>
              <div>
                <h2>Historial de actividad</h2>

                <p>
                  Últimos movimientos, del más reciente al más antiguo.
                </p>
              </div>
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
                        {activity.description ??
                          "Actividad registrada en el sistema."}
                      </p>

                      {activity.action.startsWith("SUPPORT_REPLY_") && (
                        <MailReader
                          query={new URLSearchParams({
                            tipo: "correo",
                            id: activity.id,
                            ...(activity.clientId && { cliente: activity.clientId }),
                          }).toString()}
                          subject={request.subject}
                        />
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
        </aside>
      </div>
    </main>
  );
}
