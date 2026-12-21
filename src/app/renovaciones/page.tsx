import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isCurrentCycle, operationalRenewalSelect } from "@/lib/operational-renewals";
import { serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";
import RecordSearch, { searchKey } from "@/app/pagos/RecordSearch";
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

function getRenewalStatusLabel(
  status: string,
) {
  const labels: Record<
    string,
    string
  > = {
    UPCOMING:
      "Próxima",

    NOTIFIED:
      "Notificada",

    PAID:
      "Pagada",

    RENEWED:
      "Renovada",

    EXPIRED:
      "Vencida",

    CANCELLED:
      "Cancelada",
  };

  return labels[status] ?? status;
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

function getReminderInfo(days: number, monthly: boolean) {
  if (monthly) {
    if (days > 7) return { type: "MANUAL" as const, label: "Aviso 7 días antes", className: styles.reminderScheduled };
    if (days > 0) return { type: "FIRST_NOTICE" as const, label: "Primer aviso", className: styles.reminderFirst };
    return { type: "FINAL_NOTICE" as const, label: "Recordatorio final", className: styles.reminderFinal };
  }

  if (days < 0) {
    return {
      type:
        "OVERDUE_NOTICE" as const,

      label:
        "Seguimiento inmediato",

      className:
        styles.reminderExpired,
    };
  }

  if (days <= 7) {
    return {
      type:
        "FINAL_NOTICE" as const,

      label:
        "Recordatorio final",

      className:
        styles.reminderFinal,
    };
  }

  if (days <= 15) {
    return {
      type:
        "SECOND_NOTICE" as const,

      label:
        "Segundo recordatorio",

      className:
        styles.reminderSecond,
    };
  }

  if (days <= 30) {
    return {
      type:
        "FIRST_NOTICE" as const,

      label:
        "Primer aviso",

      className:
        styles.reminderFirst,
    };
  }

  return {
    type:
      "MANUAL" as const,

    label:
      "Programado",

    className:
      styles.reminderScheduled,
  };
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
        id: true, reference: true, status: true, clientId: true,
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
    const payment = paymentsByReference.get(`${row.clientId}:renewal:${row.id}`);
    const paid = payment?.status === "PAID" || Boolean(payment?.flowOrders.length);
    const operational = !paid && isCurrentCycle(row, todayChileKey);
    const days = (Date.parse(serviceDay(row.dueDate)) - today) / 86_400_000;
    const notified = row.status === "NOTIFIED" || Boolean(row.notifiedAt) || row.notifications.length > 0;
    return [{ ...row, payment, paid, operational, days, notified }];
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
  const pending = renewals.filter(matches.pendientes);
  const pendingCount = pending.length;
  const expiredCount = pending.filter(matches.vencidas).length;
  const nextThirtyDaysCount = pendingCount - expiredCount;
  const pendingAmount = pending.reduce((total, row) => total + Number(row.amount), 0);
  const filterOrder: RenewalFilter[] = [
    "pendientes", "sin-aviso", "vencidas", "7", "15", "30", "futuras", "notificadas", "pagadas", "renovadas", "todas",
  ];
  const filters = filterOrder
    .map(value => ({ value, label: filterLabels[value], count: renewals.filter(matches[value]).length }));
  const filteredRenewals = selectedId
    ? renewals.filter(row => row.id === selectedId)
    : renewals.filter(matches[activeFilter]);
  if (activeFilter === "renovadas" || activeFilter === "pagadas") filteredRenewals.reverse();
  const params = new URLSearchParams({ filtro: activeFilter });
  if (query) params.set("buscar", query);
  if (selectedId) params.set("renovacion", selectedId);
  const returnTo = `/renovaciones?${params}`;

  return (
    <main
      className={
        styles.page
      }
    >
      <header
        className={
          styles.header
        }
      >
        <div>
          <h1>Renovaciones</h1>
          <p>Por gestionar incluye las vencidas y las que vencen dentro de 30 días.</p>
        </div>
        <div
          className={
            styles.headerActions
          }
        >
          <Link
            className={
              styles.secondaryButton
            }
            href="/pagos"
          >
            Ver pagos
          </Link>

          <Link
            className={
              styles.secondaryButton
            }
            href="/"
          >
            Volver al dashboard
          </Link>
        </div>
      </header>

      {selectedId && (
        <div className={styles.noticeMessage}>
          Mostrando la renovación seleccionada. <Link href="/renovaciones">Ver todas las pendientes</Link>
        </div>
      )}

      {resolvedSearchParams.resultado === "pago-vinculado" && (
        <div className={styles.successMessage}>Pago del ciclo cerrado registrado en Ventas.</div>
      )}

      {resolvedSearchParams.resultado === "pago-invalido" && (
        <div className={styles.noticeMessage}>
          No se pudo registrar el pago. Revisa el monto y el vínculo con la venta.
        </div>
      )}

      {resolvedSearchParams.resultado === "pago-encolado" && (
        <div className={styles.noticeMessage}>
          Pago registrado. El envío de la confirmación se reintentará automáticamente.
        </div>
      )}

      {resolvedSearchParams.resultado === "pago-por-verificar" && (
        <div className={styles.noticeMessage}>
          Pago registrado. El envío de la confirmación está pendiente de verificación.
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
          Pago registrado. El servidor aceptó la confirmación y quedó guardada en el historial.
        </div>
      )}

      {(resolvedSearchParams.resultado === "renovada-correo-error" ||
        resolvedSearchParams.resultado === "pagada-correo-error") && (
        <div className={styles.noticeMessage}>
          Pago registrado. El envío de la confirmación falló y quedó registrado en el historial.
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

      <section
        className={
          styles.summary
        }
      >
        <article>
          <span>
            Por gestionar
          </span>

          <strong>
            {pendingCount}
          </strong>

          <p>
            Vencidas y próximas durante los siguientes 30 días
          </p>
        </article>

        <article
          className={
            expiredCount > 0
              ? styles.alertCard
              : ""
          }
        >
          <span>
            Renovaciones vencidas
          </span>

          <strong>
            {expiredCount}
          </strong>

          <p>
            Requieren revisión o
            regularización
          </p>
        </article>

        <article>
          <span>
            Próximos 30 días
          </span>

          <strong>
            {nextThirtyDaysCount}
          </strong>

          <p>
            Servicios próximos a
            vencer
          </p>
        </article>

        <article>
          <span>
            Monto por gestionar
          </span>

          <strong
            className={
              styles.amount
            }
          >
            {formatCurrency(
              pendingAmount,
            )}
          </strong>

          <p>
            Vencidas y próximas dentro de 30 días
          </p>
        </article>
      </section>

      <nav
        aria-label="Filtros de renovaciones"
        className={
          styles.filters
        }
      >
        {filters.map(
          (filter) => (
            <Link
              className={`${
                styles.filterButton
              } ${
                !selectedId && activeFilter === filter.value
                  ? styles.activeFilter
                  : ""
              }`}
              aria-current={!selectedId && activeFilter === filter.value ? "page" : undefined}
              prefetch={false}
              href={{ pathname: "/renovaciones", query: { filtro: filter.value, ...(query && { buscar: query }) } }}
              key={
                filter.value
              }
            >
              {filter.label}

              <span>
                {filter.count}
              </span>
            </Link>
          ),
        )}
      </nav>

      <section
        className={
          styles.panel
        }
      >
        <div
          className={
            styles.panelHeader
          }
        >
          <div>
            <h2>Vencimientos</h2>
            <p>{filteredRenewals.length} {filteredRenewals.length === 1 ? "registro" : "registros"}{query && ` para “${query}”`}</p>
          </div>
          <RecordSearch path="/renovaciones" filter={activeFilter} query={query} />
        </div>

        {filteredRenewals.length ===
        0 ? (
          <div
            className={
              styles.emptyState
            }
          >
            <div
              className={
                styles.emptyIcon
              }
            >
              ✓
            </div>

            <h3>
              No existen renovaciones
              para este filtro
            </h3>

            <Link className={styles.viewButton} href="/renovaciones?filtro=todas">Ver todas las renovaciones</Link>
          </div>
        ) : (
          <div
            className={
              styles.tableWrapper
            }
          >
            <table
              className={
                styles.table
              }
            >
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Servicio</th>
                  <th>Vencimiento</th>
                  <th>Avisos</th>
                  <th>Monto</th>
                  <th>Estado</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>

              <tbody>
                {filteredRenewals.map(
                  (renewal) => {
                    const { operational, payment, days: daysDifference } = renewal;
                    const open = isOpenRenewalStatus(renewal.status) && !renewal.paid;
                    const reminderInfo = getReminderInfo(daysDifference, renewal.subscription?.billingCycle === "MONTHLY");
                    const isOverdue =
                      operational &&
                      daysDifference <
                        0 &&
                      open;

                    const isUpcoming =
                      operational &&
                      daysDifference >=
                        0 &&
                      daysDifference <=
                        30 &&
                      open;

                    const canGeneratePayment = operational && Number(renewal.amount) > 0 && !payment;
                    const ended = subscriptionTermEnded(renewal.subscription?.endsAt, todayChileKey);
                    const canNotify = operational;
                    const visualStatus = renewal.paid && renewal.status !== "RENEWED" ? "PAID"
                      : isOverdue ? "EXPIRED" : renewal.status;
                    const canComplete = open && isCurrentCycle(renewal, todayChileKey, true);
                    const missingPayment = ["PAID", "RENEWED"].includes(renewal.status) && !renewal.paid;

                    const generatePaymentWithId =
                      generatePaymentFromRenewal.bind(
                        null,
                        renewal.id,
                      );

                    const serviceName = renewal.subscription?.plan.name || getRenewalTypeLabel(renewal.type);
                    const domain = renewal.project?.domain || renewal.project?.name ||
                      renewal.client.tradeName || renewal.client.businessName;
                    const sentToday = renewal.notifications.some(notice =>
                      notice.sentOn.toISOString().slice(0, 10) === todayChileKey);
                    const latestNotification =
                      renewal
                        .notifications[0] ??
                      null;

                    const deadlineLabel = open
                      ? operational
                        ? getDaysLabel(daysDifference)
                        : "Fuera de operación"
                      : renewal.status === "RENEWED"
                        ? renewal.renewedAt
                          ? `Renovada ${formatDate(
                              renewal.renewedAt,
                            )}`
                          : "Ciclo renovado"
                        : renewal.status === "PAID" || renewal.paid
                          ? "Pago confirmado"
                          : "Ciclo cancelado";
                    const deadlineClass = !open
                      ? styles.deadlineComplete
                      : isOverdue
                        ? styles.deadlineExpired
                        : isUpcoming
                          ? styles.deadlineUpcoming
                          : styles.deadlineNormal;
                    const followUpLabel = !open
                      ? renewal.status === "CANCELLED"
                        ? "Sin seguimiento"
                        : "Completada"
                      : ended ? "Plazo cumplido" : operational
                        ? reminderInfo.label
                        : "Sin acciones";
                    const followUpClass = !open
                      ? styles.reminderComplete
                      : operational
                        ? reminderInfo.className
                        : styles.reminderScheduled;

                    const notificationHistory =
                      renewal.notifications.map(
                        (
                          notification,
                        ) => ({
                          id:
                            notification.id,

                          type:
                            notification.type,

                          label:
                            getReminderTypeLabel(
                              notification.type,
                            ),

                          recipient:
                            notification.recipient,

                          subject:
                            notification.subject,

                          sentAt:
                            formatDateTime(
                              notification.sentAt,
                            ),
                        }),
                      );

                    return (
                      <tr
                        className={
                          isOverdue
                            ? styles.overdueRow
                            : isUpcoming
                              ? styles.upcomingRow
                              : undefined
                        }
                        key={
                          renewal.id
                        }
                        id={`renewal-${renewal.id}`}
                      >
                        <td data-label="Cliente">
                          <Link
                            className={
                              styles.clientLink
                            }
                            href={`/clientes/${renewal.client.id}`}
                          >
                            <strong>
                              {
                                renewal.client
                                  .businessName
                              }
                            </strong>

                            <span>
                              {renewal.client
                                .email ??
                                "Sin correo registrado"}
                            </span>
                            {open && !operational && (
                              <span
                                className={
                                  styles.inactiveLabel
                                }
                              >
                                Cliente o servicio fuera de operación
                              </span>
                            )}
                          </Link>
                        </td>

                        <td data-label="Servicio">
                          <strong
                            className={
                              styles.serviceName
                            }
                          >
                            {serviceName}
                          </strong>

                          <span
                            className={
                              styles.secondaryText
                            }
                          >
                            {
                              renewal.description
                            }
                          </span>
                          {renewal.project && (
                            <span className={styles.secondaryText}>
                              {[domain, renewal.project.hostingCapacity].filter(Boolean).join(" · ")}
                            </span>
                          )}
                        </td>

                        <td data-label="Vencimiento">
                          <strong className={styles.domain}>{formatDate(renewal.dueDate)}</strong>
                          <span
                            className={`${
                              styles.deadline
                            } ${
                              deadlineClass
                            }`}
                          >
                            {deadlineLabel}
                          </span>
                        </td>

                        <td data-label="Avisos">
                          <span
                            className={`${
                              styles.reminder
                            } ${
                              followUpClass
                            }`}
                          >
                            {followUpLabel}
                          </span>

                          <div
                            className={
                              styles.notificationMeta
                            }
                          >
                            <span>
                              {
                                renewal
                                  .notifications
                                  .length
                              }{" "}
                              {renewal
                                .notifications
                                .length ===
                              1
                                ? "aviso"
                                : "avisos"}
                            </span>

                            {latestNotification && (
                              <small>
                                Último:{" "}
                                {formatDate(
                                  latestNotification.sentAt,
                                )}
                              </small>
                            )}
                          </div>
                        </td>

                        <td data-label="Monto">
                          <strong
                            className={
                              styles.price
                            }
                          >
                            {formatCurrency(
                              renewal.amount,
                            )}
                          </strong>
                        </td>

                        <td data-label="Estado">
                          <span
                            className={`${
                              styles.status
                            } ${
                              styles[
                                `status${visualStatus.charAt(0)}${visualStatus.slice(1).toLowerCase()}`
                              ] ?? ""
                            }`}
                          >
                            {renewal.paid
                              ? renewal.status === "RENEWED" ? "Pagada y renovada" : "Pagada"
                              : getRenewalStatusLabel(visualStatus)}
                          </span>
                        </td>

                        <td>
                          <div
                            className={
                              styles.actions
                            }
                          >
                            {(canComplete || missingPayment) && (
                              <RenewalCompletionForm
                                key={`pago-${renewal.updatedAt.toISOString()}`}
                                returnTo={returnTo}
                                recordOnly={missingPayment}
                                amountCLP={Number(renewal.amount)}
                                amount={formatCurrency(
                                  renewal.amount,
                                )}
                                clientName={
                                  renewal.client
                                    .businessName
                                }
                                contactName={
                                  renewal.client
                                    .mainContactName ?? ""
                                }
                                description={
                                  renewal.description
                                }
                                domain={domain}
                                recipient={
                                  renewal.client
                                    .email ?? ""
                                }
                                renewalId={
                                  renewal.id
                                }
                              />
                            )}

                            {canNotify && (
                              <RenewalEmailComposer
                                key={`aviso-${renewal.updatedAt.toISOString()}`}
                                returnTo={returnTo}
                                alreadyNotified={renewal.notified}
                                amount={formatCurrency(
                                  renewal.amount,
                                )}
                                clientName={
                                  renewal
                                    .client
                                    .businessName
                                }
                                description={
                                  renewal.description
                                }
                                domain={
                                  domain
                                }
                                dueDate={formatDate(
                                  renewal.dueDate,
                                )}
                                mainContactName={
                                  renewal
                                    .client
                                    .mainContactName ??
                                  ""
                                }
                                notificationHistory={
                                  notificationHistory
                                }
                                recipient={
                                  renewal
                                    .client
                                    .email ??
                                  ""
                                }
                                reminderLabel={
                                  reminderInfo.label
                                }
                                reminderType={
                                  reminderInfo.type
                                }
                                renewalId={
                                  renewal.id
                                }
                                sentToday={
                                  sentToday
                                }
                                serviceName={
                                  serviceName
                                }
                              />
                            )}

                            {canGeneratePayment ? (
                              <form
                                action={
                                  generatePaymentWithId
                                }
                              >
                                <button
                                  className={
                                    styles.viewButton
                                  }
                                  type="submit"
                                >
                                  Generar cobro
                                </button>
                              </form>
                            ) : payment ? (
                              <Link
                                className={styles.viewButton}
                                href={`/pagos?filtro=todos#pago-${payment.id}`}
                              >
                                {payment.status === "PAID" ? "Ver pago" : "Ver cobro"}
                              </Link>
                            ) : canComplete && !Number(renewal.amount) ? (
                              <Link
                                className={
                                  styles.viewButton
                                }
                                href={renewal.subscriptionId
                                  ? `/suscripciones/${renewal.subscriptionId}/editar`
                                  : `/clientes/${renewal.client.id}/editar?renovacion=${renewal.id}#renovacion`}
                              >
                                Completar monto
                              </Link>
                            ) : null}

                            <Link
                              className={
                                styles.viewButton
                              }
                              href={`/clientes/${renewal.client.id}`}
                            >
                              Ver ficha
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  },
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
