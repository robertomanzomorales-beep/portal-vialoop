import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { collectionFields, reviewOpenCharges } from "@/lib/payment-review";
import { getQuotationBalances } from "@/lib/quotation-balances";
import { getMonthlySalesGoal } from "@/lib/sales-goal";
import { getMonthlyFinancials, getSalesTrend } from "@/lib/monthly-financials";
import { getPortalAlerts } from "@/lib/portal-alerts";
import { requireUser } from "@/lib/auth";
import SalesHistory from "./SalesHistory";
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

export default async function Home() {
  await requireUser();
  const currentDate = new Date();
  const todayKey = getChileDateKey(currentDate);
  const year = Number(todayKey.slice(0, 4));
  const month = Number(todayKey.slice(5, 7));
  const monthStart = new Date(Date.UTC(year, month - 1, 1));
  const trendStart = new Date(Date.UTC(year, month - 12, 1));
  const [
    clientCount,
    openRequestCount,
    pending,
    alerts,
    { summary, cashMovements },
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
    getMonthlyFinancials(year, month, true),
    getMonthlySalesGoal(year, month),
    getSalesTrend(trendStart, monthStart),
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
  const salesTrend = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 12 + index, 1));
    const key = date.toISOString().slice(0, 7);
    const total = key === summary.period ? summary.netSales : trend.get(key) ?? 0;
    return { key, label: formatMonthLabel(date), total };
  });
  const excess = cashMovements.reduce((sum, row) => sum + row.excess, 0);
  const monthName = new Intl.DateTimeFormat("es-CL", { month: "long", timeZone: "UTC" }).format(monthStart);
  const overview = [
    {
      label: `Venta neta de ${monthName}`, value: summary.netSales, href: "/ventas",
      detail: `${summary.saleCount} ${summary.saleCount === 1 ? "venta" : "ventas"}`,
    },
    {
      label: "IVA de ventas", value: summary.outputVat, href: "/ventas",
      detail: summary.estimatedVatPayable < 0
        ? `Saldo a favor estimado ${formatCurrency(-summary.estimatedVatPayable)}`
        : `Pago estimado ${formatCurrency(summary.estimatedVatPayable)}`,
    },
    {
      label: "Ventas con IVA", value: summary.grossSales, href: "/ventas",
      detail: `${formatCurrency(summary.accountsReceivable)} por cobrar del mes`,
      detailHref: summary.accountsReceivable ? "/ventas?filtro=pending#historial" : undefined,
    },
    {
      label: "Caja cobrada", value: summary.cashCollected, href: "/ventas?vista=caja#caja",
      detail: excess > 0 ? `${formatCurrency(excess)} en excedentes` : "Ver movimientos",
      detailHref: excess > 0 ? "/ventas?vista=excedentes#caja" : undefined,
    },
  ];
  const metrics = [
    {
      label: "Solicitudes abiertas", value: openRequestCount,
      href: "/solicitudes?estado=abiertas",
    },
    {
      label: "Renovaciones", value: alerts ? renewals.length : "—",
      detail: overdueRenewals ? `${overdueRenewals} ${overdueRenewals === 1 ? "vencida" : "vencidas"}` : "",
      href: "/renovaciones",
    },
    {
      label: "Pagos de servicios pendientes", value: formatCurrency(pendingPaymentAmount),
      detail: `${pendingPaymentCount} ${pendingPaymentCount === 1 ? "cobro" : "cobros"}`,
      href: "/pagos?filtro=abiertos",
    },
    {
      label: "Clientes activos", value: clientCount, href: "/clientes?filtro=activos",
    },
    {
      label: "Planes activos", value: activeSubscriptions.length, href: "/suscripciones?estado=ACTIVE",
    },
  ];

  return (
    <main className={styles.content}>
      <header className={styles.header}>
        <div>
          <h1>Dashboard</h1>
          <time dateTime={todayKey}>{formatLongDate(currentDate)}</time>
        </div>
        <div className={styles.headerActions}>
          <Link href="/cotizaciones">Nueva cotización</Link>
          <Link href="/hosting/correos">Enviar correo</Link>
          <Link className={styles.primary} href="/clientes/nuevo">
            <span aria-hidden="true">+</span> Nuevo cliente
          </Link>
        </div>
      </header>

      <section aria-label="Resumen financiero del mes" className={styles.report}>
        <div className={styles.overview}>
          {overview.map(({ label, value, detail, href, detailHref }) => (
            <div className={styles.metric} key={label}>
              <Link href={href}>
                <span>{label}</span>
                <strong>{formatCurrency(value)}</strong>
                {!detailHref && <small>{detail}</small>}
              </Link>
              {detailHref && <Link className={styles.excess} href={detailHref}>{detail}</Link>}
            </div>
          ))}
        </div>

        <div className={styles.split}>
          <SalesHistory months={salesTrend} target={monthlySalesTarget} />
          <section aria-label="Indicadores principales" className={styles.operations}>
            <h2>Operación</h2>
            {metrics.map(({ label, href, detail, value }) => (
              <Link className={styles.operationRow} key={label} href={href}>
                <span>{label}{detail && <small>{detail}</small>}</span>
                <strong>{value}</strong>
                <span aria-hidden="true" className={styles.chevron} />
              </Link>
            ))}
          </section>
        </div>

        <details className={styles.breakdown}>
          <summary>Desglose de ventas y resultado del mes</summary>
          <div className={styles.breakdownContent}>
            <dl>
              <div><dt>Ventas directas</dt><dd>{formatCurrency(summary.manualSalesNet)}</dd></div>
              <div><dt>Hosting</dt><dd>{formatCurrency(summary.hostingSalesNet)}</dd></div>
              <div><dt>Planes</dt><dd>{formatCurrency(summary.subscriptionSalesNet)}</dd></div>
              {summary.otherRenewalsNet > 0 && (
                <div><dt>Otras renovaciones</dt><dd>{formatCurrency(summary.otherRenewalsNet)}</dd></div>
              )}
              <div><dt>Venta neta</dt><dd>{formatCurrency(summary.netSales)}</dd></div>
            </dl>
            <dl>
              <div><dt>Promedio por venta</dt><dd>{formatCurrency(summary.averageTicket)}</dd></div>
              <div><dt>IVA crédito</dt><dd>{formatCurrency(summary.operatingExpenseVat)}</dd></div>
              <div><dt><Link href="/gastos">Gastos netos</Link></dt><dd>{formatCurrency(summary.operatingExpenseNet)}</dd></div>
              <div><dt>Resultado operativo</dt><dd>{formatCurrency(summary.operatingResult)}</dd></div>
            </dl>
            <div>
              <Link href="/suscripciones?estado=ACTIVE">Ingreso mensual contratado · neto</Link>
              <strong>{formatCurrency(monthlyRecurringRevenue)}</strong>
              {recurringPlanMix.length ? recurringPlanMix.map(plan => (
                <div key={plan.id}>
                  <Link href={`/suscripciones?plan=${encodeURIComponent(plan.id)}&estado=ACTIVE`}>{plan.name} ({plan.subscriptions})</Link>
                  <span>{formatCurrency(plan.monthlyRevenue)}</span>
                </div>
              )) : <Link href="/suscripciones/nuevo">Asignar plan</Link>}
            </div>
          </div>
        </details>
      </section>

      <section className={styles.activityGrid}>
        <DashboardQueue items={alerts ? otherAlerts : null} />
        <DashboardQueue items={alerts ? renewals : null} renewals />
      </section>
    </main>
  );
}
