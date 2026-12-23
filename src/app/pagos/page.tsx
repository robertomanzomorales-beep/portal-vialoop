import { directPlanCharge } from "@/lib/subscription-charge";
import { recurringKind } from "@/lib/monthly-financials";
import { collectionFields, reviewOpenCharges } from "@/lib/payment-review";
import { getQuotationBalances } from "@/lib/quotation-balances";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { serviceDay } from "@/lib/subscription-renewals";
import ConfirmationLink from "@/app/renovaciones/ConfirmationLink";
import RecordSearch, { searchKey } from "./RecordSearch";
import FlowPaymentButton from "./FlowPaymentButton";
import PaymentEmailManager from "./PaymentEmailManager";
import { linkedSaleDocuments } from "./linked-sales";
import PaymentForm, { CancelPaymentForm, VerifyFlowForm } from "./PaymentForm";
import styles from "./pagos.module.css";

type PaymentsPageProps = {
  searchParams: Promise<{
    filtro?: string;
    buscar?: string;
    mes?: string;
    resultado?: string;
    correo?: string;
    confirmacion?: string;
    cobro?: string;
    comprobante?: string;
  }>;
};

const filterLabels = {
  todos: "Todos",
  abiertos: "Por cobrar",
  revision: "Por revisar",
  vencidos: "Vencidos",
  pendientes: "Pendientes",
  pagados: "Pagados",
  documentos: "Envíos por revisar",
  cancelados: "Cancelados",
  reembolsados: "Reembolsados",
  pruebas: "Pruebas",
};

type PaymentFilter = keyof typeof filterLabels;

function documentStatus(status: string) {
  if (status === "FAILED") return "Error de envío";
  return status === "SENT" ? "Correo enviado" : "Por confirmar";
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

function formatCurrency(
  value: unknown,
) {
  const amount =
    Number(value);

  if (
    !Number.isFinite(amount)
  ) {
    return "$0";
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

function getPaymentStatusLabel(
  status: string,
) {
  const labels: Record<
    string,
    string
  > = {
    PENDING:
      "Pendiente",

    PAID:
      "Pagado",

    OVERDUE:
      "Vencido",

    CANCELLED:
      "Cancelado",

    REFUNDED:
      "Reembolsado",
  };

  return labels[status] ??
    status;
}

function getPaymentMethodLabel(
  method:
    | string
    | null
    | undefined,
) {
  const labels: Record<
    string,
    string
  > = {
    BANK_TRANSFER:
      "Transferencia",

    FLOW:
      "Flow",

    CREDIT_CARD:
      "Crédito",

    DEBIT_CARD:
      "Débito",

    CASH:
      "Efectivo",

    OTHER:
      "Otro",
  };

  if (!method) {
    return "Sin registrar";
  }

  return labels[method] ??
    method;
}

function getFlowStatusLabel(
  status:
    | string
    | null
    | undefined,
) {
  const labels: Record<
    string,
    string
  > = {
    PENDING:
      "Pendiente",

    PAID:
      "Pagada",

    REJECTED:
      "Rechazada",

    CANCELLED:
      "Cancelada",

    ERROR:
      "Error",
  };

  if (!status) {
    return "Sin orden";
  }

  return labels[status] ??
    status;
}

function isTestPayment(
  notes: string | null,
) {
  return Boolean(
    notes?.includes(
      "[PRUEBA]",
    ),
  );
}

const paymentGroups = {
  PENDING: "pendientes",
  OVERDUE: "vencidos",
  PAID: "pagados",
  CANCELLED: "cancelados",
  REFUNDED: "reembolsados",
} as const;

export default async function PaymentsPage({
  searchParams,
}: PaymentsPageProps) {
  await requireUser();
  const resolvedSearchParams =
    await searchParams;

  const requestedFilter = resolvedSearchParams.filtro;
  const activeFilter = typeof requestedFilter === "string" && Object.hasOwn(filterLabels, requestedFilter)
    ? requestedFilter as PaymentFilter
    : "todos";
  const query = typeof resolvedSearchParams.buscar === "string" ? resolvedSearchParams.buscar.trim().slice(0, 120) : "";
  const month = typeof resolvedSearchParams.mes === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(resolvedSearchParams.mes)
    ? resolvedSearchParams.mes : "";
  const filterUrl = (filtro: PaymentFilter) => ({
    pathname: "/pagos", query: { filtro, ...(query && { buscar: query }), ...(month && { mes: month }) },
  });
  const term = searchKey(query);
  const today = serviceDay(new Date());

  // Only read a PDF when actually sending it. The list needs document metadata.
  const records = await prisma.payment.findMany({
    orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
    include: {
      client: { select: { status: true, businessName: true, rut: true, tradeName: true, email: true } },
      subscription: { select: { ...collectionFields.subscription.select, plan: { select: { name: true } } } },
      _count: collectionFields._count,
      flowOrders: {
        orderBy: { createdAt: "desc" },
        select: { status: true, flowOrder: true, paymentUrl: true, amount: true },
      },
      receipt: true,
      invoice: { omit: { fileData: true } },
    },
  });

  const actual = records.filter(row => !isTestPayment(row.notes));
  const [balances, review, documentLinks] = await Promise.all([
    getQuotationBalances(prisma, actual),
    reviewOpenCharges(actual),
    linkedSaleDocuments(prisma, { paymentIds: actual.filter(row => row.status === "PAID").map(row => row.id) }),
  ]);
  const payments = records.flatMap((payment) => {
    if (month && !serviceDay(payment.paidAt ?? payment.dueDate ?? payment.createdAt).startsWith(month)) return [];
    const documentSale = documentLinks.get(payment.id);
    if (term && !searchKey([
      payment.client.rut, payment.invoice?.recipientEmail, payment.receipt?.recipientEmail,
      payment.receipt?.paymentReference, payment.invoice?.fileName, payment.reference,
      payment.client.businessName, payment.client.tradeName, payment.client.email, payment.description,
      payment.subscription?.plan.name, payment.invoice?.invoiceNumber, payment.receipt?.number,
      ...payment.flowOrders.map(order => order.flowOrder), documentSale?.saleInvoice, documentSale?.saleReceipt,
      documentSale && `Venta #${documentSale.number}`,
    ].join(" ")).includes(term)) return [];
    const linked = balances.get(payment.id);
    const pending = payment.status === "PENDING" || payment.status === "OVERDUE";
    const closedFromSale = Boolean(pending && linked && !linked.remaining);
    const extraFlow = payment._count.flowOrders > 1 ||
      (payment._count.flowOrders > 0 && (closedFromSale || (payment.status === "PAID" && payment.method !== "FLOW")));
    const reason = extraFlow ? "Flow confirmó otro pago. Concilia los movimientos antes de volver a cobrar."
      : closedFromSale ? undefined : review.get(payment.id);
    const open = pending && !closedFromSale && !reason;
    const status = closedFromSale
      ? linked?.active ? "PAID" as const : "CANCELLED" as const
      : open && payment.dueDate
        ? serviceDay(payment.dueDate) < today ? "OVERDUE" as const : "PENDING" as const
        : payment.status;
    const amount = linked && open ? linked.remaining : Number(payment.amount);
    const reserved = linked && open ? linked.remaining - linked.available : 0;
    const staleLink = linked && open && (Number(payment.amount) !== linked.remaining ||
      payment.flowOrders.some(order => order.status === "PENDING" && Number(order.amount) !== linked.remaining));
    return [{
      ...payment, amount, status, open, linked, documentSale, reserved, staleLink, closedFromSale, reason,
      group: isTestPayment(payment.notes) ? "pruebas" : reason ? "revision" : paymentGroups[status],
    }];
  });
  const realPayments = payments.filter(row => row.group !== "pruebas");
  function byFilter(filter: PaymentFilter) {
    if (filter === "todos") return realPayments;
    if (filter === "abiertos") return realPayments.filter(row => row.open);
    if (filter === "documentos") {
      return realPayments.filter(row => row.status === "PAID" &&
        [row.invoice?.emailStatus, row.receipt?.emailStatus, row.documentSale?.saleInvoiceStatus,
          row.documentSale?.saleReceiptStatus].some(status => status && status !== "SENT"));
    }
    return payments.filter(row => row.group === filter);
  }
  const count = (group: PaymentFilter) => byFilter(group).length;
  const filters = (Object.keys(filterLabels) as PaymentFilter[])
    .map(value => ({ value, label: filterLabels[value], count: count(value) }))
    .filter(item => !["reembolsados", "revision", "documentos"].includes(item.value) || item.count || activeFilter === item.value);
  const amounts = (filter: PaymentFilter) => byFilter(filter).reduce((sum, row) => sum + row.amount, 0);
  const pendingCount = count("pendientes");
  const overdueCount = count("vencidos");
  const pendingAmount = realPayments.reduce((sum, row) => row.open ? sum + Number(row.amount) : sum, 0);
  const paidAmount = realPayments.reduce((sum, row) => row.status === "PAID" ? sum + Number(row.amount) : sum, 0);
  const filteredPayments = byFilter(activeFilter);
  filteredPayments.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (a.open) return 0; // The database already ordered open payments by due date.
    return (b.paidAt ?? b.updatedAt).getTime() - (a.paidAt ?? a.updatedAt).getTime();
  });
  const selected = payments.find(row => row.id === resolvedSearchParams.cobro);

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
          <h1>Pagos y hosting</h1>
          <p>El filtro de mes usa la fecha de pago o, si está pendiente, el vencimiento.</p>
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
            href="/renovaciones"
          >
            Ver renovaciones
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

      {resolvedSearchParams.resultado === "correo-invalido" && (
        <div role="alert" className={styles.noticeMessage}>
          Revisa el destinatario, asunto y mensaje de la confirmación. El pago sigue pendiente.
        </div>
      )}
      {resolvedSearchParams.resultado === "revisar-abono" && (
        <div role="alert" className={styles.noticeMessage}>
          Los abonos de Ventas cambiaron. Abre Registrar pago para elegir el abono correcto o confirmar que es un ingreso distinto.
        </div>
      )}
      {resolvedSearchParams.resultado === "revisar-vigencia" && (
        <div className={styles.noticeMessage} role="status">Revisa el estado y el importe del cobro en Renovaciones o en la ficha del cliente antes de continuar.</div>
      )}
      {resolvedSearchParams.resultado === "fecha-invalida" && (
        <div role="alert" className={styles.noticeMessage}>La fecha del pago debe ser hoy o anterior.</div>
      )}
      {resolvedSearchParams.resultado === "flow-configuracion" && (
        <div role="alert" className={styles.noticeMessage}>Falta configurar la URL de retorno de Flow. El cobro sigue pendiente.</div>
      )}
      {resolvedSearchParams.resultado === "flow-verificacion-fallida" && (
        <div role="alert" className={styles.noticeMessage}>
          {selected?.flowOrders.some(order => order.status === "ERROR")
            ? "La orden de Flow tiene datos inconsistentes. Compara el monto de la orden con el cobro antes de continuar."
            : "No se pudo validar la orden con Flow. La transferencia no se registró. Usa «Verificar en Flow» para consultar de nuevo."}
        </div>
      )}
      {resolvedSearchParams.resultado === "vinculo-cotizacion" && (
        <div role="alert" className={styles.noticeMessage}>
          El cobro no coincide con una única cotización del cliente. Revisa los datos de la cotización y la venta antes de acreditar el pago.
        </div>
      )}
      {resolvedSearchParams.resultado === "flow-pagado" && (
        <div role="status" className={styles.successMessage}>Flow confirmó el pago. No se agregó una transferencia.</div>
      )}
      {resolvedSearchParams.resultado === "flow-pendiente" && (
        <div role="status" className={styles.noticeMessage}>
          Flow sigue pendiente. Si el cliente cambió de medio y ya recibiste el dinero, elige «Registrar transferencia».
        </div>
      )}
      {resolvedSearchParams.resultado === "flow-cerrado" && (
        <div role="status" className={styles.noticeMessage}>La orden de Flow se cerró sin pago.</div>
      )}
      {resolvedSearchParams.resultado === "monto-invalido" && (
        <div role="alert" className={styles.noticeMessage}>Ingresa el importe completo del cobro en pesos. Puedes registrar abonos parciales en una venta vinculada.</div>
      )}
      {selected && (
        <div className={styles.noticeMessage}>
          {selected.client.businessName} · {selected.description} · {formatCurrency(selected.amount)}{" "}
          <Link href={filteredPayments.includes(selected) ? `#pago-${selected.id}` : `/pagos?filtro=${selected.group}#pago-${selected.id}`}>Ir al cobro</Link>
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "creado" && (
        <div
          className={
            styles.successMessage
          }
        >
          El cobro fue generado
          correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "existente" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          Esta renovación ya tenía un
          cobro generado.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "flow-creado" && (
        <div
          className={
            styles.successMessage
          }
        >
          La orden Flow fue creada
          correctamente. El botón
          “Pagar con Flow · hasta 3 cuotas” ya está
          disponible en el cobro.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "flow-existente" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          Este cobro ya tiene una orden
          Flow pendiente. Utiliza el
          botón “Pagar con Flow · hasta 3 cuotas”.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "flow-sin-correo" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          No fue posible crear la orden
          Flow porque el cliente no
          tiene un correo electrónico
          válido.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "flow-sin-monto" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          No fue posible crear la orden
          Flow porque el cobro no tiene
          un monto válido.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "flow-error" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          Flow rechazó la solicitud o
          no fue posible conectarse.
          El cobro sigue disponible para registrar una transferencia.
        </div>
      )}

      {resolvedSearchParams.resultado === "operacion-registrada" && (
        <div className={styles.noticeMessage} role="alert">
          Esta operación ya figura en los pagos de la venta. Revisa el número de operación.
        </div>
      )}
      {resolvedSearchParams.resultado === "saldo-cotizacion" && (
        <div className={styles.noticeMessage} role="alert">
          El importe excede el saldo disponible o la venta cambió. Revisa los abonos y cobros abiertos en la venta.
        </div>
      )}
      {resolvedSearchParams.resultado === "abonado" && (
        <div className={styles.successMessage} role="status">Abono registrado en la venta. El cobro muestra el saldo pendiente.</div>
      )}
      {resolvedSearchParams.resultado === "cobro-modificado" && (
        <div className={styles.noticeMessage}>
          Otro registro actualizó el cobro. Consulta el estado vigente en la lista.
        </div>
      )}

      {resolvedSearchParams.correo && (
        <div className={resolvedSearchParams.correo === "sent" ? styles.successMessage : styles.noticeMessage}>
          {resolvedSearchParams.correo === "sent" && "El servidor aceptó la confirmación de pago."}
          {resolvedSearchParams.correo === "queued" && "Pago registrado. El envío se reintentará automáticamente."}
          {resolvedSearchParams.correo === "unknown" && "Pago registrado. El envío está pendiente de verificación."}
          {resolvedSearchParams.correo === "failed" && "Pago registrado. Falló el envío de la confirmación al cliente."}{" "}
          {selected && <ConfirmationLink id={resolvedSearchParams.confirmacion} clientId={selected.clientId} />}
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "pagado" && (
        <div
          className={
            styles.successMessage
          }
        >
          El pago fue registrado
          correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "pagado-renovacion-creada" && (
        <div
          className={
            styles.successMessage
          }
        >
          El pago fue registrado, la
          renovación anterior quedó
          cerrada y se creó el próximo
          vencimiento.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "pagado-renovacion-existente" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          El pago fue registrado. La
          próxima renovación ya existía
          y no fue duplicada.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "pagado-sin-renovar" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          El pago fue registrado, pero
          no se creó una nueva
          renovación.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "pagado-prueba" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          El registro de prueba fue
          guardado. No se modificó la
          renovación ni la fecha del
          cliente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "cancelado" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          El cobro fue cancelado
          correctamente.
        </div>
      )}

      {resolvedSearchParams.comprobante ===
        "enviado" && (
        <div
          className={
            styles.successMessage
          }
        >
          El comprobante de pago fue
          enviado automáticamente al
          cliente.
        </div>
      )}

      {resolvedSearchParams.comprobante ===
        "fallido" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          El pago quedó registrado,
          pero el correo del comprobante
          no pudo enviarse. El documento
          conserva su mismo número y
          puede reenviarse desde este
          registro.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "comprobante-enviado" && (
        <div
          className={
            styles.successMessage
          }
        >
          El comprobante fue emitido y
          enviado correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "comprobante-reenviado" && (
        <div
          className={
            styles.successMessage
          }
        >
          El comprobante fue reenviado
          correctamente sin cambiar su
          número.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "comprobante-error" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          No fue posible enviar el
          comprobante. Revisa el correo
          del cliente y la configuración
          SMTP.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "factura-enviada" && (
        <div
          className={
            styles.successMessage
          }
        >
          La factura fue guardada y
          enviada correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "factura-reenviada" && (
        <div
          className={
            styles.successMessage
          }
        >
          La factura fue reenviada
          correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "factura-guardada-envio-fallido" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          La factura quedó guardada,
          pero el correo no pudo
          enviarse. Puedes reenviarla
          desde el mismo pago sin volver
          a cargar el PDF.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "factura-error" && (
        <div
          className={
            styles.noticeMessage
          }
        >
          No fue posible guardar o
          enviar la factura. Revisa el
          número, la fecha y que el PDF
          no supere los 4 MB.
        </div>
      )}

      <section className={styles.summary} aria-label="Resumen de cobros">
        <Link prefetch={false} href={filterUrl("abiertos")}>
          <span>Por cobrar</span>
          <strong>{formatCurrency(pendingAmount)}</strong>
          <p>{count("abiertos")} abiertos</p>
        </Link>
        <Link prefetch={false} href={filterUrl("vencidos")} className={overdueCount ? styles.alertCard : undefined}>
          <span>Vencidos</span>
          <strong>{formatCurrency(amounts("vencidos"))}</strong>
          <p>{overdueCount} fuera de plazo</p>
        </Link>
        <Link prefetch={false} href={filterUrl("pendientes")}>
          <span>Pendientes</span>
          <strong>{formatCurrency(amounts("pendientes"))}</strong>
          <p>{pendingCount} en plazo</p>
        </Link>
        <Link prefetch={false} href={filterUrl("pagados")}>
          <span>Total pagado</span>
          <strong className={styles.paidAmount}>{formatCurrency(paidAmount)}</strong>
          <p>{count("pagados")} pagados</p>
        </Link>
      </section>

      <nav
        aria-label="Filtros de pagos"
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
              aria-current={activeFilter === filter.value ? "page" : undefined}
              prefetch={false}
              href={filterUrl(filter.value)}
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
            <h2>{activeFilter === "todos" ? "Registro financiero" : filterLabels[activeFilter]}</h2>
            <p>{filteredPayments.length} {filteredPayments.length === 1 ? "registro" : "registros"}{query && ` para “${query}”`}</p>
          </div>
          <RecordSearch path="/pagos" filter={activeFilter} query={query} month={month} />
        </div>

        {filteredPayments.length ===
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
              $
            </div>

            <h3>
              No existen pagos para
              este filtro
            </h3>

            <Link className={styles.viewButton} href="/pagos">Ver todos los cobros</Link>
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
                  <th>Descripción</th>
                  <th>Vencimiento</th>
                  <th>Monto</th>
                  <th>Estado</th>
                  <th>Pago</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>

              <tbody>
                {filteredPayments.map(
                  (payment) => {
                    const isTest =
                      isTestPayment(
                        payment.notes,
                      );

                    const activeOrders = payment.flowOrders.filter(order => order.status === "PENDING" || order.status === "ERROR");
                    const pendingFlow = activeOrders.length > 0;
                    const latestFlowOrder = activeOrders[0] ?? payment.flowOrders[0];
                    const flowUrl = activeOrders.length === 1 && latestFlowOrder.status === "PENDING" &&
                      Number(latestFlowOrder.amount) === payment.amount ? latestFlowOrder.paymentUrl : null;
                    const available = payment.open && !isTest && !payment.reserved;
                    const canManage = available && !payment.staleLink;
                    const canCorrect = Boolean(payment.reason && !payment._count.flowOrders && !isTest);
                    const canRecord = available || (canCorrect && !payment.linked &&
                      !payment.reference?.startsWith("renewal:") && !payment.subscription);

                    return (
                      <tr
                        id={`pago-${payment.id}`}
                        key={payment.id}
                      >
                        <td data-label="Cliente">
                          <Link
                            className={
                              styles.clientLink
                            }
                            prefetch={false}
                            href={`/clientes/${payment.clientId}`}
                          >
                            <strong>
                              {
                                payment.client
                                  .businessName
                              }
                            </strong>

                            <span>
                              {payment.client
                                .email ??
                                "Sin correo registrado"}
                            </span>
                          </Link>
                        </td>

                        <td data-label="Descripción">
                          <strong
                            className={
                              styles.description
                            }
                          >
                            {
                              payment.description
                            }
                          </strong>

                          <span
                            className={
                              styles.secondaryText
                            }
                          >
                            {payment.reference?.startsWith("renewal:") ? (
                              <Link prefetch={false} href={`/renovaciones?renovacion=${payment.reference.slice(8)}#renewal-${payment.reference.slice(8)}`}>
                                {payment.subscription?.plan.name || "Ver renovación"}
                              </Link>
                            ) : payment.subscription?.plan.name ?? (
                              payment.reference?.startsWith("sale:") ? "Venta vinculada" :
                              payment.reference?.startsWith("quotation:") ? "Cotización" :
                              payment.reference || "Cobro manual"
                            )}
                          </span>

                          {payment.receipt && <span className={styles.secondaryText}>
                            Comprobante N.º {payment.receipt.number} · {documentStatus(payment.receipt.emailStatus)}
                          </span>}
                          {payment.invoice && <span className={styles.secondaryText}>
                            Factura N.º {payment.invoice.invoiceNumber} · {documentStatus(payment.invoice.emailStatus)}
                          </span>}
                          {payment.documentSale?.saleReceiptStatus && <span className={styles.secondaryText}>
                            Recibo N.º {payment.documentSale.saleReceipt} en Ventas · {documentStatus(payment.documentSale.saleReceiptStatus)}
                          </span>}
                          {payment.documentSale?.saleInvoiceStatus && <span className={styles.secondaryText}>
                            Factura N.º {payment.documentSale.saleInvoice} en Ventas · {documentStatus(payment.documentSale.saleInvoiceStatus)}
                          </span>}
                          {latestFlowOrder && (
                            <span
                              className={
                                styles.secondaryText
                              }
                            >
                              Flow:{" "}
                              {getFlowStatusLabel(
                                latestFlowOrder.status,
                              )}

                              {latestFlowOrder.flowOrder
                                ? ` · Orden ${latestFlowOrder.flowOrder}`
                                : ""}
                            </span>
                          )}
                        </td>

                        <td data-label="Vencimiento">
                          {formatDate(
                            payment.dueDate,
                          )}
                        </td>

                        <td data-label="Monto">
                          <strong
                            className={
                              styles.price
                            }
                          >
                            {formatCurrency(
                              payment.amount,
                            )}
                          </strong>
                        </td>

                        <td data-label="Estado">
                          <span
                            className={`${
                              styles.status
                            } ${
                              styles[
                                `status${payment.status
                                  .charAt(
                                    0,
                                  )
                                  .toUpperCase()}${payment.status
                                  .slice(
                                    1,
                                  )
                                  .toLowerCase()}`
                              ] ?? ""
                            }`}
                          >
                            {payment.reason ? "Por revisar" : getPaymentStatusLabel(payment.status)}
                          </span>
                          {payment.reason && <span className={styles.secondaryText}>{payment.reason}</span>}
                          {isTest && <span className={styles.recordBadge}>Prueba</span>}
                        </td>

                        <td data-label="Pago">
                          {payment.paidAt ? formatDate(payment.paidAt) : "—"}
                          {payment.method && (
                            <span className={styles.secondaryText}>{getPaymentMethodLabel(payment.method)}</span>
                          )}
                        </td>

                        <td>
                          <div
                            className={
                              styles.actions
                            }
                          >
                            {payment.linked && payment.linked.saleId !== payment.documentSale?.saleId && (
                              <Link className={styles.viewButton}
                                href={`/ventas?periodo=${payment.linked.period}#venta-${payment.linked.saleId}`}>
                                {payment.closedFromSale ? "Ver conciliación en Ventas" : "Ver venta"}
                              </Link>
                            )}
                            {payment.reserved > 0 && (
                              <span className={styles.secondaryText}>Hay {formatCurrency(payment.reserved)} en Cobros. Gestionar desde la venta.</span>
                            )}
                            {payment.staleLink && (
                              <span className={styles.secondaryText}>El importe original cambió. El saldo de la venta es {formatCurrency(payment.amount)}.</span>
                            )}
                            {payment.reason && !payment._count.flowOrders && (
                              <Link className={styles.viewButton} href={`/clientes/${payment.clientId}?vista=movimientos`}>Ver movimientos</Link>
                            )}
                            {payment.open && !isTest && pendingFlow && (
                              <VerifyFlowForm paymentId={payment.id} version={payment.updatedAt.toISOString()} />
                            )}
                            {canManage && flowUrl && (
                              <a className={styles.primaryAction} href={flowUrl} rel="noreferrer" target="_blank">
                                Pagar con Flow · hasta 3 cuotas
                              </a>
                            )}
                            {canManage && !pendingFlow && <FlowPaymentButton paymentId={payment.id} />}
                            {canRecord && (
                              <PaymentForm
                                version={payment.updatedAt.toISOString()}
                                allowsPartial={Boolean(payment.linked)}
                                matchService={Boolean(recurringKind(payment))}
                                pendingFlow={pendingFlow}
                                renewal={Boolean(!payment.linked && (payment.reference?.startsWith("renewal:") || directPlanCharge(payment)))}
                                recipient={payment.client.email}
                                amount={Number(
                                  payment.amount,
                                )}
                                clientName={
                                  payment.client
                                    .businessName
                                }
                                description={
                                  payment.description
                                }
                                paymentId={
                                  payment.id
                                }
                              />
                            )}
                            {(canManage || canCorrect) && (
                              <CancelPaymentForm
                                version={payment.updatedAt.toISOString()}
                                paymentId={payment.id}
                                clientName={payment.client.businessName}
                                amount={payment.amount}
                                pendingFlow={pendingFlow}
                              />
                            )}

                            {payment.documentSale && (
                              <Link className={styles.viewButton}
                                href={`/ventas?periodo=${payment.documentSale.period}#venta-${payment.documentSale.saleId}`}>
                                Documentos en venta #{payment.documentSale.number}
                              </Link>
                            )}
                            {payment.status === "PAID" && (!payment.documentSale || payment.receipt || payment.invoice) &&
                              !payment.closedFromSale && !isTest && (
                              <PaymentEmailManager
                                existingOnly={Boolean(payment.documentSale)}
                                amount={Number(
                                  payment.amount,
                                )}
                                clientEmail={
                                  payment.client
                                    .email
                                }
                                clientName={
                                  payment.client
                                    .businessName
                                }
                                description={
                                  payment.description
                                }
                                invoice={payment.invoice ? {
                                  invoiceNumber: payment.invoice.invoiceNumber,
                                  recipientEmail: payment.invoice.recipientEmail,
                                  fileName: payment.invoice.fileName,
                                  emailStatus: payment.invoice.emailStatus,
                                  lastError: payment.invoice.lastError,
                                  version: payment.invoice.updatedAt.toISOString(),
                                } : null}
                                paidAt={payment.paidAt ? serviceDay(payment.paidAt) : null}
                                paymentId={payment.id}
                                paymentMethod={payment.method}
                                receipt={payment.receipt ? {
                                  number: payment.receipt.number,
                                  recipientName: payment.receipt.recipientName,
                                  recipientEmail: payment.receipt.recipientEmail,
                                  serviceDescription: payment.receipt.serviceDescription,
                                  projectReference: payment.receipt.projectReference,
                                  coveragePeriod: payment.receipt.coveragePeriod,
                                  paymentReference: payment.receipt.paymentReference,
                                  netAmount: Number(payment.receipt.netAmount),
                                  taxAmount: Number(payment.receipt.taxAmount),
                                  totalAmount: Number(payment.receipt.totalAmount),
                                  emailStatus: payment.receipt.emailStatus,
                                  lastError: payment.receipt.lastError,
                                  version: payment.receipt.updatedAt.toISOString(),
                                } : null}
                              />
                            )}

                            <Link
                              className={
                                styles.viewButton
                              }
                              prefetch={false}
                              href={`/clientes/${payment.clientId}`}
                            >
                              Ver cliente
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
