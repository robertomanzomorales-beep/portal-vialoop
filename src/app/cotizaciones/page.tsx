import { chargeBalances, balanceFields } from "@/app/cobros/balance";
import Form from "next/form";
import Link from "next/link";
import { chileDateKey } from "@/app/clientes/client-view";
import { deliveryInProgress } from "./delivery";
import { prisma } from "@/lib/prisma";
import { parseQuotationMetadata } from "@/lib/quotation";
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

function paymentPriority(status: string) {
  if (status === "PAID") return 3;
  if (status === "PENDING" || status === "OVERDUE") return 2;
  return 1;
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
  const saleIds = quotations.flatMap(({ metadata }) => metadata.saleId ? [metadata.saleId] : []);
  const [sales, quotationPayments] = await Promise.all([
    saleIds.length ? prisma.sale.findMany({
      where: { id: { in: saleIds } },
      select: { id: true, clientId: true, saleDate: true, ...balanceFields },
    }) : [],
    paymentReferences.length > 0
      ? prisma.payment.findMany({
          where: {
            AND: [{ OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] }],
            OR: [
              { reference: { in: paymentReferences } },
              ...(linkedPaymentIds.length > 0
                ? [{ id: { in: linkedPaymentIds } }]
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
              select: { paymentUrl: true, amount: true },
              where: { status: "PENDING" },
              orderBy: { createdAt: "desc" },
              take: 1,
            },
          },
          orderBy: { createdAt: "desc" },
        })
      : [],
  ]);
  const salesById = new Map(sales.map(sale => [sale.id, sale]));
  const paymentByQuotation = new Map<string, (typeof quotationPayments)[number]>();

  for (const payment of quotationPayments) {
    const quotationId = payment.reference?.startsWith("quotation:")
      ? payment.reference.replace("quotation:", "")
      : quotations.find(({ metadata }) => metadata.flowPaymentId === payment.id)?.log.id;

    const current = quotationId
      ? paymentByQuotation.get(quotationId)
      : null;

    const quote = quotations.find(row => row.log.id === quotationId)?.metadata;
    if (
      quotationId && quote?.clientId === payment.clientId &&
      (!current || paymentPriority(payment.status) > paymentPriority(current.status) ||
        (paymentPriority(payment.status) === paymentPriority(current.status) && quote.flowPaymentId === payment.id))
    ) {
      paymentByQuotation.set(quotationId, payment);
    }
  }

  const accepted = new Set(quotations
    .filter(({ log, metadata }) =>
      metadata.saleId || metadata.commercialStatus === "ACCEPTED" ||
      metadata.commercialStatus === "PAID" ||
      paymentByQuotation.get(log.id)?.status === "PAID",
    )
    .map(({ log }) => log.id));
  const sent = quotations.filter(({ log, metadata }) =>
    metadata.emailStatus === "SENT" || accepted.has(log.id),
  );
  const quotedAmount = sent.reduce((sum, item) => sum + item.metadata.totalAmount, 0);
  const needsAttention = quotations.length - sent.length;
  const sourceMetadata = sourceLog
    ? parseQuotationMetadata(sourceLog.metadata)
    : null;
  const locked = editar && sourceMetadata && (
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
                  <th>Número</th>
                  <th>Fecha</th>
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
                    const linked = metadata.saleId ? salesById.get(metadata.saleId) : undefined;
                    const sale = linked?.clientId === metadata.clientId ? linked : undefined;
                    const salePeriod = sale?.saleDate.toISOString().slice(0, 7);
                    const balance = sale && chargeBalances(sale);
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
                    const hasActivePayment =
                      payment &&
                      ["PENDING", "OVERDUE", "PAID"].includes(
                        payment.status,
                      );
                    const needsSaleRepair = sale?.status !== "CANCELLED" && (isAccepted || isPaid) &&
                      (!sale || (!hasActivePayment && !isPaid && balance?.remaining === metadata.totalAmount));
                    const order = payment?.flowOrders[0];
                    const flowUrl = order && payment && ["PENDING", "OVERDUE"].includes(payment.status)
                      && Number(order.amount) === Number(payment.amount)
                      && (!balance || (balance.remaining === Number(order.amount) && !balance.reserved))
                      ? order.paymentUrl : undefined;

                    return (
                    <tr key={log.id} id={"cotizacion-" + log.id}>
                      <td>
                        <strong>{metadata.number}</strong>
                      </td>
                      <td>{metadata.issuedAt ? formatDateKey(metadata.issuedAt) : formatDate(log.createdAt)}</td>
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
                        <strong>
                          {formatCurrency(metadata.totalAmount)}
                        </strong>
                      </td>
                      <td>
                        <strong className={expired ? styles.expired : undefined}>
                          {expired ? "Venció " : metadata.validUntil ? "Vence " : ""}{formatDateKey(metadata.validUntil)}
                        </strong>
                        <small>{quotationTerm(metadata.issuedAt, metadata.validUntil)}</small>
                      </td>
                      <td>
                        <span
                          className={`${styles.status} ${
                            isPaid
                              ? styles.statusPaid
                              : isAccepted
                                ? styles.statusAccepted
                                : metadata.emailStatus === "FAILED"
                                ? styles.statusFailed
                                : metadata.emailStatus === "SENT"
                                  ? expired ? styles.statusAccepted : styles.statusSent
                                  : styles.statusPending
                          }`}
                        >
                          {isPaid
                            ? "Pagada"
                            : isAccepted
                              ? sale?.status === "CANCELLED" ? "Venta anulada" :
                                balance && balance.remaining < metadata.totalAmount
                                  ? `Saldo ${formatCurrency(balance.remaining)}` : "Aceptada · pago pendiente"
                              : metadata.emailStatus === "FAILED"
                              ? "No enviada"
                              : metadata.emailStatus === "SENT"
                                ? expired ? "Vencida" : "Enviada · por aceptar"
                                : sending ? "Enviando…" : "Por confirmar"}
                        </span>
                        {metadata.acceptedBy ? (
                          <small>Aceptó {metadata.acceptedBy}</small>
                        ) : null}
                      </td>
                      <td>
                        <div
                          className={styles.historyActions}
                        >
                          <Link
                            className={styles.pdfLink}
                            href={`/api/cotizaciones/${log.id}/pdf`}
                            target="_blank"
                          >
                            Ver PDF
                          </Link>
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
                          {salePeriod ? (
                            <Link
                              className={styles.secondaryHistoryAction}
                              href={"/ventas?periodo=" + salePeriod + "#venta-" + metadata.saleId}
                            >
                              Ver venta
                            </Link>
                          ) : null}
                          {(isAccepted || isPaid) && payment ? (
                            <Link
                              className={styles.secondaryHistoryAction}
                              href={`/pagos?cobro=${payment.id}#pago-${payment.id}`}
                            >
                              Ver cobro
                            </Link>
                          ) : null}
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
