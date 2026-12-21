import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { collectionFields, reviewOpenCharges } from "@/lib/payment-review";
import { getQuotationBalances } from "@/lib/quotation-balances";
import { getMonthlySalesGoal } from "@/lib/sales-goal";
import { getMonthlyFinancials, getSalesTrend } from "@/lib/monthly-financials";
import { getPortalAlerts } from "@/lib/portal-alerts";
import { requireUser } from "@/lib/auth";
import DashboardQueue from "./DashboardQueue";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function formatCurrency(value: unknown) {
  const amount = Number(value);

  if (!Number.isFinite(amount)) {
    return "$0";
  }

  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatCompactCurrency(value: number) {
  if (!Number.isFinite(value) || value === 0) {
    return "$0";
  }

  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function formatLongDate(date: Date) {
  const formattedDate = new Intl.DateTimeFormat("es-CL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "America/Santiago",
  }).format(date);

  return formattedDate.charAt(0).toUpperCase() + formattedDate.slice(1);
}

function formatMonthLabel(date: Date) {
  const label = new Intl.DateTimeFormat("es-CL", {
    month: "short",
    timeZone: "UTC",
  })
    .format(date)
    .replace(".", "");

  return label.charAt(0).toUpperCase() + label.slice(1);
}

function getChileDateKey(date: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "America/Santiago",
  }).format(date);
}

function getChileMonthRange(date: Date) {
  const dateParts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    timeZone: "America/Santiago",
  }).formatToParts(date);
  const year = Number(
    dateParts.find((part) => part.type === "year")?.value,
  );
  const month = Number(
    dateParts.find((part) => part.type === "month")?.value,
  );

  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
  };
}

export default async function Home() {
  await requireUser();
  const currentDate = new Date();
  const todayKey = getChileDateKey(currentDate);
  const currentMonth = getChileMonthRange(currentDate);
  const trendStart = new Date(
    Date.UTC(
      currentMonth.start.getUTCFullYear(),
      currentMonth.start.getUTCMonth() - 5,
      1,
    ),
  );
  const year = currentMonth.start.getUTCFullYear();
  const month = currentMonth.start.getUTCMonth() + 1;
  const [
    clientCount,
    openRequestCount,
    pending,
    alerts,
    { summary },
    monthlySalesTarget,
    trend,
    assignedSubscriptions,
  ] = await Promise.all([
    prisma.client.count({ where: { status: "ACTIVE" } }),
    prisma.supportRequest.count({
      where: {
        status: { notIn: ["COMPLETED", "REJECTED", "OUT_OF_SCOPE"] },
        OR: [{ clientId: null }, { client: { status: "ACTIVE" } }],
      },
    }),
    prisma.payment.findMany({
      where: {
        status: { in: ["PENDING", "OVERDUE"] },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      select: { ...collectionFields, amount: true },
    }),
    getPortalAlerts().catch(() => null),
    getMonthlyFinancials(year, month),
    getMonthlySalesGoal(year, month),
    getSalesTrend(trendStart, currentMonth.start),
    prisma.subscription.findMany({
      where: {
        status: "ACTIVE",
        client: { status: "ACTIVE" },
      },
      select: {
        startsAt: true,
        endsAt: true,
        agreedPrice: true,
        billingCycle: true,
        plan: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    }),
  ]);

  const activeSubscriptions = assignedSubscriptions.filter(
    ({ startsAt, endsAt }) => getChileDateKey(startsAt) <= todayKey && (!endsAt || getChileDateKey(endsAt) >= todayKey),
  );
  const renewals = alerts?.items.filter((item) => item.kind === "renewal") ?? [];
  const overdueRenewals = renewals.filter((item) => item.dateKey < todayKey).length;
  const otherAlerts = alerts?.items.filter((item) => item.kind !== "renewal") ?? [];
  const [quotationBalances, review] = await Promise.all([
    getQuotationBalances(prisma, pending), reviewOpenCharges(pending),
  ]);
  const openAmounts = pending
    .filter((payment) => !review.has(payment.id))
    .map((payment) => quotationBalances.get(payment.id)?.remaining ?? Number(payment.amount))
    .filter((amount) => amount > 0);
  const pendingPaymentAmount = openAmounts.reduce((sum, amount) => sum + amount, 0);
  const pendingPaymentCount = openAmounts.length;
  const monthlyDirectSalesAmount = summary.manualSalesNet;
  const monthlyHostingSalesAmount = summary.hostingSalesNet + summary.subscriptionSalesNet;
  const monthlySalesAmount = summary.netSales;
  const monthlyCommercialCount = summary.saleCount;
  const monthlySalesProgress =
    monthlySalesTarget > 0
      ? Math.round((monthlySalesAmount / monthlySalesTarget) * 100)
      : 0;
  const monthlySalesRemaining = Math.max(
    monthlySalesTarget - monthlySalesAmount,
    0,
  );
  const directSalesShare =
    monthlySalesAmount > 0
      ? Math.round((monthlyDirectSalesAmount / monthlySalesAmount) * 100)
      : 0;
  const hostingSalesShare = monthlySalesAmount > 0 ? 100 - directSalesShare : 0;
  const recurringPlanMap = new Map<
    string,
    {
      id: string;
      name: string;
      monthlyRevenue: number;
      subscriptions: number;
    }
  >();

  for (const subscription of activeSubscriptions) {
    const cycleFactor =
      subscription.billingCycle === "ANNUAL"
        ? 12
        : subscription.billingCycle === "SEMIANNUAL"
          ? 6
          : 1;
    const monthlyRevenue = Math.round(
      Number(subscription.agreedPrice) / cycleFactor,
    );
    const currentPlan = recurringPlanMap.get(subscription.plan.id) ?? {
      id: subscription.plan.id,
      name: subscription.plan.name,
      monthlyRevenue: 0,
      subscriptions: 0,
    };

    currentPlan.monthlyRevenue += monthlyRevenue;
    currentPlan.subscriptions += 1;
    recurringPlanMap.set(subscription.plan.id, currentPlan);
  }

  const recurringPlanMix = [...recurringPlanMap.values()].toSorted(
    (first, second) => second.monthlyRevenue - first.monthlyRevenue,
  );
  const monthlyRecurringRevenue = recurringPlanMix.reduce(
    (total, plan) => total + plan.monthlyRevenue,
    0,
  );
  const recurringPlanMaximum = Math.max(
    1,
    ...recurringPlanMix.map((plan) => plan.monthlyRevenue),
  );
  const salesTrend = Array.from({ length: 6 }, (_, index) => {
    const monthDate = new Date(
      Date.UTC(
        trendStart.getUTCFullYear(),
        trendStart.getUTCMonth() + index,
        1,
      ),
    );
    const key = monthDate.toISOString().slice(0, 7);
    const total = key === summary.period ? summary.netSales : trend.get(key) ?? 0;
    return { key, label: formatMonthLabel(monthDate), total };
  });
  const salesTrendMaximum = Math.max(
    1,
    ...salesTrend.map((item) => item.total),
  );
  const currentTrendTotal = salesTrend.at(-1)?.total ?? 0;
  const previousTrendTotal = salesTrend.at(-2)?.total ?? 0;
  const monthOverMonthChange =
    previousTrendTotal > 0
      ? Math.round(
          ((currentTrendTotal - previousTrendTotal) / previousTrendTotal) * 100,
        )
      : 0;
  const metrics = [
    {
      label: "Clientes activos",
      value: String(clientCount),
      detail: `${activeSubscriptions.length} ${activeSubscriptions.length === 1 ? "plan asignado" : "planes asignados"}`,
      href: "/clientes?filtro=activos",
      alert: false,
    },
    {
      label: "Renovaciones",
      value: alerts ? String(renewals.length) : "—",
      detail: alerts ? `${overdueRenewals} ${overdueRenewals === 1 ? "vencida" : "vencidas"} · ${renewals.length - overdueRenewals} en 30 días` : "Abrir vencimientos",
      href: "/renovaciones",
      alert: overdueRenewals > 0,
    },
    {
      label: "Solicitudes abiertas",
      value: String(openRequestCount),
      detail: "Pendientes de resolución",
      href: "/solicitudes?estado=abiertas",
      alert: openRequestCount > 0,
    },
    {
      label: "Pagos de servicios pendientes",
      value: formatCurrency(pendingPaymentAmount),
      detail: `${pendingPaymentCount} cobro${pendingPaymentCount === 1 ? "" : "s"} activo${pendingPaymentCount === 1 ? "" : "s"}`,
      href: "/pagos?filtro=abiertos",
      alert: pendingPaymentCount > 0,
    },
  ];

  return (
    <main className={styles.content}>
      <header className={styles.header}>
        <div>
          <h1>Dashboard</h1>
          <time className={styles.currentDate} dateTime={todayKey}>
            {formatLongDate(currentDate)}
          </time>
        </div>

        <div className={styles.headerActions}>
          <Link className={styles.secondaryButton} href="/cotizaciones">
            Nueva cotización
          </Link>
          <Link className={styles.secondaryButton} href="/hosting/correos">
            Enviar correo
          </Link>
          <Link className={styles.primaryButton} href="/clientes/nuevo">
            Nuevo cliente
          </Link>
        </div>
      </header>

      <section aria-label="Indicadores principales" className={styles.metrics}>
        {metrics.map((metric) => (
          <Link
            className={`${styles.metricCard} ${
              metric.alert ? styles.metricCardAlert : ""
            }`}
            href={metric.href}
            key={metric.label}
          >
            <span>{metric.label}</span>
            <strong>{metric.value}</strong>
            <p>{metric.detail}</p>
          </Link>
        ))}
      </section>

      <section aria-label="Pulso del negocio" className={styles.performanceGrid}>
        <article className={styles.goalPanel}>
          <div className={styles.goalHeader}>
            <div>
              <h2>Ventas frente a la meta</h2>
            </div>
            <Link className={styles.textAction} href="/ventas">
              Ver ventas
            </Link>
          </div>

          <div className={styles.goalBody}>
            <div
              aria-label={`${monthlySalesProgress}% de la meta mensual alcanzada`}
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={Math.min(monthlySalesProgress, 100)}
              className={styles.goalRing}
              role="progressbar"
              style={{
                background: `conic-gradient(var(--portal-data) ${Math.min(
                  monthlySalesProgress,
                  100,
                )}%, var(--portal-border) 0)`,
              }}
            >
              <span>
                <strong>{monthlySalesProgress}%</strong>
                <small>de la meta</small>
              </span>
            </div>

            <div className={styles.goalSummary}>
              <span>Venta neta confirmada</span>
              <strong>{formatCurrency(monthlySalesAmount)}</strong>
              <p>
                Meta {formatCurrency(monthlySalesTarget)} · {monthlyCommercialCount}{" "}
                movimiento{monthlyCommercialCount === 1 ? "" : "s"}
              </p>
              <b>
                {monthlySalesRemaining > 0
                  ? `Faltan ${formatCurrency(monthlySalesRemaining)}`
                  : "Meta mensual cumplida"}
              </b>
            </div>
          </div>

          <div className={styles.salesMix}>
            <div className={styles.salesMixHeader}>
              <span>Composición de la venta neta</span>
            </div>
            <div aria-hidden="true" className={styles.salesMixTrack}>
              <i
                className={styles.directMix}
                style={{ width: `${directSalesShare}%` }}
              />
              <i
                className={styles.hostingMix}
                style={{ width: `${hostingSalesShare}%` }}
              />
            </div>
            <div className={styles.salesMixLegend}>
              <span>
                <i className={styles.directDot} />
                Ventas directas <strong>{formatCurrency(monthlyDirectSalesAmount)}</strong>
              </span>
              <span>
                <i className={styles.hostingDot} />
                Hosting y planes <strong>{formatCurrency(monthlyHostingSalesAmount)}</strong>
              </span>
            </div>
          </div>

          <div className={styles.pulseMetrics}>
            <Link href="/ventas">
              <small>IVA de ventas</small>
              <strong>{formatCurrency(summary.outputVat)}</strong>
            </Link>
            <Link href="/ventas">
              <small>Ventas con IVA</small>
              <strong>{formatCurrency(summary.grossSales)}</strong>
            </Link>
            <Link href="/ventas?vista=caja#caja">
              <small>Caja cobrada</small>
              <strong>{formatCurrency(summary.cashCollected)}</strong>
            </Link>
            <Link href="/ventas">
              <small>Por cobrar del mes</small>
              <strong>{formatCurrency(summary.accountsReceivable)}</strong>
            </Link>
            <Link href="/ventas">
              <small>IVA neto estimado</small>
              <strong>{formatCurrency(summary.estimatedVatPayable)}</strong>
            </Link>
            <Link href="/gastos">
              <small>Resultado operativo</small>
              <strong>{formatCurrency(summary.operatingResult)}</strong>
            </Link>
          </div>
        </article>

        <article className={styles.trendPanel}>
          <div className={styles.trendHeader}>
            <div>
              <h2>Evolución de ventas</h2>
              <p>Últimos 6 meses</p>
            </div>
            {previousTrendTotal > 0 && <span
              className={`${styles.trendSignal} ${
                monthOverMonthChange >= 0
                  ? styles.trendSignalPositive
                  : styles.trendSignalNegative
              }`}
            >
              {monthOverMonthChange > 0 ? "+" : ""}{monthOverMonthChange}% vs. mes anterior
            </span>}
          </div>

          <div className={styles.trendChart}>
            {salesTrend.map((item, index) => {
              const height =
                item.total > 0
                  ? Math.max(2, (item.total / salesTrendMaximum) * 100)
                  : 0;
              const isCurrentMonth = index === salesTrend.length - 1;

              return (
                <Link
                  href={`/ventas?periodo=${item.key}`}
                  aria-label={`${item.label}: ${formatCurrency(item.total)}`}
                  title={`${item.label}: ${formatCurrency(item.total)}`}
                  className={`${styles.trendColumn} ${
                    isCurrentMonth ? styles.trendColumnCurrent : ""
                  }`}
                  key={item.key}
                >
                  <span>{formatCompactCurrency(item.total)}</span>
                  <div className={styles.trendTrack}>
                    <i style={{ height: `${height}%` }} />
                  </div>
                  <strong>{item.label}</strong>
                </Link>
              );
            })}
          </div>

          <div className={styles.trendFooter}>
            <span>Ventas netas por mes</span>
            <strong>{formatCurrency(currentTrendTotal)} este mes</strong>
          </div>
        </article>

        <article className={styles.recurringPanel}>
          <div className={styles.trendHeader}>
            <div>
              <h2>Hosting y planes</h2>
            </div>
            <Link className={styles.textAction} href="/suscripciones">
              Gestionar
            </Link>
          </div>

          <div className={styles.recurringSummary}>
            <span>Ingreso mensual contratado · neto</span>
            <strong>{formatCurrency(monthlyRecurringRevenue)}</strong>
            <p>
              {activeSubscriptions.length} suscripción
              {activeSubscriptions.length === 1 ? "" : "es"} activa
              {activeSubscriptions.length === 1 ? "" : "s"}
            </p>
          </div>

          <dl className={styles.receivedServices}>
            <div><dt>Ventas de hosting</dt><dd>{formatCurrency(summary.hostingSalesNet)}</dd></div>
            <div><dt>Ventas de planes</dt><dd>{formatCurrency(summary.subscriptionSalesNet)}</dd></div>
          </dl>
          {recurringPlanMix.length === 0 ? (
            <div className={styles.recurringEmpty}>
              <p>Sin planes activos este mes.</p>
              <Link href="/suscripciones/nuevo">Asignar plan</Link>
            </div>
          ) : (
            <div className={styles.planMixList}>
              {recurringPlanMix.slice(0, 4).map((plan) => (
                <div className={styles.planMixRow} key={plan.id}>
                  <div>
                    <strong>{plan.name}</strong>
                    <span>
                      {plan.subscriptions} suscripción
                      {plan.subscriptions === 1 ? "" : "es"}
                    </span>
                  </div>
                  <div className={styles.planMixValue}>
                    <strong>{formatCompactCurrency(plan.monthlyRevenue)}</strong>
                    <i>
                      <b
                        style={{
                          width: `${Math.max(
                            5,
                            (plan.monthlyRevenue / recurringPlanMaximum) * 100,
                          )}%`,
                        }}
                      />
                    </i>
                  </div>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>

      <section className={styles.activityGrid}>
        <DashboardQueue items={alerts ? renewals : null} renewals />
        <DashboardQueue items={alerts ? otherAlerts : null} />
      </section>
    </main>
  );
}
