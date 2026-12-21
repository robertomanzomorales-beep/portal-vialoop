import Link from "next/link";
import RenewalCompletionForm from "@/app/renovaciones/RenewalCompletionForm";
import RenewalEmailComposer from "@/app/renovaciones/RenewalEmailComposer";
import type { Client, RenewalReminderType } from "@/generated/prisma/client";
import { hasHostingAccessData, parseHostingAccessMetadata } from "@/lib/hosting-access";
import { getPendingRenewalIds, operationalRenewalSelect } from "@/lib/operational-renewals";
import { prisma } from "@/lib/prisma";
import { pendingPlanPayment, serviceDay, subscriptionTermEnded, subscriptionViewStatus } from "@/lib/subscription-renewals";
import { chileDateKey, formatDate as formatCalendarDate, openRenewals, serviceLabels } from "../client-view";
import styles from "../clientes.module.css";

const projectLabels = {
  DEVELOPMENT: "En desarrollo", ACTIVE: "Activo", MAINTENANCE: "En mantención",
  SUSPENDED: "Suspendido", FINISHED: "Finalizado",
};
const planLabels = {
  ACTIVE: "Activo", PENDING: "Pendiente", SUSPENDED: "Suspendido",
  CANCELLED: "Cancelado", EXPIRED: "Vencido", ENDED: "Plazo cumplido", PAUSED: "Cliente inactivo", SCHEDULED: "Programado",
};
const cycleLabels = { MONTHLY: "Mensual", SEMIANNUAL: "Semestral", ANNUAL: "Anual" };
const renewalLabels = {
  UPCOMING: "Próxima", NOTIFIED: "Notificada", PAID: "Pagada", RENEWED: "Renovada",
  EXPIRED: "Vencida", CANCELLED: "Cancelada",
};
const noticeLabels = {
  FIRST_NOTICE: "Primer aviso", SECOND_NOTICE: "Segundo aviso", FINAL_NOTICE: "Recordatorio final",
  OVERDUE_NOTICE: "Servicio vencido", MANUAL: "Aviso manual",
};

function formatDate(date: Date | null) {
  return formatCalendarDate(date ? new Date(serviceDay(date)) : null);
}

function reminderType(dueDate: Date, today: string): RenewalReminderType {
  const days = (Date.parse(serviceDay(dueDate)) - Date.parse(today)) / 86_400_000;
  if (days < 0) return "OVERDUE_NOTICE";
  if (days <= 7) return "FINAL_NOTICE";
  if (days <= 15) return "SECOND_NOTICE";
  if (days <= 30) return "FIRST_NOTICE";
  return "MANUAL";
}

const renewalResults: Record<string, [string, string]> = {
  enviada: ["success", "Aviso de renovación enviado."],
  duplicada: ["warning", "El aviso ya se envió hoy."],
  "error-envio": ["danger", "Falló el aviso de renovación. El ciclo sigue abierto."],
  renovada: ["success", "Pago registrado y próximo vencimiento programado."],
  "renovada-confirmada": ["success", "Renovación registrada y confirmación enviada al cliente."],
  "renovada-correo-error": ["warning", "Renovación registrada. Queda pendiente el correo de confirmación."],
  pagada: ["success", "Pago registrado y ciclo cerrado."],
  "pagada-confirmada": ["success", "Pago registrado y confirmación enviada al cliente."],
  "pagada-correo-error": ["warning", "Pago registrado. Queda pendiente el correo de confirmación."],
  "pago-por-verificar": ["warning", "Pago registrado. El correo de confirmación está pendiente de verificación."],
  "pago-encolado": ["warning", "Pago registrado. El envío se reintentará automáticamente."],
  "cobro-vigente": ["warning", "El ciclo ya tiene un cobro. Revisa Pagos antes de cambiar su fecha, monto o estado."],
  "pago-invalido": ["danger", "No se pudo registrar el pago. Revisa el monto y el vínculo de venta."],
  "ya-cerrada": ["warning", "Esta renovación ya estaba cerrada."],
  "ciclo-modificado": ["warning", "El ciclo cambió durante la edición. Abre de nuevo la ficha para guardar los cambios."],
};
const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

export default async function ClientProfile({
  client, service, result, directory,
}: {
  directory: string;
  client: Client;
  service?: string;
  result?: string;
}) {
  const clientId = client.id;
  const [projects, subscriptions, renewals] = await Promise.all([
    prisma.project.findMany({
      where: { clientId },
      orderBy: { createdAt: "desc" },
      include: {
        activityLogs: {
          where: { clientId, entityType: "HostingAccess" },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { metadata: true },
        },
      },
    }),
    prisma.subscription.findMany({
      where: { clientId },
      orderBy: { createdAt: "desc" },
      include: { plan: { select: { name: true, includedRequests: true } }, payments: pendingPlanPayment },
    }),
    prisma.renewal.findMany({
      where: { clientId },
      orderBy: { dueDate: "asc" },
      select: {
        ...operationalRenewalSelect,
        amount: true, description: true, renewedAt: true,
        notifications: {
          orderBy: { sentAt: "desc" },
          select: { id: true, type: true, recipient: true, subject: true, sentAt: true, sentOn: true },
        },
      },
    }),
  ]);
  const today = chileDateKey();
  const name = client.tradeName || client.businessName;
  const ficha = `/clientes/${clientId}`;
  const editor = `${ficha}/editar${directory}`;
  const editWith = editor + (directory ? "&" : "?");
  const pending = await getPendingRenewalIds(renewals, { includeEndedPlans: true });
  const open = renewals.filter(({ id }) => pending.has(id));
  const previous = renewals.filter(({ id }) => !pending.has(id)).reverse();
  const message = result && Object.hasOwn(renewalResults, result) ? renewalResults[result] : null;
  const showContract = service && !projects.some(({ name }) => name === service) &&
    !subscriptions.some(({ plan }) => plan.name === service);

  return (
    <div className={styles.profile}>
      {message && (
        <section className={`${styles.actionFeedback} ${styles[`actionFeedback${message[0]}`]}`} role="status">
          <strong>{message[1]}</strong>
          <Link href={ficha}>Cerrar</Link>
        </section>
      )}
      <section className={styles.detailPanel}>
        <div className={styles.infoColumns}>
          <div>
            <div className={styles.sectionHeading}>
              <h2>Empresa</h2>
              <Link className={styles.textLink} href={editor}>Editar ficha</Link>
            </div>
            <dl className={styles.detailList}>
              <div><dt>Razón social</dt><dd>{client.businessName}</dd></div>
              <div><dt>RUT</dt><dd>{client.rut || "Sin registrar"}</dd></div>
              <div><dt>Dirección</dt><dd>{[client.address, client.city].filter(Boolean).join(", ") || "Sin registrar"}</dd></div>
              <div><dt>Cliente desde</dt><dd>{formatDate(client.joinedAt)}</dd></div>
            </dl>
          </div>
          <div>
            <h2>Contacto principal</h2>
            <dl className={styles.detailList}>
              <div><dt>Nombre</dt><dd>{client.mainContactName || "Sin registrar"}</dd></div>
              <div>
                <dt>Correo</dt>
                <dd>{client.email ? (
                  <Link href={`/hosting/correos?cliente=${clientId}`} className={styles.textLink}>{client.email}</Link>
                ) : <Link className={styles.textLink} href={`${editor}#contacto`}>Agregar correo</Link>}</dd>
              </div>
              <div>
                <dt>Teléfono</dt>
                <dd>{client.phone ? <a href={`tel:${client.phone}`}>{client.phone}</a> : "Sin registrar"}</dd>
              </div>
            </dl>
          </div>
        </div>
        {client.internalNotes && (
          <details className={styles.compactDetails}>
            <summary>Observaciones internas</summary>
            <p className={styles.notesBox}>{client.internalNotes}</p>
          </details>
        )}
      </section>
      <section className={styles.detailPanel}>
        <div className={styles.sectionHeading}>
          <h2>Servicios contratados</h2>
          <Link className={styles.textLink} href={`${editWith}proyecto=nuevo#servicio`}>Agregar servicio</Link>
        </div>
        {showContract && <p className={styles.contract}>{service}</p>}
        {!showContract && !projects.length && !subscriptions.length && (
          <p className={styles.inlineEmpty}>Sin servicios registrados.</p>
        )}
        {projects.map((project) => {
          const access = parseHostingAccessMetadata(project.activityLogs[0]?.metadata);
          const edit = `${editWith}proyecto=${project.id}`;
          const hosting = open.find((item) => item.projectId === project.id && item.type === "HOSTING");
          const hostingInfo = [project.hostingProvider, project.hostingCapacity].filter(Boolean).join(" · ");
          return (
            <article key={project.id} className={styles.service}>
              <div className={styles.serviceRow}>
                <div>
                  <strong>{project.domain || project.name}</strong>
                  <small>{[project.websiteType, project.technology, hostingInfo].filter(Boolean).join(" · ")}</small>
                </div>
                <div>
                  <span className={styles.serviceState}>{projectLabels[project.status]}</span>
                  <small>{hosting || project.hostingRenewalDate ? `Hosting hasta ${formatDate(hosting?.dueDate || project.hostingRenewalDate)}` : null}</small>
                </div>
                <Link className={styles.textLink} href={`${edit}#servicio`}>Editar</Link>
              </div>
              {project.hostingRenewalDate && !hosting && project.status !== "FINISHED" && (
                <Link className={styles.textLink} href={`${edit}&renovacion=nueva#renovacion`}>Configurar cobro de hosting</Link>
              )}
              <details className={styles.compactDetails}>
                <summary>Datos del servicio y acceso al hosting</summary>
                <dl className={styles.detailList}>
                  <div><dt>Servicio</dt><dd>{project.name}</dd></div>
                  {project.websiteUrl && (
                    <div><dt>Sitio web</dt><dd><a href={project.websiteUrl} target="_blank" rel="noreferrer">{project.websiteUrl}</a></dd></div>
                  )}
                  {project.domainRenewalDate && <div><dt>Renovación de dominio</dt><dd>{formatDate(project.domainRenewalDate)}</dd></div>}
                  {project.formRecipientEmail && <div><dt>Correo de formularios</dt><dd>{project.formRecipientEmail}</dd></div>}
                  {project.notes && <div><dt>Observaciones</dt><dd>{project.notes}</dd></div>}
                  {access && hasHostingAccessData(access) ? (
                    <>
                      {access.panelUrl && <div><dt>Panel</dt><dd><a href={access.panelUrl} rel="noreferrer" target="_blank">Abrir panel ↗</a></dd></div>}
                      {access.username && <div><dt>Usuario</dt><dd>{access.username}</dd></div>}
                      {access.accountReference && <div><dt>Cuenta</dt><dd>{access.accountReference}</dd></div>}
                      {access.recoveryEmail && <div><dt>Recuperación</dt><dd>{access.recoveryEmail}</dd></div>}
                      {access.credentialReference && <div><dt>Referencia de bóveda</dt><dd>{access.credentialReference}</dd></div>}
                      {access.notes && <div><dt>Notas de acceso</dt><dd>{access.notes}</dd></div>}
                    </>
                  ) : (
                    <div><dt>Acceso</dt><dd><Link className={styles.textLink} href={`${edit}#acceso`}>Agregar datos de hosting</Link></dd></div>
                  )}
                </dl>
              </details>
            </article>
          );
        })}
        {subscriptions.map((subscription) => {
          const state = subscriptionViewStatus(subscription, client.status === "ACTIVE", today);
          const ended = state === "ENDED";
          const payment = subscription.payments[0];
          const cycle = open.find((item) => item.subscriptionId === subscription.id);
          return (
          <article className={styles.serviceRow} key={subscription.id}>
            <div>
              <strong>{subscription.plan.name}</strong>
              <small>
                {cycleLabels[subscription.billingCycle]} · {currency.format(Number(subscription.agreedPrice))} neto
                {subscription.plan.includedRequests > 0 && ` · ${subscription.requestsUsed} de ${subscription.plan.includedRequests} solicitudes`}
              </small>
            </div>
            <div>
              <span className={styles.serviceState}>{planLabels[state]}</span>
              {ended && <small>Finalizó el {formatDate(subscription.endsAt)}</small>}
              {state === "SCHEDULED" && <small>Inicia el {formatDate(subscription.startsAt)}</small>}
              {subscription.renewsAt && state === "ACTIVE" && <small>Renueva el {formatDate(subscription.renewsAt)}</small>}
              {ended && (cycle || payment) && (
                <Link className={styles.textLink} href={cycle ? `#renewal-${cycle.id}` : `/pagos?cobro=${payment.id}#pago-${payment.id}`}>
                  Registrar pago
                </Link>
              )}
            </div>
            <Link className={styles.textLink} href={`/suscripciones/${subscription.id}/editar`}>
              {ended ? "Revisar plan" : "Editar"}
            </Link>
          </article>
          );
        })}
      </section>
      <section className={styles.detailPanel} id="renovaciones">
        <div className={styles.sectionHeading}>
          <h2>Renovaciones</h2>
          <Link className={styles.textLink} href={`${editWith}renovacion=nueva#renovacion`}>Agregar renovación</Link>
        </div>
        {!open.length && <p className={styles.inlineEmpty}>Sin renovaciones pendientes.</p>}
        {open.map((renewal) => {
          const project = projects.find((item) => item.id === renewal.projectId);
          const subscription = subscriptions.find((item) => item.id === renewal.subscriptionId);
          const domain = project?.domain || project?.name || name;
          const reminder = reminderType(renewal.dueDate, today);
          const overdue = reminder === "OVERDUE_NOTICE";
          const sentToday = renewal.notifications.some(
            (notice) => notice.sentOn.toISOString().slice(0, 10) === today,
          );
          const amount = renewal.amount ? currency.format(Number(renewal.amount)) : "Sin monto";
          const edit = subscription
            ? `/suscripciones/${subscription.id}/editar`
            : `${editWith}renovacion=${renewal.id}#renovacion`;
          return (
            <article key={renewal.id} id={`renewal-${renewal.id}`} className={styles.renewal}>
              <div>
                <strong>{renewal.description}</strong>
                <small className={overdue ? styles.overdue : undefined}>
                  {overdue ? "Venció" : "Vence"} el {formatDate(renewal.dueDate)} · {amount} {renewal.amount ? "con IVA" : ""}
                  {renewal.notifications.length ? ` · Último aviso el ${formatDate(renewal.notifications[0].sentAt)}` : ""}
                </small>
              </div>
              <div className={styles.renewalActions}>
                <Link className={styles.textLink} href={edit}>Editar</Link>
                {!subscriptionTermEnded(subscription?.endsAt, today) && <RenewalEmailComposer
                  alreadyNotified={renewal.notifications.length > 0}
                  amount={amount}
                  clientName={name}
                  description={renewal.description}
                  domain={domain}
                  dueDate={formatDate(renewal.dueDate)}
                  mainContactName={client.mainContactName || ""}
                  notificationHistory={renewal.notifications.map((notice) => ({
                    id: notice.id, type: notice.type, label: noticeLabels[notice.type],
                    recipient: notice.recipient, subject: notice.subject, sentAt: formatDate(notice.sentAt),
                  }))}
                  recipient={client.email || ""}
                  reminderLabel={noticeLabels[reminder]}
                  reminderType={reminder}
                  renewalId={renewal.id}
                  returnTo={ficha}
                  sentToday={sentToday}
                  serviceName={subscription?.plan.name || serviceLabels[renewal.type]}
                />}
                <RenewalCompletionForm
                  amount={amount}
                  amountCLP={Number(renewal.amount)}
                  clientName={name}
                  contactName={client.mainContactName || ""}
                  description={renewal.description}
                  domain={domain}
                  recipient={client.email || ""}
                  renewalId={renewal.id}
                  returnTo={ficha}
                />
              </div>
            </article>
          );
        })}
        {previous.length > 0 && (
          <details className={styles.compactDetails}>
            <summary>Historial de renovaciones ({previous.length})</summary>
            {previous.map((renewal) => (
              <div className={styles.serviceRow} key={renewal.id} id={`renewal-${renewal.id}`}>
                <div>
                  <strong>{renewal.description}</strong>
                  <small>{formatDate(renewal.renewedAt || renewal.dueDate)} · {renewal.amount ? currency.format(Number(renewal.amount)) : "Sin monto"}</small>
                </div>
                <span>{openRenewals.includes(renewal.status) ? "Fuera del ciclo actual" : renewalLabels[renewal.status]}</span>
                <Link className={styles.textLink} href={`/renovaciones?renovacion=${renewal.id}#renewal-${renewal.id}`}>Ver detalle</Link>
              </div>
            ))}
          </details>
        )}
      </section>
    </div>
  );
}
