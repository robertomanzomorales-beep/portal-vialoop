import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { openSubscriptionCycle, pendingPlanPayment, serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";
import styles from "./suscripciones.module.css";

type SubscriptionsPageProps = {
  searchParams: Promise<{
    estado?: string;
    q?: string;
    resultado?: string;
  }>;
};

type StatusFilter =
  | "todas"
  | "ACTIVE"
  | "PENDING"
  | "SUSPENDED"
  | "CANCELLED"
  | "EXPIRED";

function formatCurrency(
  value: unknown,
) {
  const amount = Number(value);

  if (!Number.isFinite(amount)) {
    return "Sin monto";
  }

  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatDate(
  date: Date | null | undefined,
) {
  if (!date) {
    return "Sin fecha";
  }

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

function normalizeSearch(
  value: string | null | undefined,
) {
  return (value ?? "")
    .trim()
    .toLocaleLowerCase("es-CL");
}

function getStatusLabel(
  status: string,
) {
  const labels: Record<string, string> = {
    ACTIVE: "Activa",
    PENDING: "Pendiente",
    SUSPENDED: "Suspendida",
    CANCELLED: "Cancelada",
    EXPIRED: "Vencida",
  };

  return labels[status] ?? status;
}

function getStatusClass(
  status: string,
) {
  const classes: Record<string, string> = {
    ACTIVE: styles.statusActive,
    PENDING: styles.statusPending,
    SUSPENDED:
      styles.statusSuspended,
    CANCELLED:
      styles.statusCancelled,
    EXPIRED: styles.statusExpired,
  };

  return (
    classes[status] ??
    styles.statusPending
  );
}

function getCycleLabel(
  cycle: string,
) {
  const labels: Record<string, string> = {
    MONTHLY: "Mensual",
    SEMIANNUAL: "Semestral",
    ANNUAL: "Anual",
  };

  return labels[cycle] ?? cycle;
}

function buildFilterHref({
  status,
  query,
}: {
  status: StatusFilter;
  query: string;
}) {
  const params =
    new URLSearchParams();

  if (status !== "todas") {
    params.set("estado", status);
  }

  if (query) {
    params.set("q", query);
  }

  const search = params.toString();

  return search
    ? `/suscripciones?${search}`
    : "/suscripciones";
}

export default async function SubscriptionsPage({
  searchParams,
}: SubscriptionsPageProps) {
  const resolvedSearchParams =
    await searchParams;

  const allowedStatuses: StatusFilter[] = [
    "todas",
    "ACTIVE",
    "PENDING",
    "SUSPENDED",
    "CANCELLED",
    "EXPIRED",
  ];

  const requestedStatus =
    resolvedSearchParams.estado ??
    "todas";

  const activeStatus =
    allowedStatuses.includes(
      requestedStatus as StatusFilter,
    )
      ? (requestedStatus as StatusFilter)
      : "todas";

  const searchQuery = normalizeSearch(
    resolvedSearchParams.q,
  );

  const live = process.env.AUTO_RENEWAL_MODE?.trim().toLowerCase() === "live";
  const todayKey = serviceDay(new Date());
  const records =
    await prisma.subscription.findMany({
      orderBy: [{ renewsAt: "asc" }, { createdAt: "desc" }],
      include: {
        client: true,
        project: true,
        plan: true,
        payments: pendingPlanPayment,
        renewals: {
          where: openSubscriptionCycle,
          orderBy: { dueDate: "asc" },
          take: 1,
          select: { id: true, dueDate: true, amount: true, notifiedAt: true },
        },
      },
    });

  const subscriptions = records.map((record) => {
    const ended = record.status !== "CANCELLED" && subscriptionTermEnded(record.endsAt, todayKey);
    return { ...record, ended, status: ended ? "EXPIRED" as const : record.status };
  });
  const filteredSubscriptions =
    subscriptions.filter(
      (subscription) => {
        const matchesStatus =
          activeStatus === "todas" ||
          subscription.status ===
            activeStatus;

        const values = [
          subscription.client
            .businessName,
          subscription.client
            .tradeName,
          subscription.client.email,
          subscription.project?.name,
          subscription.project?.domain,
          subscription.plan.name,
          subscription.ended ? "Plazo cumplido" : "",
          getCycleLabel(
            subscription.billingCycle,
          ),
          getStatusLabel(
            subscription.status,
          ),
        ];

        const matchesSearch =
          !searchQuery ||
          values.some((value) =>
            normalizeSearch(
              value,
            ).includes(searchQuery),
          );

        return (
          matchesStatus &&
          matchesSearch
        );
      },
    );

  const today = new Date(todayKey);

  const nextThirtyDays =
    new Date(today);

  nextThirtyDays.setDate(
    nextThirtyDays.getDate() + 30,
  );

  nextThirtyDays.setHours(
    23,
    59,
    59,
    999,
  );

  const activeCount =
    subscriptions.filter(
      (subscription) =>
        subscription.status ===
        "ACTIVE",
    ).length;

  const pendingCount =
    subscriptions.filter(
      (subscription) =>
        subscription.status ===
        "PENDING",
    ).length;

  const upcomingRenewalCount =
    subscriptions.filter(
      (subscription) =>
        subscription.renewsAt &&
        subscription.renewsAt >=
          today &&
        subscription.renewsAt <=
          nextThirtyDays &&
        [
          "ACTIVE",
          "PENDING",
        ].includes(
          subscription.status,
        ),
    ).length;

  const filters: Array<{
    label: string;
    value: StatusFilter;
    count: number;
  }> = [
    {
      label: "Todas",
      value: "todas",
      count:
        subscriptions.length,
    },
    {
      label: "Activas",
      value: "ACTIVE",
      count: activeCount,
    },
    {
      label: "Pendientes",
      value: "PENDING",
      count: pendingCount,
    },
    {
      label: "Suspendidas",
      value: "SUSPENDED",
      count:
        subscriptions.filter(
          (subscription) =>
            subscription.status ===
            "SUSPENDED",
        ).length,
    },
    {
      label: "Canceladas",
      value: "CANCELLED",
      count:
        subscriptions.filter(
          (subscription) =>
            subscription.status ===
            "CANCELLED",
        ).length,
    },
    {
      label: "Vencidas",
      value: "EXPIRED",
      count:
        subscriptions.filter(
          (subscription) =>
            subscription.status ===
            "EXPIRED",
        ).length,
    },
  ];

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <span
            className={styles.eyebrow}
          >
            Servicios recurrentes
          </span>

          <h1>Suscripciones</h1>

          <p>
            Revisa cada vencimiento, registra un pago o vincula una venta existente.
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
            href="/planes"
          >
            Ver planes
          </Link>

          <Link
            className={
              styles.primaryButton
            }
            href="/suscripciones/nuevo"
          >
            Nueva suscripción
          </Link>
        </div>
      </header>

      {!live && (
        <div className={styles.warningMessage}>
          Los avisos automáticos a clientes están desactivados. Puedes enviar un aviso desde la renovación.
        </div>
      )}
      <section className={styles.summary}>
        <article>
          <span>
            Suscripciones registradas
          </span>

          <strong>
            {subscriptions.length}
          </strong>

          <p>
            Total almacenado en el sistema
          </p>
        </article>

        <article>
          <span>
            Suscripciones activas
          </span>

          <strong>
            {activeCount}
          </strong>

          <p>
            Servicios actualmente vigentes
          </p>
        </article>

        <article>
          <span>
            Suscripciones pendientes
          </span>

          <strong>
            {pendingCount}
          </strong>

          <p>
            Pendientes de activación
          </p>
        </article>

        <article>
          <span>
            Próximas renovaciones
          </span>

          <strong>
            {upcomingRenewalCount}
          </strong>

          <p>
            Durante los próximos 30 días
          </p>
        </article>
      </section>

      <section
        className={styles.controls}
      >
        <form
          className={styles.searchForm}
          method="get"
        >
          {activeStatus !==
            "todas" && (
            <input
              name="estado"
              type="hidden"
              value={activeStatus}
            />
          )}

          <label
            className={
              styles.searchField
            }
          >
            <span>
              Buscar suscripción
            </span>

            <div
              className={
                styles.searchRow
              }
            >
              <input
                defaultValue={
                  resolvedSearchParams.q ??
                  ""
                }
                name="q"
                placeholder="Cliente, dominio, proyecto o plan"
                type="search"
              />

              <button type="submit">
                Buscar
              </button>

              {(searchQuery ||
                activeStatus !==
                  "todas") && (
                <Link href="/suscripciones">
                  Limpiar
                </Link>
              )}
            </div>
          </label>
        </form>

        <nav
          className={styles.filters}
        >
          {filters.map((filter) => (
            <Link
              className={`${styles.filterButton} ${
                activeStatus ===
                filter.value
                  ? styles.activeFilter
                  : ""
              }`}
              href={buildFilterHref({
                status: filter.value,
                query: searchQuery,
              })}
              key={filter.value}
            >
              {filter.label}

              <span>
                {filter.count}
              </span>
            </Link>
          ))}
        </nav>
      </section>

      <section
        className={styles.panel}
      >
        <div
          className={
            styles.panelHeader
          }
        >
          <div>
            <h2>
              Registro de suscripciones
            </h2>

            <p>
              {filteredSubscriptions.length} {filteredSubscriptions.length === 1 ? "suscripción" : "suscripciones"}
            </p>
          </div>
        </div>

        {filteredSubscriptions.length ===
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
              +
            </div>

            <h3>
              No existen suscripciones
              para este filtro
            </h3>

            <p>
              Registra una nueva
              suscripción o modifica los
              filtros seleccionados.
            </p>

            <Link
              className={
                styles.primaryButton
              }
              href="/suscripciones/nuevo"
            >
              Crear suscripción
            </Link>
          </div>
        ) : (
          <div
            className={
              styles.tableWrapper
            }
          >
            <table
              className={styles.table}
            >
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Plan y ciclo</th>
                  <th>Cuota</th>
                  <th>Vencimiento</th>
                  <th>Estado</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filteredSubscriptions.map((subscription) => {
                  const cycle = subscription.renewals[0];
                  const active = subscription.status === "ACTIVE" && subscription.client.status === "ACTIVE";
                  const payment = subscription.payments[0];
                  const outstanding = cycle ?? payment;
                  const dueDate = outstanding?.dueDate ?? (subscription.ended ? subscription.endsAt : subscription.renewsAt);
                  const overdue = (active || outstanding) && dueDate && serviceDay(dueDate) < todayKey;
                  const net = Number(subscription.agreedPrice);
                  const total = outstanding?.amount ?? (net + Math.round(net * 0.19));
                  const editPath = `/suscripciones/${subscription.id}/editar`;
                  return (
                    <tr key={subscription.id}>
                      <td>
                        <Link className={styles.clientLink} href={`/clientes/${subscription.clientId}`}>
                          <strong>{subscription.client.businessName}</strong>
                          <span>{subscription.client.email || "Sin correo"}</span>
                        </Link>
                      </td>
                      <td>
                        <div className={styles.planCell}>
                          <strong>{subscription.plan.name}</strong>
                          <span>{getCycleLabel(subscription.billingCycle)}
                            {subscription.project && ` · ${subscription.project.domain || subscription.project.name}`}</span>
                          {subscription.plan.includedRequests > 0 && (
                            <span>{subscription.requestsUsed}/{subscription.plan.includedRequests} solicitudes</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <strong className={styles.price}>{formatCurrency(total)}</strong>
                        <span className={styles.secondaryText}>
                          {formatCurrency(Math.round(Number(total) / 1.19))} netos
                        </span>
                      </td>
                      <td>
                        <strong className={overdue ? styles.pastDue : styles.dateValue}>
                          {formatDate(dueDate)}
                        </strong>
                        <span className={styles.secondaryText}>
                          {subscription.ended ? (outstanding ? "Cobro pendiente" : "Fin de contrato")
                            : !active ? "Avisos en pausa" : cycle?.notifiedAt
                            ? `Aviso enviado el ${formatDate(cycle.notifiedAt)}`
                            : cycle ? "Sin avisos enviados" : "Sin cuota programada"}
                        </span>
                      </td>
                      <td>
                        <span className={`${styles.status} ${getStatusClass(subscription.status)}`}>
                          {subscription.ended ? "Plazo cumplido" : getStatusLabel(subscription.status)}
                        </span>
                      </td>
                      <td>
                        <div className={styles.rowActions}>
                          {(active || (subscription.ended && outstanding)) && (
                            <Link
                              className={styles.paymentLink}
                              href={cycle ? `/renovaciones?renovacion=${cycle.id}#renewal-${cycle.id}`
                                : payment ? `/pagos?filtro=todos#pago-${payment.id}` : `${editPath}#vencimiento`}
                            >
                              {outstanding ? "Registrar pago" : "Programar cuota"}
                            </Link>
                          )}
                          <Link className={styles.editButton} href={editPath}>
                            {subscription.ended ? "Revisar plan" : "Editar"}
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {live && (
        <p className={styles.informationBox}>
          Los planes mensuales reciben un aviso durante los siete días previos y otro al vencer si siguen pendientes.
          El pago confirmado aparece en Ventas y programa el siguiente ciclo.
        </p>
      )}
    </main>
  );
}