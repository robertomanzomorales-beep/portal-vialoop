import Link from "next/link";
import ConfirmationLink from "@/app/renovaciones/ConfirmationLink";
import RenewalCompletionForm from "@/app/renovaciones/RenewalCompletionForm";
import RenewalEmailComposer from "@/app/renovaciones/RenewalEmailComposer";
import type { Client, Payment } from "@/generated/prisma/client";
import { accessForDisplay, hostingRecord, latestHostingAccess } from "../hosting-store";
import HostingAccess from "./HostingAccess";
import { isCurrentCycle, operationalRenewalSelect } from "@/lib/operational-renewals";
import { chargeForReview, unsettledOrderCount } from "@/lib/subscription-charge";
import { planPeriodPayment } from "@/lib/plan-period";
import { prisma } from "@/lib/prisma";
import { getReminderInfo } from "@/lib/renewal-reminder";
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
  "pago-existente": ["warning", "El período ya tiene un pago registrado. Consulta el último movimiento del servicio."],
  "revisar-abono": ["warning", "Los abonos cambiaron. Abre Registrar pago y selecciona el abono correcto o un ingreso distinto."],
  "pago-invalido": ["danger", "No se pudo registrar el pago. Revisa el monto y el vínculo de venta."],
  "ya-cerrada": ["warning", "Esta renovación ya estaba cerrada."],
  "ciclo-modificado": ["warning", "El ciclo cambió durante la edición. Abre de nuevo la ficha para guardar los cambios."],
};
const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

function paymentHref(id: string) {
  return `/pagos?cobro=${id}#pago-${id}`;
}

function LastPayment({ payment, hosting }: {
  payment?: Pick<Payment, "id" | "amount" | "paidAt">;
  hosting?: boolean;
}) {
  if (!payment) return null;
  return (
    <small>
      {hosting ? "Último pago de hosting" : "Último pago"} ·{" "}
      <Link className={styles.textLink} prefetch={false} href={paymentHref(payment.id)}>
        {currency.format(Number(payment.amount))} · {formatDate(payment.paidAt)}
      </Link>
    </small>
  );
}

export default async function ClientProfile({
  client, service, result, directory, admin, confirmationId,
}: {
  directory: string;
  admin: boolean;
  client: Client;
  service?: string;
  result?: string;
  confirmationId?: string;
}) {
  const clientId = client.id;
  const [projects, subscriptions, renewals, generalAccess, payments] = await Promise.all([
    prisma.project.findMany({
      where: { clientId },
      orderBy: { createdAt: "desc" },
      include: {
        activityLogs: {
          where: { clientId, entityType: "HostingAccess" },
          ...latestHostingAccess,
        },
      },
    }),
    prisma.subscription.findMany({
      where: { clientId },
      orderBy: { createdAt: "desc" },
      include: {
        plan: { select: { name: true, includedRequests: true } },
        payments: { ...pendingPlanPayment, where: { ...pendingPlanPayment.where, clientId } },
      },
    }),
    prisma.renewal.findMany({
      where: { clientId },
      orderBy: { dueDate: "asc" },
      select: {
        ...operationalRenewalSelect,
        amount: true, description: true, renewedAt: true, updatedAt: true,
        notifications: {
          orderBy: { sentAt: "desc" },
          select: { id: true, type: true, recipient: true, subject: true, sentAt: true, sentOn: true },
        },
      },
    }),
    prisma.activityLog.findFirst(hostingRecord(clientId, null)),
    prisma.payment.findMany({
      where: {
        clientId,
        status: { in: ["PAID", "PENDING", "OVERDUE"] },
        AND: [
          { OR: [{ reference: { startsWith: "renewal:" } }, { subscriptionId: { not: null }, status: "PAID" }] },
          { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
        ],
      },
      orderBy: [{ paidAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
      select: {
        id: true, amount: true, paidAt: true, status: true, reference: true, subscriptionId: true,
        _count: unsettledOrderCount,
        flowOrders: { where: { status: "PAID" }, take: 1, select: { id: true } },
      },
    }),
  ]);
  const today = chileDateKey();
  const name = client.tradeName || client.businessName;
  const ficha = `/clientes/${clientId}`;
  const editor = `${ficha}/editar${directory}`;
  const editWith = editor + (directory ? "&" : "?");
  type ServicePayment = (typeof payments)[number];
  const cycles = new Map(renewals.map(row => [`renewal:${row.id}`, row]));
  const charges = new Map<string, ServicePayment>();
  const lastHosting = new Map<string, ServicePayment>();
  const lastPlan = new Map<string, ServicePayment>();
  const isSettled = (payment?: ServicePayment) => payment?.status === "PAID" || Boolean(payment?.flowOrders.length);
  for (const payment of payments) {
    const cycle = payment.reference ? cycles.get(payment.reference) : undefined;
    if (cycle?.status === "CANCELLED") continue;
    if (cycle && (!charges.has(cycle.id) || isSettled(payment) && !isSettled(charges.get(cycle.id)))) {
      charges.set(cycle.id, payment);
    }
    if (payment.status !== "PAID") continue;
    // Un cliente puede tener varios dominios o planes del mismo importe.
    if (cycle?.type === "HOSTING" && cycle.projectId && !lastHosting.has(cycle.projectId)) {
      lastHosting.set(cycle.projectId, payment);
    }
    const planId = cycle ? cycle.subscriptionId : payment.subscriptionId;
    if (planId && !lastPlan.has(planId)) lastPlan.set(planId, payment);
  }
  const open: typeof renewals = [];
  const previous = [];
  const hostingToReview = new Map<string, string>();
  const planToReview = new Map<string, string>();
  for (const row of renewals) {
    const charge = charges.get(row.id);
    const payment = isSettled(charge) ? charge : row.status === "CANCELLED" ? null : planPeriodPayment(row);
    if (!payment && isCurrentCycle(row, today, true)) {
      open.push(row);
      continue;
    }
    if (payment && openRenewals.includes(row.status)) {
      if (row.type === "HOSTING" && row.projectId) hostingToReview.set(row.projectId, payment.id);
      if (row.subscriptionId) planToReview.set(row.subscriptionId, payment.id);
    }
    const missing = !payment && (row.status === "PAID" || row.status === "RENEWED");
    previous.push({ renewal: row, payment, missing });
  }
  previous.reverse();
  const unlinked = previous.filter(row => row.missing).length;
  const message = result && Object.hasOwn(renewalResults, result) ? renewalResults[result] : null;
  const showContract = service && !projects.some(({ name }) => name === service) &&
    !subscriptions.some(({ plan }) => plan.name === service);

  return (
    <div className={styles.profile}>
      {message && (
        <section className={`${styles.actionFeedback} ${styles[`actionFeedback${message[0]}`]}`} role="status">
          <div>
            <strong>{message[1]}</strong>
            <ConfirmationLink id={confirmationId} clientId={clientId} />
          </div>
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
                  <Link href={`${ficha}${directory ? directory + "&" : "?"}vista=correos#redactar`} className={styles.textLink}>{client.email}</Link>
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
      <section id="acceso" className={styles.detailPanel} aria-label="Acceso a hosting">
        <h2>Acceso a hosting</h2>
        {(!projects.length || generalAccess) && (
          <HostingAccess clientId={clientId} projectId={null} label={name} admin={admin}
            version={generalAccess?.id ?? ""} access={accessForDisplay(generalAccess?.metadata, admin)} />
        )}
        {projects.map(project => {
          const log = project.activityLogs[0];
          return (
            <HostingAccess key={project.id} clientId={clientId} projectId={project.id} admin={admin}
              label={project.domain || project.name} domain={project.domain} provider={project.hostingProvider}
              version={log?.id ?? ""} access={accessForDisplay(log?.metadata, admin)} />
          );
        })}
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
          const edit = `${editWith}proyecto=${project.id}`;
          const hosting = open.find((item) => item.projectId === project.id && item.type === "HOSTING");
          const review = hostingToReview.get(project.id);
          const hostingInfo = [project.hostingProvider, project.hostingCapacity].filter(Boolean).join(" · ");
          return (
            <article key={project.id} className={styles.service}>
              <div className={styles.serviceRow}>
                <div>
                  <strong>{project.domain || project.name}</strong>
                  <small>{[project.websiteType, project.technology, hostingInfo].filter(Boolean).join(" · ")}</small>
                  <LastPayment hosting payment={lastHosting.get(project.id)} />
                </div>
                <div>
                  <span className={styles.serviceState}>{projectLabels[project.status]}</span>
                  {hosting ? (
                    <small><Link className={styles.textLink} href={`#renewal-${hosting.id}`}>Hosting hasta {formatDate(hosting.dueDate)}</Link></small>
                  ) : project.hostingRenewalDate && <small>Hosting hasta {formatDate(project.hostingRenewalDate)}</small>}
                </div>
                <Link className={styles.textLink} href={`${edit}#servicio`}>Editar</Link>
              </div>
              {review && <Link className={styles.textLink} prefetch={false} href={paymentHref(review)}>Revisar pago de hosting</Link>}
              {project.hostingRenewalDate && !hosting && !review && project.status !== "FINISHED" && (
                <Link className={styles.textLink} href={`${edit}&renovacion=nueva#renovacion`}>Configurar cobro de hosting</Link>
              )}
              <details className={styles.compactDetails}>
                <summary>Datos del servicio</summary>
                <dl className={styles.detailList}>
                  <div><dt>Servicio</dt><dd>{project.name}</dd></div>
                  {project.websiteUrl && (
                    <div><dt>Sitio web</dt><dd><a href={project.websiteUrl} target="_blank" rel="noreferrer">{project.websiteUrl}</a></dd></div>
                  )}
                  {project.domainRenewalDate && <div><dt>Renovación de dominio</dt><dd>{formatDate(project.domainRenewalDate)}</dd></div>}
                  {project.formRecipientEmail && <div><dt>Correo de formularios</dt><dd>{project.formRecipientEmail}</dd></div>}
                  {project.notes && <div><dt>Observaciones</dt><dd>{project.notes}</dd></div>}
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
          const review = planToReview.get(subscription.id);
          return (
          <article className={styles.serviceRow} key={subscription.id}>
            <div>
              <strong>{subscription.plan.name}</strong>
              <small>
                {cycleLabels[subscription.billingCycle]} · {currency.format(Number(subscription.agreedPrice))} neto
                {subscription.plan.includedRequests > 0 && ` · ${subscription.requestsUsed} de ${subscription.plan.includedRequests} solicitudes`}
              </small>
              <LastPayment payment={lastPlan.get(subscription.id)} />
            </div>
            <div>
              <span className={styles.serviceState}>{planLabels[state]}</span>
              {ended && <small>Finalizó el {formatDate(subscription.endsAt)}</small>}
              {state === "SCHEDULED" && <small>Inicia el {formatDate(subscription.startsAt)}</small>}
              {state === "ACTIVE" && subscription.renewsAt && (cycle || !review) && (
                <small>{cycle ? (
                  <Link className={styles.textLink} href={`#renewal-${cycle.id}`}>Renueva el {formatDate(cycle.dueDate)}</Link>
                ) : `Renueva el ${formatDate(subscription.renewsAt)}`}</small>
              )}
              {ended && cycle && <Link className={styles.textLink} href={`#renewal-${cycle.id}`}>Registrar pago</Link>}
              {review && <small><Link className={styles.textLink} prefetch={false} href={paymentHref(review)}>Revisar pago</Link></small>}
              {!cycle && !review && payment && <small><Link className={styles.textLink} prefetch={false} href={paymentHref(payment.id)}>Ver cobro</Link></small>}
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
          const charge = charges.get(renewal.id);
          const review = chargeForReview(renewal, charge);
          const days = (Date.parse(serviceDay(renewal.dueDate)) - Date.parse(today)) / 86_400_000;
          const reminder = getReminderInfo(days, subscription?.billingCycle === "MONTHLY");
          const overdue = days < 0;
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
                {charge && !review && <Link className={styles.textLink} prefetch={false} href={paymentHref(charge.id)}>Ver cobro</Link>}
                <Link className={styles.textLink} href={edit}>Editar</Link>
                {!subscriptionTermEnded(subscription?.endsAt, today) && <RenewalEmailComposer
                  clientId={clientId}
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
                  reminderLabel={reminder.label}
                  reminderType={reminder.type}
                  renewalId={renewal.id}
                  returnTo={ficha}
                  sentToday={sentToday}
                  serviceName={subscription?.plan.name || serviceLabels[renewal.type]}
                />}
                {review ? (
                  <Link className={styles.textLink} prefetch={false} href={paymentHref(review.id)}>{review.label}</Link>
                ) : (
                  <RenewalCompletionForm
                    renewalVersion={renewal.updatedAt.toISOString()}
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
                )}
              </div>
            </article>
          );
        })}
        {previous.length > 0 && (
          <details className={styles.compactDetails}>
            <summary>
              Historial de renovaciones ({previous.length})
              {unlinked > 0 && ` · ${unlinked} sin pago vinculado`}
            </summary>
            {previous.map(({ renewal, payment, missing }) => {
              const label = payment && payment.status !== "PAID" ? "Pago Flow por conciliar"
                : payment && openRenewals.includes(renewal.status) ? "Pago por conciliar"
                : openRenewals.includes(renewal.status) ? "Fuera del ciclo actual"
                : missing && renewal.status === "PAID" ? "Ciclo cerrado"
                : renewalLabels[renewal.status];
              return (
                <div className={styles.serviceRow} key={renewal.id} id={`renewal-${renewal.id}`}>
                  <div>
                    <strong>{renewal.description}</strong>
                    <small>
                      Vencimiento {formatDate(renewal.dueDate)}
                      {renewal.renewedAt && !payment && ` · Renovada el ${formatDate(renewal.renewedAt)}`}
                      {payment ? (
                        <> · <Link className={styles.textLink} prefetch={false} href={paymentHref(payment.id)}>
                          {payment.status === "PAID" ? `Pago de ${currency.format(Number(payment.amount))} · ${formatDate(payment.paidAt)}` : "Ver pago Flow"}
                        </Link></>
                      ) : renewal.amount && ` · ${currency.format(Number(renewal.amount))}`}
                    </small>
                  </div>
                  <span>{label}{missing && " · Sin pago vinculado"}</span>
                  <Link className={styles.textLink} prefetch={false} href={`/renovaciones?renovacion=${renewal.id}#renewal-${renewal.id}`}>
                    {missing ? "Vincular pago" : "Ver detalle"}
                  </Link>
                </div>
              );
            })}
          </details>
        )}
      </section>
    </div>
  );
}
