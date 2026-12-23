import { chargeBalances, balanceFields } from "@/app/cobros/balance";
import Form from "next/form";
import Link from "next/link";
import { chileDateKey } from "@/app/clientes/client-view";
import { deliveryInProgress } from "./delivery";
import { prisma } from "@/lib/prisma";
import { parseQuotationMetadata, type QuotationMetadata } from "@/lib/quotation";
import { quotationReference } from "@/lib/quotation-sales";
import AcceptQuotationButton from "./AcceptQuotationButton";
import DeleteQuotationButton from "./DeleteQuotationButton";
import QuotationForm, {
  type QuotationFormInitialValue,
} from "./QuotationForm";
import styles from "./cotizaciones.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

function formatCurrency(value: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Santiago",
  }).format(date);
}

function formatDateKey(value: string) {
  if (!value) return "Sin plazo";

  const date = new Date(`${value}T12:00:00.000Z`);

  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function quotationTerm(issuedAt: string, validUntil: string) {
  const start = new Date(`${issuedAt}T12:00:00.000Z`).getTime();
  const end = new Date(`${validUntil}T12:00:00.000Z`).getTime();

  if (!Number.isFinite(start) || !Number.isFinite(end)) return "Plazo no informado";

  const days = Math.max(1, Math.round((end - start) / 86_400_000));
  return `${days} día${days === 1 ? "" : "s"} de vigencia`;
}

function paymentPriority(payment: { status: string; flowOrders: unknown[] }, hasBalance: boolean) {
  if (payment.status === "PAID") return hasBalance ? 1 : 3;
  if (payment.status === "PENDING" || payment.status === "OVERDUE") {
    return hasBalance && payment.flowOrders.length ? 4 : 2;
  }
  return 0;
}

function historyStatus(
  quote: QuotationMetadata,
  state: { cancelled: boolean; paid: boolean; accepted: boolean; partial: boolean; expired: boolean; sending: boolean },
) {
  if (state.cancelled) return { label: "Venta anulada", style: styles.statusPending };
  if (state.paid) return { label: "Pagada", style: styles.statusPaid };
  if (state.accepted) return {
    label: state.partial ? "Pago parcial" : "Aceptada · pago pendiente",
    style: styles.statusAccepted,
  };
  if (quote.emailStatus === "FAILED") return { label: "No enviada", style: styles.statusFailed };
  if (quote.emailStatus !== "SENT") return {
    label: state.sending ? "Enviando…" : "Por confirmar",
    style: styles.statusPending,
  };
  if (state.expired) return { label: "Vencida", style: styles.statusAccepted };
  return { label: "Enviada · por aceptar", style: styles.statusSent };
}

type QuotationsPageProps = {
  searchParams: Promise<{
    cliente?: string;
    editar?: string;
    duplicar?: string;
    nueva?: string;
    revisar?: string;
    folio?: string;
    buscar?: string;
    pagina?: string;
  }>;
};

export default async function QuotationsPage({
  searchParams,
}: QuotationsPageProps) {
  const params = await searchParams;
  const resolvedSearchParams = Object.fromEntries(
    Object.entries(params).filter(([, value]) => typeof value === "string"),
  );
  const { editar, duplicar, folio } = resolvedSearchParams;
  const sourceId = editar || duplicar;
  const search = folio ? "" : resolvedSearchParams.buscar?.trim().slice(0, 100) || "";
  const pageSize = 50;
  const requestedPage = Number(resolvedSearchParams.pagina);
  const page = !folio && Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 100000
    ? requestedPage : 1;
  const today = chileDateKey();
  const filters = new URLSearchParams();
  for (const key of ["cliente", "editar", "duplicar", "nueva", "revisar"]) {
    if (resolvedSearchParams[key]) filters.set(key, resolvedSearchParams[key]);
  }
  function historyUrl(target: number, query = search) {
    const next = new URLSearchParams(filters);
    if (target > 1) next.set("pagina", String(target));
    if (query) next.set("buscar", query);
    return "/cotizaciones" + (next.size ? "?" + next : "") + "#historial";
  }

  const [clients, rows, sourceLog] =
    await Promise.all([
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
          mainContactName: true,
          email: true,
        },
      }),
      prisma.activityLog.findMany({
        where: {
          id: folio || undefined,
          entityType: "Quotation",
          OR: search ? ["number", "clientName", "contactName", "recipientEmail", "referenceName", "projectName"].map(key => ({
            metadata: { path: [key], string_contains: search, mode: "insensitive" as const },
          })) : undefined,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
      }),
      sourceId
        ? prisma.activityLog.findFirst({
            where: {
              id: sourceId,
              entityType: "Quotation",
            },
          })
        : Promise.resolve(null),
    ]);

  const hasNext = rows.length > pageSize;
  const logs = rows.slice(0, pageSize);
  const quotations = logs
    .map((log) => ({
      log,
      metadata:
        parseQuotationMetadata(
          log.metadata,
        ),
    }))
    .filter(
      (item): item is {
        log: (typeof logs)[number];
        metadata: NonNullable<
          ReturnType<
            typeof parseQuotationMetadata
          >
        >;
      } => Boolean(item.metadata),
    );

  const paymentReferences = quotations.map(
    ({ log }) => `quotation:${log.id}`,
  );
  const linkedPaymentIds = quotations
    .map(({ metadata }) => metadata.flowPaymentId)
    .filter((id): id is string => Boolean(id));
  const sourceMetadata = sourceLog ? parseQuotationMetadata(sourceLog.metadata) : null;
  const linkedQuotes = sourceLog && sourceMetadata && !quotations.some(({ log }) => log.id === sourceLog.id)
    ? [...quotations, { log: sourceLog, metadata: sourceMetadata }]
    : quotations;
  const saleIds = linkedQuotes.flatMap(({ metadata }) => metadata.saleId ? [metadata.saleId] : []);
  const [sales, quotationPayments] = await Promise.all([
    linkedQuotes.length ? prisma.sale.findMany({
      where: {
        OR: [
          { id: { in: saleIds } },
          {
            clientId: { in: linkedQuotes.map(({ metadata }) => metadata.clientId) },
            notes: { contains: "[quotation:" },
          },
        ],
      },
      select: { id: true, clientId: true, number: true, saleDate: true, notes: true, ...balanceFields },
      orderBy: { createdAt: "desc" },
    }) : [],
    paymentReferences.length > 0
      ? prisma.payment.findMany({
          where: {
            AND: [{ OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] }],
            OR: [
              { reference: { in: paymentReferences } },
              ...(linkedPaymentIds.length > 0
                ? [{ id: { in: linkedPaymentIds }, OR: [{ reference: null }, { reference: "" }] }]
                : []),
            ],
          },
          select: {
            id: true,
            clientId: true,
            reference: true,
            status: true,
            amount: true,
            flowOrders: {
              select: { paymentUrl: true, amount: true, status: true },
              where: { status: { in: ["PENDING", "PAID", "ERROR"] } },
              orderBy: { createdAt: "desc" },
              take: 2,
            },
          },
          orderBy: { createdAt: "desc" },
        })
      : [],
  ]);
  // Older proposals stored the link only in the sale notes. Resolve them
  // together, checking the client before exposing any payment details.
  const salesByQuotation = new Map<string, (typeof sales)[number]>();
  for (const { log, metadata } of linkedQuotes) {
    const direct = sales.find(row => row.clientId === metadata.clientId && row.id === metadata.saleId);
    const sale = direct ?? sales.find(row =>
      row.clientId === metadata.clientId && row.notes?.includes(quotationReference(log.id)),
    );
    if (sale) salesByQuotation.set(log.id, sale);
  }
  const balances = new Map(Array.from(salesByQuotation, ([id, sale]) => [id, chargeBalances(sale)]));
  const paymentByQuotation = new Map<string, (typeof quotationPayments)[number]>();

  for (const payment of quotationPayments) {
    const quotationId = payment.reference?.startsWith("quotation:")
      ? payment.reference.replace("quotation:", "")
      : quotations.find(({ metadata }) => metadata.flowPaymentId === payment.id)?.log.id;

    if (!quotationId) continue;
    const current = paymentByQuotation.get(quotationId);
    const quote = quotations.find(row => row.log.id === quotationId)?.metadata;
    if (quote?.clientId !== payment.clientId) continue;
    const hasBalance = Boolean(balances.get(quotationId)?.remaining);
    const priority = paymentPriority(payment, hasBalance);
    const previous = current ? paymentPriority(current, hasBalance) : -1;
    if (priority > previous || (priority === previous && quote.flowPaymentId === payment.id)) {
      paymentByQuotation.set(quotationId, payment);
    }
  }

  const accepted = new Set(quotations
    .filter(({ log, metadata }) =>
      salesByQuotation.has(log.id) || metadata.saleId || metadata.commercialStatus === "ACCEPTED" ||
      metadata.commercialStatus === "PAID" ||
      paymentByQuotation.get(log.id)?.status === "PAID",
    )
    .map(({ log }) => log.id));
  const sent = quotations.filter(({ log, metadata }) =>
    metadata.emailStatus === "SENT" || accepted.has(log.id),
  );
  const quotedAmount = sent.reduce((sum, item) => sum + item.metadata.totalAmount, 0);
  const needsAttention = quotations.length - sent.length;
  const locked = editar && sourceMetadata && (
    salesByQuotation.has(editar) ||
    sourceMetadata.saleId || ["ACCEPTED", "PAID"].includes(sourceMetadata.commercialStatus) ||
    deliveryInProgress(sourceMetadata) || accepted.has(editar)
  );
  const initialValue: QuotationFormInitialValue | undefined =
    sourceLog && sourceMetadata
      ? {
          id: sourceLog.id,
          mode: resolvedSearchParams.editar ? "EDIT" : "DUPLICATE",
          metadata: sourceMetadata,
        }
      : undefined;
  const defaultClientId = clients.some(
    (client) => client.id === resolvedSearchParams.cliente,
  )
    ? resolvedSearchParams.cliente
    : undefined;

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1>Cotizaciones</h1>
        </div>
        {folio ? (
          <Link href="/cotizaciones" className={styles.historyLink}>Nueva cotización</Link>
        ) : (
          <a href="#historial" className={styles.historyLink}>
            Ver historial{needsAttention > 0 ? " · " + needsAttention + " por revisar" : ""}
          </a>
        )}
      </header>

      <section className={styles.metrics}>
        <article>
          <span>{folio || search || hasNext || page > 1 ? "Cotizaciones visibles" : "Cotizaciones registradas"}</span>
          <strong>{quotations.length}</strong>
          <small>{sent.length} con envío o aceptación</small>
        </article>
        <article>
          <span>Aceptadas</span>
          <strong>{accepted.size}</strong>
          <small>Incluye las pagadas</small>
        </article>
        <article>
          <span>Total cotizado</span>
          <strong>{formatCurrency(quotedAmount)}</strong>
          <small>Enviadas, aceptadas y pagadas del historial visible, con IVA</small>
        </article>
      </section>

      {folio ? null : locked ? (
        <div className={styles.errorMessage} role="alert">
          <span>Este folio está en proceso o ya tiene una aceptación registrada.</span>
          <Link href={"/cotizaciones?folio=" + sourceId + "#cotizacion-" + sourceId}>Ver estado</Link>
        </div>
      ) : sourceId && !initialValue ? (
        <div className={styles.errorMessage} role="alert">
          <span>La cotización solicitada ya no está disponible.</span>
          <Link href="/cotizaciones">Nueva cotización</Link>
        </div>
      ) : <QuotationForm
        key={
          initialValue
            ? [initialValue.mode, initialValue.id, resolvedSearchParams.revisar].join("-")
            : ["new", defaultClientId, resolvedSearchParams.nueva].join("-")
        }
        clients={clients.map((client) => ({
          id: client.id,
          name:
            client.tradeName ||
            client.businessName,
          contactName:
            client.mainContactName ?? "",
          email: client.email ?? "",
        }))}
        defaultClientId={defaultClientId}
        initialValue={initialValue}
      />}

      <section className={styles.historyPanel} id="historial">
        <div className={styles.historyHeader}>
          <div>
            <span className={styles.eyebrow}>
              Historial
            </span>
            <h2>{folio ? "Cotización seleccionada" : search ? "Resultados de búsqueda" : "Cotizaciones"}</h2>
            {folio && <Link href="/cotizaciones#historial" className={styles.historyLink}>Ver últimas cotizaciones</Link>}
          </div>
          {!folio && (
            <Form className={styles.search} action="/cotizaciones#historial" role="search">
              {Array.from(filters, ([key, value]) => <input key={key} name={key} value={value} type="hidden" />)}
              <input
                aria-label="Buscar cotizaciones"
                defaultValue={search}
                key={search}
                maxLength={100}
                name="buscar"
                placeholder="Folio, cliente, correo o proyecto"
                type="search"
              />
              <button type="submit">Buscar</button>
              {search && <Link className={styles.historyLink} href={historyUrl(1, "")}>Limpiar</Link>}
            </Form>
          )}
        </div>

        {quotations.length === 0 ? (
          <div className={styles.emptyState}>
            <strong>{folio ? "Este folio ya no está disponible" :
              search || page > 1 ? "Sin cotizaciones para mostrar" : "Aún no existen cotizaciones"}</strong>
          </div>
        ) : (
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>Cotización</th>
                  <th>Cliente</th>
                  <th>Proyecto</th>
                  <th>Total</th>
                  <th>Vigencia</th>
                  <th>Estado</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {quotations.map(
                  ({ log, metadata }) => {
                    const payment = paymentByQuotation.get(log.id);
                    const sale = salesByQuotation.get(log.id);
                    const balance = balances.get(log.id);
                    const salePeriod = sale?.saleDate.toISOString().slice(0, 7);
                    const saleHref = sale && `/ventas?periodo=${salePeriod}#venta-${sale.id}`;
                    const cancelled = sale?.status === "CANCELLED";
                    const paidAmount = sale?.payments.reduce((sum, row) => sum + Number(row.amount), 0) ?? 0;
                    const excess = Math.max(0, paidAmount - metadata.totalAmount);
                    const sending = deliveryInProgress(metadata);
                    const isPaid = balance
                      ? sale?.status === "ACTIVE" && balance.remaining === 0
                      : metadata.commercialStatus === "PAID" || payment?.status === "PAID";
                    const isAccepted =
                      !isPaid && accepted.has(log.id);
                    const expired = !!metadata.validUntil && metadata.validUntil < today && !isAccepted && !isPaid;
                    const canAccept =
                      !isAccepted && !isPaid &&
                      metadata.commercialStatus === "SENT" &&
                      metadata.emailStatus === "SENT";
                    const pendingPayment = payment?.status === "PENDING" || payment?.status === "OVERDUE";
                    const reserved = balance?.reserved ?? 0;
                    const needsSaleRepair = !cancelled && (isAccepted || isPaid) &&
                      (!sale || (!pendingPayment && payment?.status !== "PAID" && !paidAmount && !reserved));
                    const order = pendingPayment ? payment.flowOrders[0] : undefined;
                    const flowUrl = order?.status === "PENDING" && payment?.flowOrders.length === 1 &&
                      Number(order.amount) === Number(payment.amount) && balance?.remaining === Number(order.amount) && !reserved
                      ? order.paymentUrl : undefined;
                    const canBill = isAccepted && !needsSaleRepair && (balance?.available ?? 0) > 0 && !order;
                    const acceptedDate = metadata.acceptedAt && new Date(metadata.acceptedAt);
                    const status = historyStatus(metadata, {
                      cancelled, paid: isPaid, accepted: isAccepted, partial: paidAmount > 0, expired, sending,
                    });

                    return (
                    <tr key={log.id} id={"cotizacion-" + log.id}>
                      <td>
                        <strong>{metadata.number}</strong>
                        <small>{metadata.issuedAt ? formatDateKey(metadata.issuedAt) : formatDate(log.createdAt)}</small>
                        <Link className={styles.pdfLink} href={`/api/cotizaciones/${log.id}/pdf`} target="_blank" prefetch={false}>
                          Ver PDF
                        </Link>
                      </td>
                      <td>
                        <strong>
                          {log.clientId ? (
                            <Link className={styles.historyLink} href={"/clientes/" + log.clientId}>{metadata.clientName}</Link>
                          ) : metadata.clientName}
                        </strong>
                        <small>{metadata.recipientEmail}</small>
                      </td>
                      <td>
                        <strong>
                          {metadata.referenceName || metadata.projectName || "Propuesta general"}
                        </strong>
                        {metadata.referenceName && metadata.projectName ? (
                          <small>{metadata.projectName}</small>
                        ) : null}
                      </td>
                      <td>
                        <strong>{formatCurrency(metadata.totalAmount)}</strong>
                        {paidAmount > 0 && <small>Abonado {formatCurrency(paidAmount)}</small>}
                        {sale && <small>Venta #{sale.number}</small>}
                        {excess > 0 && <small className={styles.expired}>Excedente {formatCurrency(excess)}</small>}
                      </td>
                      <td>
                        {acceptedDate && Number.isFinite(acceptedDate.getTime()) ? (
                          <>
                            <strong>Aceptada el {formatDate(acceptedDate)}</strong>
                            {metadata.acceptedBy && <small>Registró {metadata.acceptedBy}</small>}
                          </>
                        ) : (
                          <>
                            <strong className={expired ? styles.expired : undefined}>
                              {expired ? "Venció " : metadata.validUntil ? "Hasta " : ""}{formatDateKey(metadata.validUntil)}
                            </strong>
                            <small>{quotationTerm(metadata.issuedAt, metadata.validUntil)}</small>
                          </>
                        )}
                      </td>
                      <td>
                        <span className={`${styles.status} ${status.style}`}>{status.label}</span>
                        {isAccepted && balance && balance.remaining > 0 && (
                          <small className={styles.outstanding}>Saldo {formatCurrency(balance.remaining)}</small>
                        )}
                        {reserved > 0 && <small>Solicitado {formatCurrency(reserved)}</small>}
                        {(isAccepted || isPaid) && payment && !cancelled && (pendingPayment || payment.status === "PAID") && (
                          <Link
                            className={styles.paymentLink}
                            prefetch={false}
                            href={`/pagos?cobro=${payment.id}#pago-${payment.id}`}
                          >
                            {order ? "Revisar Flow" : payment.status === "PAID" ? "Ver pago" : "Ver en Pagos"}
                          </Link>
                        )}
                      </td>
                      <td>
                        <div
                          className={styles.historyActions}
                        >
                          {!isAccepted && !isPaid && !sending ? (
                            <Link
                              className={styles.secondaryHistoryAction}
                              href={`/cotizaciones?editar=${log.id}`}
                            >
                              {metadata.emailStatus === "SENT" ? "Editar" : "Revisar envío"}
                            </Link>
                          ) : null}
                          <Link
                            className={styles.secondaryHistoryAction}
                            href={`/cotizaciones?duplicar=${log.id}`}
                          >
                            Duplicar
                          </Link>
                          {canAccept || needsSaleRepair ? (
                            <AcceptQuotationButton
                              expired={expired}
                              repairOnly={needsSaleRepair}
                              quotationId={log.id}
                              quotationNumber={metadata.number}
                              version={metadata.deliveryAttemptAt ?? ""}
                            />
                          ) : null}
                          {!isAccepted && !isPaid && !sending ? (
                            <DeleteQuotationButton
                              quotationId={log.id}
                              quotationNumber={metadata.number}
                              version={metadata.deliveryAttemptAt ?? ""}
                            />
                          ) : null}
                          {saleHref && (
                            <Link className={styles.secondaryHistoryAction} prefetch={false} href={saleHref}>
                              {isAccepted && !cancelled ? "Gestionar pagos" : "Ver venta"}
                            </Link>
                          )}
                          {sale && (reserved > 0 || canBill) && (
                            <Link className={styles.acceptButton} prefetch={false} href={`/cobros?venta=${sale.id}`}>
                              {reserved > 0 ? "Ver cobros" : "Preparar cobro"}
                            </Link>
                          )}
                          {isAccepted && flowUrl ? (
                            <a
                              className={styles.flowLink}
                              href={flowUrl}
                              rel="noreferrer"
                              target="_blank"
                            >
                              Pagar con Flow · hasta 3 cuotas
                            </a>
                          ) : null}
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
        {(page > 1 || hasNext) && (
          <nav className={styles.pages} aria-label="Páginas de cotizaciones">
            {page > 1 && <Link className={styles.historyLink} href={historyUrl(page - 1)}>Anterior</Link>}
            <span>Página {page}</span>
            {hasNext && <Link className={styles.historyLink} href={historyUrl(page + 1)}>Siguiente</Link>}
          </nav>
        )}
      </section>
    </main>
  );
}
