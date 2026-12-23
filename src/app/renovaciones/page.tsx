import { chargeForReview, unsettledOrderCount } from "@/lib/subscription-charge";
import { planPeriodPayment } from "@/lib/plan-period";
import { getReminderInfo } from "@/lib/renewal-reminder";
import Link from "next/link";
import ConfirmationLink from "./ConfirmationLink";
import RenewalFilters from "./RenewalFilters";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isCurrentCycle, operationalRenewalSelect } from "@/lib/operational-renewals";
import { serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";
import { searchKey } from "@/app/pagos/RecordSearch";
import { reconcileRenewalRecords } from "@/lib/renewal-lifecycle";
import {
  generatePaymentFromRenewal,
} from "./actions";
import RenewalCompletionForm from "./RenewalCompletionForm";
import RenewalEmailComposer from "./RenewalEmailComposer";
import styles from "./renovaciones.module.css";

type RenewalsPageProps = {
  searchParams: Promise<{
    filtro?: string;
    buscar?: string;
    resultado?: string;
    confirmacion?: string;
    renovacion?: string;
  }>;
};

const filterLabels = {
  pendientes: "Por gestionar",
  "sin-aviso": "Sin aviso",
  vencidas: "Vencidas",
  "7": "Próximos 7 días",
  "15": "Próximos 15 días",
  "30": "Próximos 30 días",
  futuras: "Ciclos futuros",
  notificadas: "Notificadas",
  pagadas: "Pagadas",
  renovadas: "Renovadas",
  todas: "Todas",
};
type RenewalFilter = keyof typeof filterLabels;

type ReminderType =
  | "FIRST_NOTICE"
  | "SECOND_NOTICE"
  | "FINAL_NOTICE"
  | "OVERDUE_NOTICE"
  | "MANUAL";

function formatDate(
  date: Date,
) {
  return new Intl.DateTimeFormat(
    "es-CL",
    {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function formatDateTime(
  date: Date,
) {
  return new Intl.DateTimeFormat(
    "es-CL",
    {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function formatCurrency(
  value: unknown,
) {
  if (
    value === null ||
    value === undefined
  ) {
    return "Sin monto";
  }

  const amount =
    Number(value);

  if (
    !Number.isFinite(
      amount,
    )
  ) {
    return "Sin monto";
  }

  return new Intl.NumberFormat(
    "es-CL",
    {
      style: "currency",
      currency: "CLP",
      maximumFractionDigits: 0,
    },
  ).format(amount);
}

function getRenewalTypeLabel(
  type: string,
) {
  const labels: Record<
    string,
    string
  > = {
    DOMAIN:
      "Dominio",

    HOSTING:
      "Hosting",

    EMAIL:
      "Correo",

    SSL:
      "Certificado SSL",

    SUBSCRIPTION:
      "Suscripción",

    ADDITIONAL_SERVICE:
      "Servicio adicional",
  };

  return labels[type] ?? type;
}

function getReminderTypeLabel(
  type: ReminderType,
) {
  const labels: Record<
    ReminderType,
    string
  > = {
    FIRST_NOTICE:
      "Primer aviso",

    SECOND_NOTICE:
      "Segundo recordatorio",

    FINAL_NOTICE:
      "Recordatorio final",

    OVERDUE_NOTICE:
      "Seguimiento vencido",

    MANUAL:
      "Aviso manual",
  };

  return labels[type];
}

function getDaysLabel(days: number) {
  if (days < 0) {
    const overdueDays =
      Math.abs(days);

    return overdueDays === 1
      ? "Vencida hace 1 día"
      : `Vencida hace ${overdueDays} días`;
  }

  if (days === 0) {
    return "Vence hoy";
  }

  if (days === 1) {
    return "Vence mañana";
  }

  return `Faltan ${days} días`;
}

function isOpenRenewalStatus(
  status: string,
) {
  return [
    "UPCOMING",
    "NOTIFIED",
    "EXPIRED",
  ].includes(status);
}

export default async function RenewalsPage({
  searchParams,
}: RenewalsPageProps) {
  const resolvedSearchParams =
    await searchParams;

  await requireUser();
  const reconciliation =
    await reconcileRenewalRecords();

  const requestedFilter = resolvedSearchParams.filtro;
  const activeFilter = typeof requestedFilter === "string" && Object.hasOwn(filterLabels, requestedFilter)
    ? requestedFilter as RenewalFilter : "pendientes";
  const selectedId = resolvedSearchParams.renovacion;
  const query = typeof resolvedSearchParams.buscar === "string" ? resolvedSearchParams.buscar.trim().slice(0, 120) : "";
  const term = searchKey(query);
  const todayChileKey = serviceDay(new Date());
  const today = Date.parse(todayChileKey);

  const [records, generatedPayments] = await Promise.all([
    prisma.renewal.findMany({
      orderBy: { dueDate: "asc" },
      select: {
        ...operationalRenewalSelect,
        description: true, amount: true, renewedAt: true, notifiedAt: true, updatedAt: true,
        client: { select: {
          ...operationalRenewalSelect.client.select,
          id: true, businessName: true, tradeName: true, email: true, mainContactName: true,
        } },
        project: { select: {
          ...operationalRenewalSelect.project.select,
          domain: true, name: true, hostingCapacity: true,
        } },
        subscription: { select: {
          ...operationalRenewalSelect.subscription.select,
          billingCycle: true, plan: { select: { name: true } },
        } },
        notifications: {
          select: { id: true, type: true, recipient: true, subject: true, sentOn: true, sentAt: true },
          orderBy: { sentAt: "desc" },
        },
      },
    }),
    prisma.payment.findMany({
      where: {
        reference: { startsWith: "renewal:" },
        status: { in: ["PENDING", "OVERDUE", "PAID"] },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      select: {
        id: true, reference: true, status: true, clientId: true, _count: unsettledOrderCount,
        flowOrders: { where: { status: "PAID" }, take: 1, select: { id: true } },
      },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const paymentsByReference = new Map<string, (typeof generatedPayments)[number]>();
  for (const payment of generatedPayments) {
    const key = `${payment.clientId}:${payment.reference}`;
    if (!paymentsByReference.has(key) || payment.status === "PAID" || payment.flowOrders.length) {
      paymentsByReference.set(key, payment);
    }
  }
  const renewals = records.flatMap(row => {
    if (term && !searchKey([
      row.client.businessName, row.client.tradeName, row.client.email, row.description,
      row.project?.domain, row.project?.name, row.subscription?.plan.name,
    ].join(" ")).includes(term)) return [];
    const direct = paymentsByReference.get(`${row.clientId}:renewal:${row.id}`);
    const periodPayment = row.status === "CANCELLED" ? null : planPeriodPayment(row);
    const payment = direct?.status === "PAID" || direct?.flowOrders.length ? direct : periodPayment ?? direct;
    const paid = payment?.status === "PAID" || Boolean(payment?.flowOrders.length);
    const operational = !paid && isCurrentCycle(row, todayChileKey);
    const review = operational ? chargeForReview(row, direct) : null;
    const days = (Date.parse(serviceDay(row.dueDate)) - today) / 86_400_000;
    const notified = row.status === "NOTIFIED" || Boolean(row.notifiedAt) || row.notifications.length > 0;
    return [{ ...row, payment, paid, operational, days, notified, review, coveredByPlan: Boolean(periodPayment && payment === periodPayment) }];
  });
  type Row = (typeof renewals)[number];
  const matches: Record<RenewalFilter, (row: Row) => boolean> = {
    pendientes: row => row.operational && row.days <= 30,
    "sin-aviso": row => row.operational && row.days <= 30 && !row.notified,
    vencidas: row => row.operational && row.days < 0,
    "7": row => row.operational && row.days >= 0 && row.days <= 7,
    "15": row => row.operational && row.days >= 0 && row.days <= 15,
    "30": row => row.operational && row.days >= 0 && row.days <= 30,
    futuras: row => row.operational && row.days > 30,
    notificadas: row => row.operational && row.notified,
    pagadas: row => row.status === "PAID" || row.paid,
    renovadas: row => row.status === "RENEWED",
    todas: () => true,
  };
  const quickFilters: RenewalFilter[] = ["pendientes", "vencidas", "30", "sin-aviso"];
  const filterOrder: RenewalFilter[] = [
    "pendientes", "sin-aviso", "vencidas", "7", "15", "30", "futuras", "notificadas", "pagadas", "renovadas", "todas",
  ];
  const filters = filterOrder.map(value => {
    const rows = renewals.filter(matches[value]);
    return {
      value, label: filterLabels[value], count: rows.length,
      total: rows.reduce((sum, row) => sum + Number(row.amount), 0),
    };
  });
  const filteredRenewals = selectedId
    ? renewals.filter(row => row.id === selectedId)
    : renewals.filter(matches[activeFilter]);
  if (activeFilter === "renovadas" || activeFilter === "pagadas") filteredRenewals.reverse();
  const params = new URLSearchParams({ filtro: activeFilter });
  if (query) params.set("buscar", query);
  if (selectedId) params.set("renovacion", selectedId);
  const returnTo = `/renovaciones?${params}`;

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1>Renovaciones</h1>
          <p>Por gestionar incluye los vencimientos atrasados y los próximos 30 días.</p>
        </div>
        <div className={styles.headerActions}>
          <Link className={styles.textLink} href="/">Volver al dashboard</Link>
          <Link className={styles.secondaryButton} href="/pagos">Ver pagos</Link>
        </div>
      </header>

      {selectedId && (
        <Link className={styles.backLink} href="/renovaciones">← Ver todas las pendientes</Link>
      )}

      {resolvedSearchParams.resultado === "pago-vinculado" && (
        <div className={styles.successMessage}>Pago del ciclo cerrado registrado en Ventas.</div>
      )}

      {resolvedSearchParams.resultado === "pago-existente" && (
        <div role="status" className={styles.noticeMessage}>
          El período ya tiene un pago registrado. Puedes consultar el movimiento en Pagos y hosting.
        </div>
      )}
      {resolvedSearchParams.resultado === "revisar-abono" && (
        <div role="alert" className={styles.noticeMessage}>
          Los abonos de Ventas cambiaron. Abre Registrar pago para elegir el abono correcto o confirmar un ingreso distinto.
        </div>
      )}

      {resolvedSearchParams.resultado === "pago-invalido" && (
        <div className={styles.noticeMessage}>
          No se pudo registrar el pago. Revisa el monto y el vínculo con la venta.
        </div>
      )}

      {resolvedSearchParams.resultado === "pago-encolado" && (
        <div className={styles.noticeMessage}>
          Pago registrado. El envío de la confirmación se reintentará automáticamente.{" "}
          <ConfirmationLink id={resolvedSearchParams.confirmacion} />
        </div>
      )}

      {resolvedSearchParams.resultado === "pago-por-verificar" && (
        <div className={styles.noticeMessage}>
          Pago registrado. El envío de la confirmación está pendiente de verificación.{" "}
          <ConfirmationLink id={resolvedSearchParams.confirmacion} />
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "enviada" && (
        <div
          className={
            styles.successMessage
          }
        >
          El correo fue enviado
          correctamente y quedó
          registrado en el historial
          de la renovación.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "error-envio" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          El servidor no confirmó el envío. Consulta el historial del cliente antes de repetir el aviso.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "duplicada" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          Este tipo de recordatorio ya
          fue enviado hoy. No se creó
          un aviso duplicado.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "renovada" && (
        <div className={styles.successMessage}>
          El pago quedó confirmado, el ciclo se cerró
          como renovado y sus avisos pendientes fueron
          detenidos.
        </div>
      )}

      {(resolvedSearchParams.resultado === "renovada-confirmada" ||
        resolvedSearchParams.resultado === "pagada-confirmada") && (
        <div className={styles.successMessage}>
          Pago registrado. El servidor aceptó la confirmación y quedó guardada en el historial.{" "}
          <ConfirmationLink id={resolvedSearchParams.confirmacion} />
        </div>
      )}

      {(resolvedSearchParams.resultado === "renovada-correo-error" ||
        resolvedSearchParams.resultado === "pagada-correo-error") && (
        <div className={styles.noticeMessage}>
          Pago registrado. El envío de la confirmación falló y quedó registrado en el historial.{" "}
          <ConfirmationLink id={resolvedSearchParams.confirmacion} />
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "ya-cerrada" && (
        <div className={styles.noticeMessage}>
          Esta renovación ya estaba cerrada.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "pagada" && (
        <div className={styles.successMessage}>
          El pago quedó confirmado y este vencimiento
          fue cerrado sin crear un nuevo ciclo.
        </div>
      )}

      {reconciliation.errors > 0 && (
        <div role="alert" className={styles.noticeMessage}>
          Quedaron pagos por conciliar. Verifica sus registros antes de generar nuevos cobros.
        </div>
      )}

      {reconciliation.reconciled > 0 && (
        <div className={styles.successMessage}>
          Se regularizaron automáticamente{" "}
          {reconciliation.reconciled} renovación
          {reconciliation.reconciled === 1 ? "" : "es"}
          {" "}que ya tenían pago o una fecha vigente
          confirmada.
        </div>
      )}

      {!selectedId && (
        <nav className={styles.summary} aria-label="Filtros rápidos de renovaciones">
          {quickFilters.map(value => {
            const filter = filters.find(item => item.value === value)!;
            return (
              <Link
                key={value}
                href={{ pathname: "/renovaciones", query: { filtro: value, ...(query && { buscar: query }) } }}
                prefetch={false}
                aria-current={activeFilter === value ? "page" : undefined}
                className={value === "vencidas" && filter.count ? styles.overdue : undefined}
              >
                <span>{filter.label}</span>
                <strong>{filter.count}</strong>
                <small>{formatCurrency(filter.total)}</small>
              </Link>
            );
          })}
        </nav>
      )}

      <section className={styles.panel} aria-labelledby="renewal-list">
        <div className={styles.panelHeader}>
          <h2 id="renewal-list">
            {selectedId ? "Renovación seleccionada" : "Vencimientos"}
            <span>{filteredRenewals.length}</span>
          </h2>
          <RenewalFilters filters={filters} activeFilter={activeFilter} query={query} />
        </div>
        {!filteredRenewals.length ? (
          <div className={styles.emptyState}>
            <h3>{selectedId
              ? "La renovación seleccionada ya no está disponible"
              : query ? "Sin coincidencias en este filtro" : "Sin renovaciones en este filtro"}</h3>
            <Link className={styles.textLink} href="/renovaciones?filtro=todas">Ver todas las renovaciones</Link>
          </div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Cliente</th>
                <th scope="col">Servicio</th>
                <th scope="col">Vencimiento</th>
                <th scope="col">Último aviso</th>
                <th scope="col">Total con IVA</th>
                <th scope="col">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filteredRenewals.map(renewal => {
                const { operational, payment, days, client, subscription, project } = renewal;
                const open = isOpenRenewalStatus(renewal.status) && !renewal.paid;
                const canComplete = open && isCurrentCycle(renewal, todayChileKey, true);
                const missingPayment = ["PAID", "RENEWED"].includes(renewal.status) && !renewal.paid;
                const ended = subscriptionTermEnded(subscription?.endsAt, todayChileKey);
                const reminderInfo = getReminderInfo(days, subscription?.billingCycle === "MONTHLY");
                const domain = project?.domain || project?.name || client.tradeName || client.businessName;
                const serviceName = subscription?.plan.name || getRenewalTypeLabel(renewal.type);
                const service = [serviceName, renewal.type === "HOSTING" && project?.hostingCapacity].filter(Boolean).join(" · ");
                const description = renewal.description.trim();
                const showProject = project && !searchKey(description).includes(searchKey(domain));
                const latest = renewal.notifications[0];
                const lastNotice = latest?.sentAt ?? renewal.notifiedAt;
                const sentToday = renewal.notifications.some(notice => notice.sentOn.toISOString().slice(0, 10) === todayChileKey);
                const closedLabel = renewal.status === "CANCELLED" ? "Cancelada"
                  : renewal.status === "RENEWED" ? (renewal.paid ? "Pagada y renovada" : "Renovada")
                  : "Pagada";
                const deadlineLabel = renewal.coveredByPlan ? "Cuota pagada en el plan" : !open ? closedLabel : operational ? getDaysLabel(days)
                  : ended ? "Plazo cumplido" : "Fuera de operación";
                const deadlineStyle = operational && days < 0 ? styles.overdue
                  : operational && days <= 7 ? styles.dueSoon
                  : !open && renewal.status !== "CANCELLED" ? styles.completed : undefined;
                const history = renewal.notifications.map(notice => ({
                  id: notice.id,
                  type: notice.type,
                  label: getReminderTypeLabel(notice.type),
                  recipient: notice.recipient,
                  subject: notice.subject,
                  sentAt: formatDateTime(notice.sentAt),
                }));
                const commonFields = {
                  renewalId: renewal.id,
                  returnTo,
                  clientName: client.businessName,
                  recipient: client.email ?? "",
                  domain,
                  description: renewal.description,
                  amount: formatCurrency(renewal.amount),
                };

                return (
                  <tr key={renewal.id} id={`renewal-${renewal.id}`}>
                    <td className={styles.client}>
                      <Link className={styles.clientLink} href={`/clientes/${client.id}`} prefetch={false}>
                        {client.tradeName || client.businessName}
                      </Link>
                      <span className={styles.subtext}>{client.email || "Sin correo registrado"}</span>
                    </td>
                    <td className={styles.service}>
                      <strong>{service}</strong>
                      {description && description !== service && (
                        <span className={styles.subtext}>{description}</span>
                      )}
                      {showProject && <span className={styles.subtext}>{domain}</span>}
                    </td>
                    <td className={styles.due} data-label="Vencimiento">
                      <time dateTime={serviceDay(renewal.dueDate)}>{formatDate(renewal.dueDate)}</time>
                      <span className={`${styles.subtext} ${deadlineStyle ?? ""}`}>{deadlineLabel}</span>
                      {renewal.renewedAt && <span className={styles.subtext}>Renovada el {formatDate(renewal.renewedAt)}</span>}
                    </td>
                    <td className={styles.notice} data-label="Último aviso">
                      {lastNotice ? (
                        <Link
                          className={styles.textLink}
                          href={{
                            pathname: "/hosting/correos",
                            query: { cliente: client.id, clase: "renovacion", ...(latest && { buscar: latest.subject.slice(0, 150) }) },
                            hash: latest ? `aviso-${latest.id}` : "historial",
                          }}
                          title={latest ? `${latest.subject} · ${latest.recipient}` : "Ver historial de correos"}
                          prefetch={false}
                        >
                          {sentToday ? "Hoy" : formatDate(lastNotice)}
                        </Link>
                      ) : <span>{renewal.notified ? "Sin fecha" : "Sin aviso"}</span>}
                      {latest && <span className={styles.subtext}>{getReminderTypeLabel(latest.type)} · {history.length}</span>}
                    </td>
                    <td className={styles.amount} data-label="Total con IVA">
                      <strong>{commonFields.amount}</strong>
                      {missingPayment && <span className={styles.subtext}>Falta vincular pago</span>}
                    </td>
                    <td className={styles.actionsCell}>
                      <div className={styles.actions}>
                        {renewal.review ? (
                          <Link className={styles.completeAction} prefetch={false}
                            href={`/pagos?cobro=${renewal.review.id}#pago-${renewal.review.id}`}>
                            {renewal.review.label}
                          </Link>
                        ) : (canComplete || missingPayment) && (
                          <RenewalCompletionForm
                            key={`pago-${renewal.updatedAt.toISOString()}`}
                            renewalVersion={renewal.updatedAt.toISOString()}
                            {...commonFields}
                            recordOnly={missingPayment}
                            amountCLP={Number(renewal.amount)}
                            contactName={client.mainContactName ?? ""}
                          />
                        )}
                        {operational && (
                          <RenewalEmailComposer
                            key={`aviso-${renewal.updatedAt.toISOString()}`}
                            {...commonFields}
                            clientId={client.id}
                            alreadyNotified={renewal.notified}
                            dueDate={formatDate(renewal.dueDate)}
                            mainContactName={client.mainContactName ?? ""}
                            notificationHistory={history}
                            reminderLabel={reminderInfo.label}
                            reminderType={reminderInfo.type}
                            sentToday={sentToday}
                            serviceName={serviceName}
                          />
                        )}
                      </div>
                      <div className={styles.tools}>
                        {renewal.review ? null : operational && Number(renewal.amount) > 0 && !payment ? (
                          <form action={generatePaymentFromRenewal.bind(null, renewal.id)}>
                            <button className={styles.textLink} type="submit">Generar cobro</button>
                          </form>
                        ) : payment ? (
                          <Link className={styles.textLink} prefetch={false} href={`/pagos?cobro=${payment.id}#pago-${payment.id}`}>
                            {renewal.paid ? "Ver pago" : "Ver cobro"}
                          </Link>
                        ) : canComplete && !Number(renewal.amount) ? (
                          <Link className={styles.textLink} href={renewal.subscriptionId
                            ? `/suscripciones/${renewal.subscriptionId}/editar`
                            : `/clientes/${client.id}/editar?renovacion=${renewal.id}#renovacion`}>
                            Completar monto
                          </Link>
                        ) : null}
                        <Link className={styles.textLink} prefetch={false} href={`/clientes/${client.id}`}>Ver ficha</Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
