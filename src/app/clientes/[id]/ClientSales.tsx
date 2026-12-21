import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { balanceFields, chargeBalances } from "@/app/cobros/balance";
import { grossFromNet, netFromGross, recurringKind } from "@/lib/monthly-financials";
import { collectionFields, reviewOpenCharges } from "@/lib/payment-review";
import { prisma } from "@/lib/prisma";
import { parseQuotationMetadata, type QuotationMetadata } from "@/lib/quotation";
import { serviceDay } from "@/lib/subscription-renewals";
import { chileDateKey, formatDate } from "../client-view";
import styles from "../clientes.module.css";
import ledger from "./client-sales.module.css";

const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const methods = {
  BANK_TRANSFER: "Transferencia", FLOW: "Flow", CREDIT_CARD: "Crédito",
  DEBIT_CARD: "Débito", CASH: "Efectivo", OTHER: "Otro",
};
const paymentLabels = {
  PENDING: "Pendiente", PAID: "Pagado", OVERDUE: "Vencido", CANCELLED: "Cancelado", REFUNDED: "Reembolsado",
};

const documents = {
  invoice: { select: { invoiceNumber: true } },
  receipt: { select: { number: true } },
};
const paymentFields = {
  ...collectionFields, ...documents, description: true, amount: true, paidAt: true,
  method: true, notes: true, subscriptionId: true,
} satisfies Prisma.PaymentSelect;
type Payment = Prisma.PaymentGetPayload<{ select: typeof paymentFields }>;

function paymentHref(id: string) {
  return `/pagos?cobro=${id}#pago-${id}`;
}

function documentNumbers(payment: Pick<Payment, "invoice" | "receipt">) {
  const invoice = payment.invoice && `Factura #${payment.invoice.invoiceNumber}`;
  const receipt = payment.receipt && `Recibo #${payment.receipt.number}`;
  return [invoice, receipt].filter(Boolean).join(" · ");
}

function isPending(payment: Payment) {
  return payment.status === "PENDING" || payment.status === "OVERDUE";
}

// Las fechas de ventas y abonos son de calendario. Los pagos de servicios
// guardan instantes, por lo que se agrupan por su día local en Chile.
function paymentDate(payment: Payment) {
  const date = payment.paidAt ?? payment.dueDate;
  return date ? new Date(serviceDay(date)) : null;
}

function paymentStatus(payment: Payment, today: string) {
  if (isPending(payment)) {
    if (payment._count.flowOrders) return "Revisar pago Flow";
    if (payment.dueDate) return serviceDay(payment.dueDate) < today ? "Vencido" : "Pendiente";
  }
  return paymentLabels[payment.status];
}

function quoteStatus(
  quote: QuotationMetadata,
  entry: { active: boolean; total: number; paid: number } | undefined,
  payments: Payment[],
  today: string,
) {
  if (entry && !entry.active) return "Venta anulada";
  const total = entry?.total ?? quote.totalAmount;
  const paid = entry?.paid ?? payments.reduce((sum, payment) =>
    payment.status === "PAID" ? sum + Number(payment.amount) : sum, 0);
  if (total > 0 && paid >= total) return "Pagada";
  if (paid > 0) return "Abono parcial";
  if (entry || quote.commercialStatus === "ACCEPTED") return "Aceptada · pago pendiente";
  if (quote.commercialStatus === "PAID") return "Pagada";
  if (quote.commercialStatus === "REJECTED") return "Rechazada";
  if (quote.emailStatus === "FAILED") return "Revisar envío";
  if (quote.emailStatus !== "SENT") return "Por confirmar";
  return quote.validUntil && quote.validUntil < today ? "Vencida" : "Por aceptar";
}

async function getLedger(clientId: string) {
  const [sales, payments, logs, renewals] = await Promise.all([
    prisma.sale.findMany({
      where: { clientId },
      orderBy: [{ saleDate: "desc" }, { createdAt: "desc" }],
      select: {
        ...balanceFields, id: true, number: true, service: true, saleDate: true, notes: true,
        payments: {
          orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
          select: { id: true, amount: true, paidAt: true, method: true, reference: true, manualChargeId: true, ...documents },
        },
        manualCharges: {
          ...balanceFields.manualCharges,
          select: { ...balanceFields.manualCharges.select, number: true, dueDate: true },
        },
      },
    }),
    prisma.payment.findMany({
      where: { clientId, OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
      orderBy: { createdAt: "desc" },
      select: paymentFields,
    }),
    prisma.activityLog.findMany({
      where: { clientId, entityType: "Quotation" },
      orderBy: { createdAt: "desc" },
      select: { id: true, metadata: true },
    }),
    prisma.renewal.findMany({ where: { clientId }, select: { id: true, type: true } }),
  ]);

  const today = chileDateKey();
  const renewalTypes = new Map(renewals.map(row => [row.id, row.type]));
  const byId = new Map(payments.map(payment => [payment.id, payment]));
  const linked = new Set<string>();
  const entries = sales.map(sale => {
    const net = Number(sale.netAmount);
    const total = grossFromNet(net);
    const paid = sale.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
    const { remaining, openIds } = chargeBalances(sale);
    const active = sale.status === "ACTIVE";
    if (active) {
      for (const { reference } of sale.payments) {
        if (reference?.startsWith("payment:")) linked.add(reference.slice(8));
      }
    }
    return {
      sale, net, total, paid, remaining, active,
      excess: active ? Math.max(0, paid - total) : 0,
      charges: sale.manualCharges.filter(charge => openIds.has(charge.id)),
      href: `/ventas?periodo=${sale.saleDate.toISOString().slice(0, 7)}#venta-${sale.id}`,
      requests: [] as Payment[],
    };
  });

  // La aceptación puede crear simultáneamente una venta y un cobro aún
  // sin abono. Ese cobro se muestra dentro de la venta, una sola vez.
  const quotes = logs.flatMap(log => {
    const quote = parseQuotationMetadata(log.metadata);
    if (!quote || quote.clientId !== clientId) return [];
    const entry = quote.saleId
      ? entries.find(row => row.sale.id === quote.saleId)
      : entries.find(row => row.sale.notes?.includes(`[quotation:${log.id}]`));
    const related = payments.filter(payment =>
      payment.reference ? payment.reference === `quotation:${log.id}` : payment.id === quote.flowPaymentId,
    );
    if (entry) {
      for (const payment of related) {
        // Ventas conserva la referencia bancaria del abono al saldar la cotización.
        if (linked.has(payment.id) || (!isPending(payment) && payment.status !== "PAID")) continue;
        entry.requests.push(payment);
        linked.add(payment.id);
      }
    }
    return [{ id: log.id, quote, status: quoteStatus(quote, entry, related, today), entry }];
  });

  const active = entries.filter(entry => entry.active);
  const servicePayments = payments.filter(payment => !linked.has(payment.id));
  const recurring = servicePayments.filter(payment =>
    payment.status === "PAID" && payment.paidAt && recurringKind(payment, renewalTypes),
  );
  const recurringGross = recurring.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const recurringNet = recurring.reduce((sum, payment) => sum + netFromGross(Number(payment.amount)), 0);
  const net = active.reduce((sum, entry) => sum + entry.net, recurringNet);
  const salesTotal = active.reduce((sum, entry) => sum + entry.total, recurringGross);
  const collected = active.reduce((sum, entry) => sum + entry.paid, recurringGross);
  const balance = active.reduce((sum, entry) => sum + entry.remaining, 0);
  const excess = active.reduce((sum, entry) => sum + entry.excess, 0);
  const review = await reviewOpenCharges(payments);
  const outstanding = servicePayments.filter(payment => isPending(payment) && !review.has(payment.id));
  const pending = outstanding.reduce((sum, payment) => sum + Number(payment.amount), 0);

  const movements = [
    ...entries.map(entry => ({ date: entry.sale.saleDate, entry })),
    ...servicePayments.map(payment => ({ date: paymentDate(payment), payment, reason: review.get(payment.id) })),
  ].sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));

  return { salesTotal, net, collected, balance, excess, pending, movements, quotes, today, byId };
}

type Movement = Awaited<ReturnType<typeof getLedger>>["movements"][number];

function MovementRow({ movement, byId, today }: {
  movement: Movement;
  byId: Map<string, Payment>;
  today: string;
}) {
  if ("payment" in movement) {
    const { payment, date } = movement;
    const status = movement.reason ? "Por revisar" : paymentStatus(payment, today);
    const total = Number(payment.amount);
    const net = netFromGross(total);
    const docs = documentNumbers(payment);
    return (
      <article className={ledger.row}>
        <div className={ledger.line}>
          <div>
            <Link prefetch={false} href={paymentHref(payment.id)}>{payment.description}</Link>
            <small>{formatDate(date)} · Neto {money.format(net)} · IVA {money.format(total - net)}</small>
            {movement.reason && <small>{movement.reason}</small>}
            {docs && <small>{docs}</small>}
          </div>
          <div>
            <strong>{money.format(total)}</strong>
            <small className={status === "Vencido" ? ledger.attention : undefined}>{status}</small>
          </div>
        </div>
      </article>
    );
  }

  const { sale, total, net, paid, remaining, active, excess, charges, requests, href } = movement.entry;
  const status = !active ? "Anulada" : excess ? `Excedente ${money.format(excess)}` :
    remaining ? `Saldo ${money.format(remaining)}` : "Pagada";
  return (
    <article className={ledger.row}>
      <div className={ledger.line}>
        <div>
          <Link prefetch={false} href={href}>Venta #{sale.number} · {sale.service}</Link>
          <small>{formatDate(sale.saleDate)} · Neto {money.format(net)} · IVA {money.format(total - net)}</small>
        </div>
        <div>
          <strong>{money.format(total)}</strong>
          <small className={excess || remaining ? ledger.attention : undefined}>{status}</small>
        </div>
      </div>
      {requests.map(payment => (
        <Link key={payment.id} className={ledger.request} prefetch={false} href={paymentHref(payment.id)}>
          {payment.status === "PAID" || remaining ? paymentStatus(payment, today) : active ? "Pagado en ventas" : "Cobro cancelado"}
          {" · "}{payment.description}
          {isPending(payment) && remaining > 0 && ` · ${money.format(remaining)}`}
          {documentNumbers(payment) && <small>{documentNumbers(payment)}</small>}
        </Link>
      ))}
      {charges.map(charge => (
        <Link key={charge.id} className={ledger.request} prefetch={false} href={`/cobros#cobro-${charge.id}`}>
          Cobro #{charge.number} · {money.format(Number(charge.amount))}
          {charge.dueDate && ` · ${charge.dueDate.toISOString().slice(0, 10) < today ? "Venció" : "Vence"} el ${formatDate(charge.dueDate)}`}
        </Link>
      ))}
      {sale.payments.length > 0 && (
        <details className={ledger.payments}>
          <summary>{sale.payments.length === 1 ? "1 abono" : `${sale.payments.length} abonos`} · {money.format(paid)}</summary>
          {sale.payments.map(payment => {
            const service = payment.reference?.startsWith("payment:") && byId.get(payment.reference.slice(8));
            const docs = documentNumbers(payment) || (service && documentNumbers(service));
            return (
              <div className={ledger.line} key={payment.id}>
                <div>
                  {formatDate(payment.paidAt)} · {methods[payment.method]}
                  {docs && <small>{docs}</small>}
                  {service && <Link prefetch={false} href={paymentHref(service.id)}>Ver pago vinculado</Link>}
                  {payment.manualChargeId && <Link prefetch={false} href={`/cobros#cobro-${payment.manualChargeId}`}>Ver cobro</Link>}
                </div>
                <strong>{money.format(Number(payment.amount))}</strong>
              </div>
            );
          })}
        </details>
      )}
    </article>
  );
}

export default async function ClientSales({ clientId }: { clientId: string }) {
  const { salesTotal, net, collected, balance, excess, pending, movements, quotes, today, byId } = await getLedger(clientId);
  return (
    <div className={styles.clientPanels}>
      <dl className={ledger.summary} aria-label="Totales históricos del cliente">
        <div>
          <dt>Ventas con IVA</dt>
          <dd>
            {money.format(salesTotal)}
            <small>Neto {money.format(net)} · IVA {money.format(salesTotal - net)}</small>
          </dd>
        </div>
        <div>
          <dt>Cobrado por ventas</dt>
          <dd>
            {money.format(collected)}
            {excess > 0 && <small>Incluye {money.format(excess)} de excedente</small>}
          </dd>
        </div>
        <div><dt>Saldo de ventas</dt><dd>{money.format(balance)}</dd></div>
        <div><dt>Otros cobros pendientes</dt><dd>{money.format(pending)}</dd></div>
      </dl>

      <div className={ledger.columns}>
        <section className={styles.detailPanel}>
          <h2>Ventas y pagos</h2>
          {!movements.length && <p className={styles.inlineEmpty}>Sin movimientos registrados.</p>}
          {movements.map(movement => (
            <MovementRow
              key={"payment" in movement ? `payment-${movement.payment.id}` : movement.entry.sale.id}
              movement={movement}
              byId={byId}
              today={today}
            />
          ))}
        </section>

        <section className={styles.detailPanel}>
          <h2>Cotizaciones</h2>
          {!quotes.length && <p className={styles.inlineEmpty}>Sin cotizaciones registradas.</p>}
          {quotes.map(({ id, quote, status, entry }) => {
            const view = `/cotizaciones?folio=${id}#cotizacion-${id}`;
            const failed = status === "Revisar envío";
            return (
              <article className={ledger.row} key={id}>
                <div className={ledger.line}>
                  <div>
                    <Link prefetch={false} href={view}>{quote.number}</Link>
                    <small>{quote.referenceName || quote.projectName}</small>
                  </div>
                  <div>
                    <strong>{money.format(quote.totalAmount)}</strong>
                    <small>
                      <Link prefetch={false} className={failed ? ledger.attention : undefined}
                        href={failed ? `/cotizaciones?editar=${id}#envio` : view}>{status}</Link>
                    </small>
                  </div>
                </div>
                <div className={ledger.actions}>
                  <a href={`/api/cotizaciones/${id}/pdf`} target="_blank" rel="noreferrer">Ver PDF</a>
                  {entry && <Link prefetch={false} href={entry.href}>Venta #{entry.sale.number}</Link>}
                  {!entry && quote.validUntil && Number.isFinite(Date.parse(quote.validUntil)) &&
                    <span>Vigencia hasta el {formatDate(new Date(quote.validUntil))}</span>}
                </div>
              </article>
            );
          })}
        </section>
      </div>
    </div>
  );
}
