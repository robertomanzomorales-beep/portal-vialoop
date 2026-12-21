import Link from "next/link";
import SalesManager, {
  type SaleListItem,
} from "./SalesManager";
import { getCurrentUser } from "@/lib/auth";
import {
  type CashMovement,
  closingMetrics,
  createFinancialDateOnly,
  financialSummaryFingerprint,
  getFinancialMonthRange,
  getSalesTrend,
  grossFromNet,
  getMonthlyFinancials,
  latestClosingQuery,
  parseFinancialPeriod,
  parseClosedFinancialSummary,
} from "@/lib/monthly-financials";
import { prisma } from "@/lib/prisma";
import { chargeBalances } from "../cobros/balance";
import { getMonthlySalesGoal } from "@/lib/sales-goal";
import { updateMonthlyGoal } from "./actions";
import MonthCloseControl from "./MonthCloseControl";
import { pendingChargeWhere, saleInvoiceSummary, saleInvoiceSummarySelect } from "./invoice-summary";
import styles from "./ventas.module.css";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const revalidate = 0;

const CHILE_TIME_ZONE = "America/Santiago";

type SalesPageProps = {
  searchParams: Promise<{
    cliente?: string;
    periodo?: string;
    vista?: string;
  }>;
};

function formatCurrency(value: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(value);
}

function getChileDateKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: CHILE_TIME_ZONE,
  }).format(date);
}

function getMonthLabel(year: number, month: number, long = false) {
  const label = new Intl.DateTimeFormat("es-CL", {
    month: long ? "long" : "short",
    year: long ? "numeric" : undefined,
    timeZone: "UTC",
  }).format(createFinancialDateOnly(year, month));

  return label.charAt(0).toUpperCase() + label.slice(1).replace(".", "");
}

function formatDateOnly(date: Date) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function toDateInputValue(date: Date) {
  return date.toISOString().slice(0, 10);
}

function getPaymentMethodLabel(method: string) {
  const labels: Record<string, string> = {
    BANK_TRANSFER: "Transferencia",
    FLOW: "Flow",
    CREDIT_CARD: "Tarjeta de crédito",
    DEBIT_CARD: "Tarjeta de débito",
    CASH: "Efectivo",
    OTHER: "Otro",
  };

  return labels[method] ?? method;
}

function CashLedger({ entries, period, showExcess, excess }: {
  entries: CashMovement[];
  period: string;
  showExcess: boolean;
  excess: number;
}) {
  const priorSales = entries.reduce((sum, row) => row.saleDate.slice(0, 7) < period ? sum + row.amount : sum, 0);
  const sales = new Set(entries.filter(row => row.excess > 0).map(row => row.originId));
  // Include the original deposits as well so amounts and dates can be compared.
  const visible = showExcess
    ? entries.filter(row => row.origin === "sale" && sales.has(row.originId))
      .sort((a, b) => (b.saleNumber ?? 0) - (a.saleNumber ?? 0) || a.date.localeCompare(b.date))
    : entries;
  return (
    <section className={styles.listPanel} id="caja" aria-labelledby="cash-title">
      <header className={styles.listHeader}>
        <div>
          <h2 id="cash-title">{showExcess ? "Ventas con excedente" : "Movimientos de caja"}</h2>
          {showExcess ? (
            <p>{excess
              ? `${formatCurrency(excess)} de excedente en ${sales.size === 1 ? "una venta" : `${sales.size} ventas`}. Compara los abonos del mes con la cartola bancaria.`
              : "Este mes no hay abonos que superen el total de la venta."}</p>
          ) : (
            <p>
              {entries.length ? "Ingresos por fecha de pago, con IVA." : "Sin ingresos registrados en este mes."}
              {priorSales > 0 && ` De ventas anteriores, ${formatCurrency(priorSales)}.`}
              {excess > 0 && (
                <Link className={styles.excessLink} href={`/ventas?periodo=${period}&vista=excedentes#caja`} prefetch={false}>
                  {` Ver excedentes incluidos · ${formatCurrency(excess)}`}
                </Link>
              )}
            </p>
          )}
        </div>
        <Link href={`/ventas?periodo=${period}${showExcess ? "&vista=caja#caja" : ""}`} className={styles.textButton} prefetch={false}>
          {showExcess ? "Ver toda la caja" : "Ocultar detalle"}
        </Link>
      </header>
      <ul className={styles.cashLedger}>
        {visible.map((entry) => {
          const origin = entry.origin === "sale"
            ? `Venta #${entry.saleNumber} · ${formatDateOnly(new Date(entry.saleDate))}`
            : entry.origin === "HOSTING" ? "Pago de hosting" : "Pago de plan";
          const href = entry.origin === "sale"
            ? `/ventas?periodo=${entry.saleDate.slice(0, 7)}#venta-${entry.originId}`
            : `/pagos?cobro=${entry.originId}#pago-${entry.originId}`;
          return (
            <li key={entry.origin + entry.id}>
              <div>
                <time dateTime={entry.date}>{formatDateOnly(new Date(entry.date))}</time>
                <small>{entry.method ? getPaymentMethodLabel(entry.method) : "Sin medio de pago"}</small>
              </div>
              <div>
                <strong>{entry.clientName}</strong>
                <small>{entry.service}</small>
              </div>
              <Link href={href} prefetch={false}>
                {origin}
                {showExcess && entry.saleTotal !== undefined && <small>Total de la venta {formatCurrency(entry.saleTotal)}</small>}
              </Link>
              <div>
                <strong>{formatCurrency(entry.amount)}</strong>
                {entry.excess > 0 && <small>Excedente {formatCurrency(entry.excess)}</small>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default async function SalesPage({ searchParams }: SalesPageProps) {
  const { periodo, cliente, vista } = await searchParams;
  const showExcess = vista === "excedentes";
  const showCash = vista === "caja" || showExcess;
  const viewQuery = showCash ? `&vista=${vista}` : "";
  const today = getChileDateKey();
  const thisPeriod = today.slice(0, 7);
  const { year, month, period } =
    parseFinancialPeriod(periodo ?? "") ?? parseFinancialPeriod(thisPeriod)!;
  const currentMonth = getFinancialMonthRange(year, month);
  const previousPeriod = createFinancialDateOnly(year, month - 1).toISOString().slice(0, 7);
  const nextPeriod = currentMonth.end.toISOString().slice(0, 7);
  const monthLabel = getMonthLabel(year, month, true);
  const chartStart = createFinancialDateOnly(year, month - 11);

  const [
    clients,
    financials,
    previousTotals,
    recentSales,
    monthlyGoal,
    latestMonthEvent,
    user,
  ] = await Promise.all([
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
    getMonthlyFinancials(year, month, true),
    getSalesTrend(chartStart, currentMonth.start),
    prisma.sale.findMany({
      where: {
        saleDate: {
          gte: currentMonth.start,
          lt: currentMonth.end,
        },
      },
      orderBy: [
        {
          saleDate: "desc",
        },
        {
          createdAt: "desc",
        },
      ],
      include: {
        client: {
          select: {
            businessName: true,
            tradeName: true,
            mainContactName: true,
            email: true,
          },
        },
        _count: { select: { manualCharges: true } },
        manualCharges: {
          where: pendingChargeWhere,
          select: { id: true, number: true, amount: true, status: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
        payments: {
          orderBy: [
            {
              paidAt: "desc",
            },
            {
              createdAt: "desc",
            },
          ],
          include: {
            receipt: true,
            invoice: { select: saleInvoiceSummarySelect },
          },
        },
      },
    }),
    getMonthlySalesGoal(
      year,
      month,
    ),
    prisma.activityLog.findFirst({
      ...latestClosingQuery(period),
      select: {
        id: true,
        action: true,
        metadata: true,
        createdAt: true,
        user: { select: { name: true } },
      },
    }),
    getCurrentUser(),
  ]);

  const { summary, recurringSales, linkedSales } = financials;
  const monthlyTotal = summary.netSales;
  const monthlyVat = summary.outputVat;
  const monthlyGross = summary.grossSales;
  const averageSale = summary.averageTicket;
  const progress = (monthlyTotal / monthlyGoal) * 100;
  const remaining = Math.max(monthlyGoal - monthlyTotal, 0);
  const closedSummary =
    latestMonthEvent?.action === "FINANCIAL_MONTH_CLOSED"
      ? parseClosedFinancialSummary(latestMonthEvent.metadata)
      : null;
  const monthClosed = Boolean(closedSummary);
  const differences = closedSummary ? closingMetrics.flatMap(([key, label]) => {
    if (closedSummary[key] === summary[key]) return [];
    const format = key === "saleCount" || key === "paidExpenseCount" ? String : formatCurrency;
    return [{ label, before: format(closedSummary[key]), after: format(summary[key]) }];
  }) : [];
  const closedAt = latestMonthEvent
    ? new Intl.DateTimeFormat("es-CL", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: CHILE_TIME_ZONE,
      })
        .format(latestMonthEvent.createdAt)
        .replace(".", "")
    : "";

  const chartData = Array.from({ length: 12 }, (_, index) => {
    const date = createFinancialDateOnly(year, month - 11 + index);
    const key = date.toISOString().slice(0, 7);
    return {
      key,
      label: getMonthLabel(date.getUTCFullYear(), date.getUTCMonth() + 1),
      total: key === period ? monthlyTotal : previousTotals.get(key) ?? 0,
    };
  }).filter(({ key }) => parseFinancialPeriod(key));

  const chartMaximum =
    Math.max(monthlyGoal, ...chartData.map((item) => item.total)) * 1.12;
  const goalPosition = (monthlyGoal / chartMaximum) * 100;

  const saleItems: SaleListItem[] = recentSales.map((sale) => {
    const { openIds, available } = chargeBalances(sale);
    const netAmount = Number(sale.netAmount);
    const grossAmount = grossFromNet(netAmount);
    const paidAmount = sale.payments.reduce(
      (sum, payment) => sum + Number(payment.amount),
      0,
    );
    const balanceAmount = Math.max(grossAmount - paidAmount, 0);
    const paidLater = sale.payments.reduce(
      (sum, payment) => payment.paidAt >= currentMonth.end ? sum + Number(payment.amount) : sum, 0,
    );
    const balanceAtCutoff = Math.max(grossAmount - (paidAmount - paidLater), 0);
    const financialStatus =
      paidAmount <= 0
        ? ("UNPAID" as const)
        : balanceAmount > 0
          ? ("PARTIAL" as const)
          : ("PAID" as const);

    return {
      id: sale.id,
      number: sale.number,
      linkedKind: linkedSales.get(sale.id),
      clientId: sale.clientId,
      clientName: sale.client.tradeName || sale.client.businessName,
      contactName: sale.client.mainContactName ?? "",
      clientEmail: sale.client.email ?? "",
      service: sale.service,
      saleDate: toDateInputValue(sale.saleDate),
      displayDate: formatDateOnly(sale.saleDate),
      netAmount,
      formattedAmount: formatCurrency(netAmount),
      formattedVatAmount: formatCurrency(grossAmount - netAmount),
      grossAmount,
      formattedGrossAmount: formatCurrency(grossAmount),
      paidAmount,
      formattedPaidAmount: formatCurrency(paidAmount),
      balanceAmount,
      formattedBalanceAmount: formatCurrency(balanceAmount),
      closingBalance: balanceAtCutoff !== balanceAmount ? formatCurrency(balanceAtCutoff) : undefined,
      financialStatus,
      notes: sale.notes ?? "",
      status: sale.status,
      hasCharges: sale._count.manualCharges > 0,
      available,
      openCharges: sale.manualCharges.filter((charge) => openIds.has(charge.id))
        .map((charge) => ({ id: charge.id, number: charge.number, amount: Number(charge.amount) })),
      payments: sale.payments.map((payment) => ({
        id: payment.id,
        amount: Number(payment.amount),
        formattedAmount: formatCurrency(Number(payment.amount)),
        paidAt: toDateInputValue(payment.paidAt),
        displayDate: formatDateOnly(payment.paidAt),
        method: payment.method,
        methodLabel: getPaymentMethodLabel(payment.method),
        reference: payment.reference ?? "",
        notes: payment.notes ?? "",
        receipt: payment.receipt
          ? {
              number: payment.receipt.number,
              recipientName: payment.receipt.recipientName,
              recipientEmail: payment.receipt.recipientEmail,
              serviceDescription: payment.receipt.serviceDescription,
              projectReference: payment.receipt.projectReference ?? "",
              paymentReference: payment.receipt.paymentReference ?? "",
              netAmount: Number(payment.receipt.netAmount),
              taxAmount: Number(payment.receipt.taxAmount),
              totalAmount: Number(payment.receipt.totalAmount),
              balanceAmount: Number(payment.receipt.balanceAmount),
              emailStatus: payment.receipt.emailStatus,
              sendAttempts: payment.receipt.sendAttempts,
              lastError: payment.receipt.lastError ?? "",
            }
          : null,
        invoice: payment.invoice ? saleInvoiceSummary(payment.invoice) : null,
      })),
    };
  });
  const excess = financials.cashMovements.reduce((sum, row) => sum + row.excess, 0);
  const defaultClientId = clients.some((client) => client.id === cliente) ? cliente : undefined;

  return (
    <main className={styles.content}>
      <header className={styles.pageHeader}>
        <div>
          <h1>Ventas</h1>
          <p>{monthLabel} · {summary.saleCount} operaciones</p>
        </div>
        <nav className={styles.periodTools} aria-label="Mes de ventas">
          {parseFinancialPeriod(previousPeriod) && (
            <Link href={`/ventas?periodo=${previousPeriod}${viewQuery}`} prefetch={false}>
              ‹ Anterior
            </Link>
          )}
          <form className={styles.periodForm} method="get" key={period}>
            {showCash && <input type="hidden" name="vista" value={vista} />}
            <input
              aria-label="Mes de ventas"
              defaultValue={period}
              max="2100-12"
              min="2020-01"
              name="periodo"
              required
              type="month"
            />
            <button type="submit">Ver mes</button>
          </form>
          {parseFinancialPeriod(nextPeriod) && (
            <Link href={`/ventas?periodo=${nextPeriod}${viewQuery}`} prefetch={false}>
              Siguiente ›
            </Link>
          )}
          {period !== thisPeriod && <Link href={showCash ? `/ventas?vista=${vista}` : "/ventas"}>Mes actual</Link>}
        </nav>
      </header>

      <section className={styles.metrics} aria-label="Resumen de ventas">
        <article className={styles.metricCard}>
          <span>Venta neta</span>
          <strong>{formatCurrency(monthlyTotal)}</strong>
          <small>Promedio {formatCurrency(averageSale)}</small>
        </article>
        <article className={styles.metricCard}>
          <span>IVA débito</span>
          <strong>{formatCurrency(monthlyVat)}</strong>
          <small>IVA neto estimado {formatCurrency(summary.estimatedVatPayable)}</small>
        </article>
        <article className={styles.metricCard}>
          <span>Total con IVA</span>
          <strong>{formatCurrency(monthlyGross)}</strong>
          <small>{period < thisPeriod ? "Por cobrar al fin de mes" : "Por cobrar"} {formatCurrency(summary.accountsReceivable)}</small>
        </article>
        <article className={styles.metricCard}>
          <span>Caja cobrada</span>
          <strong>{formatCurrency(summary.cashCollected)}</strong>
          <Link href={`/ventas?periodo=${period}&vista=caja#caja`} className={styles.textButton} prefetch={false}>
            Ver movimientos de caja
          </Link>
        </article>
      </section>

      {showCash && (
        <CashLedger entries={financials.cashMovements} period={period} showExcess={showExcess} excess={excess} />
      )}
      <section className={styles.listPanel}>
        <SalesManager
          clients={clients.map((client) => ({
            id: client.id,
            name: client.tradeName || client.businessName,
          }))}
          defaultClientId={defaultClientId}
          key={`sales-${period}-${defaultClientId ?? "all"}`}
          monthLabel={monthLabel}
          recurringSales={recurringSales.map((payment) => ({
            id: payment.id,
            source: payment.kind === "HOSTING" ? "Hosting" : "Plan",
            clientId: payment.clientId,
            clientName: payment.clientName,
            service: payment.description,
            saleDate: payment.date,
            displayDate: formatDateOnly(new Date(payment.date)),
            method: payment.method ? getPaymentMethodLabel(payment.method) : "",
            formattedAmount: formatCurrency(payment.net),
            formattedVatAmount: formatCurrency(payment.gross - payment.net),
            formattedGrossAmount: formatCurrency(payment.gross),
          }))}
          sales={saleItems}
          today={today}
        />
      </section>

      <section className={styles.metrics} aria-label="Resultado del mes">
        <article className={styles.metricCard}>
          <span>Hosting · neto</span>
          <strong>{formatCurrency(summary.hostingSalesNet)}</strong>
          <small>Incluye ventas vinculadas a hosting</small>
        </article>
        <article className={styles.metricCard}>
          <span>Planes · neto</span>
          <strong>{formatCurrency(summary.subscriptionSalesNet)}</strong>
          <small>Incluye ventas vinculadas a planes</small>
        </article>
        <article className={styles.metricCard}>
          <span>IVA crédito registrado</span>
          <strong>{formatCurrency(summary.operatingExpenseVat)}</strong>
          <small>{summary.paidExpenseCount} gastos Vialoop pagados</small>
        </article>

        <article className={styles.metricCard}>
          <span>Resultado operativo neto</span>
          <strong>{formatCurrency(summary.operatingResult)}</strong>
          <small>
            Margen {summary.operatingMargin.toFixed(1).replace(".", ",")}% · gastos netos {formatCurrency(summary.operatingExpenseNet)}
          </small>
        </article>
      </section>

      <MonthCloseControl
        canManage={user?.role === "ADMIN"}
        closed={monthClosed}
        closedAt={closedAt}
        closedBy={latestMonthEvent?.user?.name ?? ""}
        monthLabel={monthLabel}
        key={`${period}:${latestMonthEvent?.id ?? "open"}`}
        excess={excess}
        eventId={latestMonthEvent?.id ?? ""}
        fingerprint={financialSummaryFingerprint(summary)}
        differences={differences}
        period={period}
        summary={summary}
      />

      <section className={styles.goalPanel}>
        <div className={styles.goalTopline}>
          <div>
            <span>Progreso mensual</span>
            <strong>{progress.toFixed(1).replace(".", ",")}%</strong>
          </div>
          <p>
            {monthlyTotal >= monthlyGoal
              ? "Meta mensual cumplida"
              : `${formatCurrency(remaining)} para alcanzar la meta`}
          </p>
          <form action={updateMonthlyGoal} className={styles.periodForm} key={period}>
            <input name="period" type="hidden" value={period} />
            <label>
              <span>Meta neta</span>
              <input defaultValue={monthlyGoal} min="1" name="goal" required step="1" type="number" />
            </label>
            <button type="submit">Guardar meta</button>
          </form>
        </div>
        <div className={styles.progressTrack}>
          <span
            className={styles.progressValue}
            style={{ width: `${Math.min(progress, 100)}%` }}
          />
        </div>
      </section>

      <section className={styles.chartPanel}>
        <div className={styles.chartHeader}>
          <div>
            <span className={styles.eyebrow}>Últimos 12 meses</span>
            <h2>Evolución de ventas</h2>
            <p>Selecciona un mes para ver sus ventas.</p>
          </div>
          <div className={styles.chartLegend}>
            <span>
              <i className={styles.legendSales} />
              Ventas
            </span>
            <span>
              <i className={styles.legendGoal} />
              Meta {formatCurrency(monthlyGoal)}
            </span>
          </div>
        </div>

        <div className={styles.chartScroll}>
          <div className={styles.chart}>
            <div
              className={styles.goalLine}
              style={{ bottom: `${goalPosition}%` }}
            >
              <span>Meta</span>
            </div>

            {chartData.map((item) => {
              const height = (item.total / chartMaximum) * 100;

              return (
                <Link
                  aria-current={item.key === period ? "page" : undefined}
                  aria-label={`${item.key} · ${formatCurrency(item.total)} netos`}
                  className={styles.chartColumn}
                  href={`/ventas?periodo=${item.key}`}
                  key={item.key}
                  prefetch={false}
                >
                  <div className={styles.barArea}>
                    {item.total > 0 ? (
                      <span className={styles.barValue}>
                        {formatCurrency(item.total)}
                      </span>
                    ) : null}
                    <span
                      className={styles.bar}
                      style={{ height: `${height}%` }}
                    />
                  </div>
                  <span className={styles.monthLabel}>{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </section>
    </main>
  );
}
