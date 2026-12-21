import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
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
    resultado?: string;
    renovacion?: string;
  }>;
};

type RenewalFilter =
  | "pendientes"
  | "todas"
  | "sin-aviso"
  | "vencidas"
  | "7"
  | "15"
  | "30"
  | "futuras"
  | "notificadas"
  | "pagadas"
  | "renovadas";

type ReminderType =
  | "FIRST_NOTICE"
  | "SECOND_NOTICE"
  | "FINAL_NOTICE"
  | "OVERDUE_NOTICE"
  | "MANUAL";

function getStartOfDay() {
  return new Date(`${getChileDateKey()}T00:00:00.000Z`);
}

function getChileDateKey(
  date = new Date(),
) {
  return new Intl.DateTimeFormat(
    "en-CA",
    {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function addDays(
  date: Date,
  days: number,
) {
  const result =
    new Date(date);

  result.setDate(
    result.getDate() + days,
  );

  result.setHours(
    23,
    59,
    59,
    999,
  );

  return result;
}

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

function getDaysDifference(
  dueDate: Date,
  today: Date,
) {
  const dueDay = Date.parse(getChileDateKey(dueDate));
  return Math.round((dueDay - today.getTime()) / 86_400_000);
}

function getDaysLabel(
  dueDate: Date,
  today: Date,
) {
  const days =
    getDaysDifference(
      dueDate,
      today,
    );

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

function getReminderInfo(
  days: number,
) {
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

function isOperationalRenewal(
  renewal: {
    client: { status: string };
    project: { status: string } | null;
    subscription: { status: string } | null;
  },
) {
  const activeProjectStatuses = [
    "DEVELOPMENT",
    "ACTIVE",
    "MAINTENANCE",
  ];

  return (
    renewal.client.status === "ACTIVE" &&
    (!renewal.project ||
      activeProjectStatuses.includes(
        renewal.project.status,
      )) &&
    (!renewal.subscription ||
      renewal.subscription.status === "ACTIVE")
  );
}

function isRenewalVisibleByFilter(
  renewal: {
    dueDate: Date;
    status: string;
    hasPaidPayment: boolean;
    notifications: unknown[];
    client: { status: string };
    project: { status: string } | null;
    subscription: { status: string } | null;
  },

  filter: RenewalFilter,

  today: Date,
) {
  const operational =
    isOperationalRenewal(renewal);

  if (filter === "pendientes") {
    const attentionLimit = addDays(
      today,
      30,
    );

    return (
      operational &&
      isOpenRenewalStatus(renewal.status) &&
      renewal.dueDate <= attentionLimit
    );
  }

  if (
    filter === "todas"
  ) {
    return true;
  }

  if (
    filter === "sin-aviso"
  ) {
    const attentionLimit = addDays(
      today,
      30,
    );

    return (
      operational &&
      isOpenRenewalStatus(
        renewal.status,
      ) &&
      renewal.dueDate <= attentionLimit &&
      renewal.notifications.length === 0
    );
  }

  if (
    filter === "vencidas"
  ) {
    return (
      operational &&
      renewal.dueDate < today &&
      isOpenRenewalStatus(
        renewal.status,
      )
    );
  }

  if (
    filter === "notificadas"
  ) {
    return (
      operational &&
      renewal.status ===
      "NOTIFIED"
    );
  }

  if (filter === "futuras") {
    const attentionLimit = addDays(
      today,
      30,
    );

    return (
      operational &&
      isOpenRenewalStatus(renewal.status) &&
      renewal.dueDate > attentionLimit
    );
  }

  if (filter === "pagadas") {
    return renewal.status === "PAID" || renewal.hasPaidPayment;
  }

  if (
    filter === "renovadas"
  ) {
    return (
      renewal.status ===
      "RENEWED"
    );
  }

  const days =
    Number(filter);

  if (
    [7, 15, 30].includes(
      days,
    )
  ) {
    const limit =
      addDays(
        today,
        days,
      );

    return (
      operational &&
      renewal.dueDate >= today &&
      renewal.dueDate <= limit &&
      isOpenRenewalStatus(
        renewal.status,
      )
    );
  }

  return true;
}

export default async function RenewalsPage({
  searchParams,
}: RenewalsPageProps) {
  const resolvedSearchParams =
    await searchParams;

  await requireUser();
  const reconciliation =
    await reconcileRenewalRecords();

  const allowedFilters: RenewalFilter[] = [
    "pendientes",
    "todas",
    "sin-aviso",
    "vencidas",
    "7",
    "15",
    "30",
    "futuras",
    "notificadas",
    "pagadas",
    "renovadas",
  ];

  const requestedFilter =
    resolvedSearchParams.filtro ??
    "pendientes";

  const activeFilter =
    allowedFilters.includes(
      requestedFilter as RenewalFilter,
    )
      ? (
          requestedFilter as RenewalFilter
        )
      : "pendientes";

  const today =
    getStartOfDay();

  const todayChileKey =
    getChileDateKey();

  const sevenDays =
    addDays(
      today,
      7,
    );

  const fifteenDays =
    addDays(
      today,
      15,
    );

  const thirtyDays =
    addDays(
      today,
      30,
    );

  const [
    renewals,
    generatedPayments,
  ] = await Promise.all([
    prisma.renewal.findMany({
      orderBy: {
        dueDate: "asc",
      },

      include: {
        client: true,

        project: true,

        subscription: {
          include: {
            plan: true,
          },
        },

        notifications: {
          orderBy: {
            sentAt: "desc",
          },
        },
      },
    }),

    prisma.payment.findMany({
      where: {
        reference: { startsWith: "renewal:" },
        status: { in: ["PENDING", "OVERDUE", "PAID"] },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      select: { id: true, reference: true, status: true },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const paymentsByReference = new Map<string, (typeof generatedPayments)[number]>();
  for (const payment of generatedPayments) {
    if (!payment.reference) continue;
    if (!paymentsByReference.has(payment.reference) || payment.status === "PAID") {
      paymentsByReference.set(payment.reference, payment);
    }
  }
  function hasPaidPayment(id: string) {
    return paymentsByReference.get(`renewal:${id}`)?.status === "PAID";
  }

  const operationalRenewals = renewals.filter(
    isOperationalRenewal,
  );
  const pendingCount =
    operationalRenewals.filter((renewal) =>
      isOpenRenewalStatus(renewal.status) &&
      renewal.dueDate <= thirtyDays,
    ).length;

  const futureCount =
    operationalRenewals.filter(
      (renewal) =>
        isOpenRenewalStatus(renewal.status) &&
        renewal.dueDate > thirtyDays,
    ).length;

  const selectedId = resolvedSearchParams.renovacion;
  const filteredRenewals = renewals.filter(renewal =>
    selectedId
      ? selectedId === renewal.id
      : isRenewalVisibleByFilter(
          { ...renewal, hasPaidPayment: hasPaidPayment(renewal.id) },
          activeFilter,
          today,
        ),
  );

  const expiredCount =
    operationalRenewals.filter(
      (renewal) =>
        renewal.dueDate <
          today &&
        isOpenRenewalStatus(
          renewal.status,
        ),
    ).length;

  const withoutNoticeCount =
    operationalRenewals.filter(
      (renewal) =>
        isOpenRenewalStatus(
          renewal.status,
        ) &&
        renewal.dueDate <=
          thirtyDays &&
        renewal.notifications
          .length === 0,
    ).length;

  const nextSevenDaysCount =
    operationalRenewals.filter(
      (renewal) =>
        renewal.dueDate >=
          today &&
        renewal.dueDate <=
          sevenDays &&
        isOpenRenewalStatus(
          renewal.status,
        ),
    ).length;

  const nextFifteenDaysCount =
    operationalRenewals.filter(
      (renewal) =>
        renewal.dueDate >=
          today &&
        renewal.dueDate <=
          fifteenDays &&
        isOpenRenewalStatus(
          renewal.status,
        ),
    ).length;

  const nextThirtyDaysCount =
    operationalRenewals.filter(
      (renewal) =>
        renewal.dueDate >=
          today &&
        renewal.dueDate <=
          thirtyDays &&
        isOpenRenewalStatus(
          renewal.status,
        ),
    ).length;

  const notifiedCount =
    operationalRenewals.filter(
      (renewal) =>
        renewal.status ===
        "NOTIFIED",
    ).length;

  const paidCount = renewals.filter(
    renewal => renewal.status === "PAID" || hasPaidPayment(renewal.id),
  ).length;

  const renewedCount =
    renewals.filter(
      (renewal) =>
        renewal.status ===
        "RENEWED",
    ).length;

  const pendingAmount =
    operationalRenewals
      .filter((renewal) =>
        isOpenRenewalStatus(
          renewal.status,
        ) &&
        renewal.dueDate <=
          thirtyDays,
      )
      .reduce(
        (
          total,
          renewal,
        ) =>
          total +
          Number(
            renewal.amount ?? 0,
          ),

        0,
      );

  const filters: Array<{
    label: string;
    value: RenewalFilter;
    count: number;
  }> = [
    {
      label:
        "Por gestionar",

      value:
        "pendientes",

      count:
        pendingCount,
    },

    {
      label:
        "Sin aviso",

      value:
        "sin-aviso",

      count:
        withoutNoticeCount,
    },

    {
      label:
        "Vencidas",

      value:
        "vencidas",

      count:
        expiredCount,
    },

    {
      label:
        "Próximos 7 días",

      value:
        "7",

      count:
        nextSevenDaysCount,
    },

    {
      label:
        "Próximos 15 días",

      value:
        "15",

      count:
        nextFifteenDaysCount,
    },

    {
      label:
        "Próximos 30 días",

      value:
        "30",

      count:
        nextThirtyDaysCount,
    },

    {
      label:
        "Ciclos futuros",

      value:
        "futuras",

      count:
        futureCount,
    },

    {
      label:
        "Notificadas",

      value:
        "notificadas",

      count:
        notifiedCount,
    },

    {
      label:
        "Pagadas",

      value:
        "pagadas",

      count:
        paidCount,
    },

    {
      label:
        "Renovadas",

      value:
        "renovadas",

      count:
        renewedCount,
    },

    {
      label:
        "Todas",

      value:
        "todas",

      count:
        renewals.length,
    },
  ];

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
          <span
            className={
              styles.eyebrow
            }
          >
            Administración de servicios
          </span>

          <h1>
            Renovaciones
          </h1>

          <p>
            Controla vencimientos,
            prepara recordatorios,
            conserva el historial y
            genera los cobros de los
            servicios administrados
            por Vialoop.
          </p>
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
                activeFilter ===
                filter.value
                  ? styles.activeFilter
                  : ""
              }`}
              href={
                filter.value ===
                "pendientes"
                  ? "/renovaciones"
                  : `/renovaciones?filtro=${filter.value}`
              }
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
            <h2>
              Calendario de vencimientos
            </h2>

            <p>
              Se muestran{" "}
              {
                filteredRenewals.length
              }{" "}
              registros según el filtro
              seleccionado.
            </p>
          </div>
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

            <p>
              Selecciona otro periodo
              o estado para revisar
              los demás registros.
            </p>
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
                    const operational =
                      isOperationalRenewal(
                        renewal,
                      );
                    const open =
                      isOpenRenewalStatus(
                        renewal.status,
                      );
                    const daysDifference =
                      getDaysDifference(
                        renewal.dueDate,
                        today,
                      );

                    const reminderInfo =
                      getReminderInfo(
                        daysDifference,
                      );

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

                    const paymentReference =
                      `renewal:${renewal.id}`;

                    const payment = paymentsByReference.get(paymentReference);
                    const paymentStatus = payment?.status;

                    const canGeneratePayment =
                      operational &&
                      Number(renewal.amount) > 0 &&
                      open &&
                      !paymentStatus;

                    const ended = renewal.subscription?.endsAt && getChileDateKey(renewal.subscription.endsAt) < todayChileKey;
                    const canNotify = operational && open && !ended;

                    const canComplete = open && (operational || (ended && renewal.subscription?.status === "EXPIRED"));
                    const missingPayment = ["PAID", "RENEWED"].includes(renewal.status) && paymentStatus !== "PAID";

                    const generatePaymentWithId =
                      generatePaymentFromRenewal.bind(
                        null,
                        renewal.id,
                      );

                    const serviceName =
                      getRenewalTypeLabel(
                        renewal.type,
                      );

                    const domain =
                      renewal.project
                        ?.domain ??
                      renewal.project
                        ?.name ??
                      "Servicio Vialoop";

                    const sentToday =
                      renewal.notifications.some(
                        (
                          notification,
                        ) =>
                          notification.type ===
                            reminderInfo.type &&
                          notification.sentOn
                            .toISOString()
                            .slice(
                              0,
                              10,
                            ) ===
                            todayChileKey,
                      );

                    const latestNotification =
                      renewal
                        .notifications[0] ??
                      null;

                    const deadlineLabel = open
                      ? operational
                        ? getDaysLabel(
                            renewal.dueDate,
                            today,
                          )
                        : "Fuera de operación"
                      : renewal.status === "RENEWED"
                        ? renewal.renewedAt
                          ? `Renovada ${formatDate(
                              renewal.renewedAt,
                            )}`
                          : "Ciclo renovado"
                        : renewal.status === "PAID"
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
                            {!operational && (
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
                                `status${renewal.status
                                  .charAt(
                                    0,
                                  )
                                  .toUpperCase()}${renewal.status
                                  .slice(
                                    1,
                                  )
                                  .toLowerCase()}`
                              ] ?? ""
                            }`}
                          >
                            {renewal.status === "RENEWED" && paymentStatus === "PAID"
                              ? "Pagada y renovada"
                              : getRenewalStatusLabel(renewal.status)}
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
                                alreadyNotified={
                                  renewal
                                    .notifications
                                    .length >
                                  0
                                }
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
                            ) : canComplete ? (
                              <Link
                                className={
                                  styles.viewButton
                                }
                                href={`/clientes/${renewal.client.id}/editar`}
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
