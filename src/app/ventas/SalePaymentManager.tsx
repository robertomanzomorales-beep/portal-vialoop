"use client";

import Link from "next/link";
import SalesDialog from "./SalesDialog";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  getSalePaymentInvoiceStatus,
  registerSalePayment,
  saveSalePaymentInvoice,
  sendSalePaymentInvoice,
  sendSalePaymentReceipt,
  type FinancialActionState,
} from "./financial-actions";
import { MAX_INVOICE_BYTES, SALE_INVOICE_ATTEMPT_WINDOW, type SaleInvoiceSummary } from "./invoice-summary";
import styles from "./ventas.module.css";

type EmailStatus = "PENDING" | "SENT" | "FAILED";

export type SalePaymentItem = {
  id: string;
  linkedPayment?: { paymentId: string; paymentReceipt: number | null; paymentInvoice: string | null };
  amount: number;
  formattedAmount: string;
  paidAt: string;
  displayDate: string;
  method: string;
  methodLabel: string;
  reference: string;
  notes: string;
  receipt: {
    number: number;
    recipientName: string;
    recipientEmail: string;
    serviceDescription: string;
    projectReference: string;
    paymentReference: string;
    netAmount: number;
    taxAmount: number;
    totalAmount: number;
    balanceAmount: number;
    emailStatus: EmailStatus;
    sendAttempts: number;
    lastError: string;
  } | null;
  invoice: SaleInvoiceSummary | null;
};

export type SaleFinancialItem = {
  id: string;
  number: number;
  status: "ACTIVE" | "CANCELLED";
  hasCharges: boolean;
  flowPaymentId?: string;
  available: number;
  openCharges: { id: string; number: number; amount: number }[];
  clientName: string;
  contactName: string;
  clientEmail: string;
  service: string;
  grossAmount: number;
  formattedGrossAmount: string;
  paidAmount: number;
  formattedPaidAmount: string;
  balanceAmount: number;
  formattedBalanceAmount: string;
  financialStatus: "UNPAID" | "PARTIAL" | "PAID";
  payments: SalePaymentItem[];
};

const initialState: FinancialActionState = {
  ok: false,
  message: "",
};

const pesos = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
}

function amountsFromTotal(total: number) {
  const net = Math.round(total / 1.19);

  return {
    net,
    tax: total - net,
  };
}

function usePaymentForm(
  action: (previous: FinancialActionState, form: FormData) => Promise<FinancialActionState>,
) {
  const [state, setState] = useState(initialState);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setState(initialState);
    try {
      setState(await action(state, new FormData(event.currentTarget)));
    } catch {
      setState({ ok: false, message: "Se interrumpió la respuesta. Revisa el historial antes de repetir la operación." });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { state, pending, submit };
}

function ActionMessage({ state }: { state: FinancialActionState }) {
  if (!state.message) {
    return null;
  }

  return (
    <p
      role={state.ok ? "status" : "alert"}
      className={
        state.ok ? styles.formSuccess : styles.formError
      }
    >
      {state.message}
    </p>
  );
}

function EmailStatusBadge({ status, pendingLabel = "Pendiente" }: { status: EmailStatus; pendingLabel?: string }) {
  return (
    <span
      className={`${styles.emailStatus} ${
        status === "SENT"
          ? styles.emailSent
          : status === "FAILED"
            ? styles.emailFailed
            : styles.emailPending
      }`}
    >
      {status === "SENT"
        ? "Enviado"
        : status === "FAILED"
          ? "No enviado"
          : pendingLabel}
    </span>
  );
}

function RegisterPaymentForm({
  sale,
}: {
  sale: SaleFinancialItem;
}) {
  const { state, pending, submit } = usePaymentForm(registerSalePayment.bind(null, sale.id));
  const { available } = sale;
  const [received, setReceived] = useState(available);
  const day = today();
  const balance = sale.balanceAmount - received;

  function register(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    const matches = sale.payments.some(payment =>
      payment.method === form.get("method") && payment.paidAt === form.get("paidAt") && payment.amount === received,
    );
    if (matches && !String(form.get("reference") ?? "").trim() &&
        !window.confirm(`Ya hay un abono de ${pesos.format(received)} con esa fecha y medio de pago. ¿Recibiste otro pago por el mismo monto?`)) {
      event.preventDefault();
      return;
    }
    return submit(event);
  }

  return (
    <form method="post" onSubmit={register} className={styles.financeForm}>
      <input type="hidden" name="expectedBalance" value={sale.balanceAmount} />
      {sale.openCharges.length > 0 && (
        <p className={styles.documentNote}>
          Para registrar un pago total o parcial de un cobro abierto, selecciona el cobro.
        </p>
      )}
      {sale.openCharges.map((charge) => (
        <Link className={styles.textButton} href={`/cobros?venta=${sale.id}#cobro-${charge.id}`} key={charge.id} prefetch={false}>
          Gestionar cobro N.º {charge.number} · ${charge.amount.toLocaleString("es-CL")}
        </Link>
      ))}
      {available > 0 && (
        <>
          <div className={styles.financeSectionHeader}>
            <h3>Registrar pago o abono</h3>
            <Link className={styles.textButton} href={`/cobros?venta=${sale.id}`} prefetch={false}>
              Solicitar cobro
            </Link>
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Monto recibido, IVA incluido</span>
              <input
                defaultValue={available}
                onChange={event => setReceived(Number(event.target.value))}
                max={available}
                min="1"
                name="amount"
                required
                step="1"
                type="number"
              />
            </label>

            <label className={styles.field}>
              <span>Fecha del pago</span>
              <input defaultValue={day} max={day} name="paidAt" required type="date" />
            </label>

            <label className={styles.field}>
              <span>Medio de pago</span>
              <select defaultValue="BANK_TRANSFER" name="method">
                <option value="BANK_TRANSFER">Transferencia bancaria</option>
                <option value="FLOW">Flow</option>
                <option value="CREDIT_CARD">Tarjeta de crédito</option>
                <option value="DEBIT_CARD">Tarjeta de débito</option>
                <option value="CASH">Efectivo</option>
                <option value="OTHER">Otro</option>
              </select>
            </label>

            <label className={styles.field}>
              <span>N.º de operación</span>
              <input name="reference" placeholder="Opcional" type="text" />
            </label>

            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>Observaciones</span>
              <textarea name="notes" placeholder="Opcional" rows={2} />
            </label>
          </div>

          <ActionMessage state={state} />

          <div className={styles.formActions}>
            <div className={styles.paymentPreview} aria-live="polite">
              {received > 0 && received <= available && (
                <span>Saldo después del pago <strong>{pesos.format(balance)}</strong></span>
              )}
              {sale.balanceAmount > available && <small>En cobros abiertos {pesos.format(sale.balanceAmount - available)}</small>}
            </div>
            <button className={styles.primaryButton} disabled={pending} type="submit">
              {pending ? "Registrando…" : balance > 0 ? "Registrar abono" : "Registrar pago"}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

function ReceiptForm({
  sale,
  payment,
}: {
  sale: SaleFinancialItem;
  payment: SalePaymentItem;
}) {
  const defaults = amountsFromTotal(payment.amount);
  const reference = payment.receipt?.paymentReference || payment.reference;
  const { state, pending, submit } = usePaymentForm(sendSalePaymentReceipt.bind(null, payment.id));

  function sendReceipt(event: FormEvent<HTMLFormElement>) {
    if (payment.receipt && payment.receipt.emailStatus !== "FAILED" &&
      !window.confirm("Este recibo ya registra un envío o un intento. ¿Quieres reenviarlo?")) {
      event.preventDefault();
      return;
    }
    return submit(event);
  }

  return (
    <form method="post" onSubmit={sendReceipt} className={styles.documentForm}>
      <input name="sendAttempts" type="hidden" value={payment.receipt?.sendAttempts ?? 0} />
      <div className={styles.documentTitle}>
        <div>
          <strong>Recibo desde pagos@vialoop.cl</strong>
          <small>
            {payment.receipt
              ? `Recibo N.º ${String(payment.receipt.number).padStart(4, "0")}`
              : "Aún no emitido"}
          </small>
        </div>
        {payment.receipt ? (
          <EmailStatusBadge status={payment.receipt.emailStatus} />
        ) : null}
      </div>

      <div className={styles.formGrid}>
        <label className={styles.field}>
          <span>Nombre del destinatario</span>
          <input
            defaultValue={
              payment.receipt?.recipientName ||
              sale.contactName ||
              sale.clientName
            }
            name="recipientName"
            required
          />
        </label>

        <label className={styles.field}>
          <span>Correo</span>
          <input
            defaultValue={
              payment.receipt?.recipientEmail || sale.clientEmail
            }
            name="recipientEmail"
            required
            type="email"
          />
        </label>

        <label className={`${styles.field} ${styles.fullWidth}`}>
          <span>Servicio pagado</span>
          <input
            defaultValue={
              payment.receipt?.serviceDescription || sale.service
            }
            name="serviceDescription"
            required
          />
        </label>

        <label className={styles.field}>
          <span>Dominio o proyecto</span>
          <input
            defaultValue={payment.receipt?.projectReference || ""}
            name="projectReference"
            placeholder="Opcional"
          />
        </label>

        <label className={styles.field}>
          <span>N.º de operación</span>
          <input
            defaultValue={reference.startsWith("payment:") ? "" : reference}
            name="paymentReference"
            placeholder="Opcional"
          />
        </label>

        <label className={styles.field}>
          <span>Monto neto</span>
          <input
            defaultValue={payment.receipt?.netAmount ?? defaults.net}
            min="0"
            name="netAmount"
            required
            type="number"
          />
        </label>

        <label className={styles.field}>
          <span>IVA 19%</span>
          <input
            defaultValue={payment.receipt?.taxAmount ?? defaults.tax}
            min="0"
            name="taxAmount"
            required
            type="number"
          />
        </label>

        <label className={styles.field}>
          <span>Total pagado</span>
          <input
            defaultValue={payment.receipt?.totalAmount ?? payment.amount}
            min="1"
            name="totalAmount"
            required
            type="number"
          />
        </label>

        <label className={styles.field}>
          <span>Saldo actual de la venta</span>
          <input
            value={sale.balanceAmount}
            disabled
            type="number"
          />
        </label>
      </div>

      <ActionMessage state={state} />
      {!state.message && payment.receipt?.lastError ? (
        <p className={styles.formError}>{payment.receipt.lastError}</p>
      ) : null}

      <div className={styles.formActions}>
        <button className={styles.primaryButton} disabled={pending} type="submit">
          {pending ? "Enviando…" : payment.receipt ? "Actualizar y reenviar recibo" : "Enviar recibo"}
        </button>
      </div>
    </form>
  );
}

function InvoiceForm({
  sale,
  payment,
}: {
  sale: SaleFinancialItem;
  payment: SalePaymentItem;
}) {
  const defaults = amountsFromTotal(payment.amount);
  const router = useRouter();
  const [updatedInvoice, setUpdatedInvoice] = useState<SaleInvoiceSummary>();
  const [state, setState] = useState(initialState);
  const [operation, setOperation] = useState<"saving" | "sending" | "checking" | null>(null);
  const busy = useRef(false);
  const previous = payment.invoice;
  const invoice = previous && updatedInvoice && previous.sendAttempts > updatedInvoice.sendAttempts
    ? previous : updatedInvoice ?? previous;
  const pendingConfirmation = invoice?.emailStatus === "PENDING" && invoice.sendAttempts > 0;

  const lastAttempt = pendingConfirmation && !invoice.lastError ? invoice.lastAttemptAt : null;
  const [timedOut, setTimedOut] = useState<string | null>(null);
  const inProgress = Boolean(lastAttempt && lastAttempt !== timedOut);

  useEffect(() => {
    if (!lastAttempt) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const startedAt = Date.parse(lastAttempt);
    async function refresh() {
      if (cancelled) return;
      const result = await getSalePaymentInvoiceStatus(payment.id).catch(() => null);
      if (cancelled) return;
      if (result?.invoice && (result.invoice.emailStatus !== "PENDING" || result.invoice.lastError)) {
        setUpdatedInvoice(result.invoice);
        setState(result);
        router.refresh();
        return;
      }
      if (Date.now() - startedAt >= 30_000) {
        setTimedOut(lastAttempt);
        return;
      }
      timer = setTimeout(refresh, 3500);
    }
    timer = setTimeout(refresh, 1800);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [lastAttempt, payment.id, router]);

  async function checkStatus() {
    if (busy.current) return;
    busy.current = true;
    setOperation("checking");
    try {
      const result = await getSalePaymentInvoiceStatus(payment.id);
      if (result.invoice) {
        setUpdatedInvoice(result.invoice);
        router.refresh();
      }
      setState(result);
    } catch {
      setState({ ok: false, message: "No pudimos consultar el estado. Vuelve a consultar en unos segundos." });
    } finally {
      busy.current = false;
      setOperation(null);
    }
  }

  async function submitInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;

    const repeating = invoice?.emailStatus === "SENT" || pendingConfirmation;
    if (pendingConfirmation && invoice.lastAttemptAt &&
      Date.now() - Date.parse(invoice.lastAttemptAt) < SALE_INVOICE_ATTEMPT_WINDOW) {
      setState({ ok: false, message: "Ya se inició un envío. Consulta su estado antes de repetirlo." });
      return;
    }
    if (repeating && !window.confirm("Esta factura ya registra un envío o un intento. ¿Confirmas que quieres enviarla otra vez?")) return;

    const formData = new FormData(event.currentTarget);
    const recipient = String(formData.get("recipientEmail") ?? "").trim();
    const file = formData.get("invoiceFile");
    if (file instanceof File && file.size > MAX_INVOICE_BYTES) {
      setState({ ok: false, message: "La factura supera los 4 MB. Adjunta un PDF más liviano." });
      return;
    }
    busy.current = true;
    setState(initialState);
    setOperation(invoice ? "sending" : "saving");

    try {
      if (!invoice) {
        const saved = await saveSalePaymentInvoice(payment.id, formData);
        if (saved.invoice) setUpdatedInvoice(saved.invoice);
        setState(saved);
        if (!saved.ok || !saved.invoice || saved.invoice.sendAttempts > 0 || saved.invoice.emailStatus === "SENT") return;
        setOperation("sending");
      }

      const sent = await sendSalePaymentInvoice(payment.id, repeating === true, recipient, invoice?.sendAttempts ?? 0);
      if (sent.invoice) setUpdatedInvoice(sent.invoice);
      setState(sent);
      router.refresh();
    } catch {
      setState({ ok: false, message: "Se interrumpió la respuesta. Consulta el estado antes de volver a enviar." });
    } finally {
      busy.current = false;
      setOperation(null);
    }
  }

  const checkButton = (
    <button className={styles.secondaryButton} disabled={operation !== null} onClick={checkStatus} type="button">
      {operation === "checking" ? "Consultando…" : "Consultar estado"}
    </button>
  );

  if (invoice) {
    return (
      <form className={styles.documentForm} method="post" onSubmit={submitInvoice}>
        <div className={styles.documentTitle}>
          <div>
            <strong>Factura {invoice.invoiceNumber}</strong>
            <small>{invoice.fileName}</small>
          </div>
          <EmailStatusBadge
            status={invoice.emailStatus}
            pendingLabel={inProgress ? "Enviando…" : pendingConfirmation ? "Por confirmar" : "Por enviar"}
          />
        </div>

        <dl className={styles.documentSummary}>
          <div>
            <dt>{invoice.sendAttempts ? "Último destinatario" : "Destinatario"}</dt>
            <dd>{invoice.recipientEmail}</dd>
          </div>
          <div>
            <dt>Total</dt>
            <dd>
              {new Intl.NumberFormat("es-CL", {
                style: "currency",
                currency: "CLP",
                maximumFractionDigits: 0,
              }).format(invoice.totalAmount)}
            </dd>
          </div>
        </dl>

        {inProgress ? (
          <p className={styles.documentNote} role="status">El PDF está guardado. Puedes cerrar esta ventana mientras se confirma el envío.</p>
        ) : (
          <label className={styles.field}>
            <span>Correo de destino</span>
            <input
              key={invoice.recipientEmail}
              name="recipientEmail"
              type="email"
              required
              defaultValue={invoice.recipientEmail}
            />
          </label>
        )}
        <div role="status">
          {pendingConfirmation && !inProgress && !invoice.lastError && (
            <p className={styles.formError}>El servidor aún no confirma el envío. Consulta el estado antes de repetirlo.</p>
          )}
          <ActionMessage state={state} />
          {!state.message && invoice.lastError ? <p className={styles.formError}>{invoice.lastError}</p> : null}
        </div>

        <div className={styles.formActions}>
          {checkButton}
          {!inProgress && (
            <button className={styles.primaryButton} disabled={operation !== null} type="submit">
              {operation === "sending" ? "Preparando envío…" : invoice.sendAttempts > 0 ? "Reenviar factura" : "Enviar factura"}
            </button>
          )}
        </div>
      </form>
    );
  }

  return (
    <form
      className={styles.documentForm}
      encType="multipart/form-data"
      method="post"
      onSubmit={submitInvoice}
    >
      <div className={styles.documentTitle}>
        <div>
          <strong>Factura desde facturacion@vialoop.cl</strong>
          <small>Adjunta el PDF ya emitido</small>
        </div>
      </div>

      <div className={styles.formGrid}>
        <label className={styles.field}>
          <span>N.º de factura</span>
          <input name="invoiceNumber" maxLength={80} required />
        </label>

        <label className={styles.field}>
          <span>Fecha de emisión</span>
          <input defaultValue={today()} name="issueDate" required type="date" />
        </label>

        <label className={styles.field}>
          <span>Nombre del destinatario</span>
          <input
            defaultValue={sale.contactName || sale.clientName}
            name="recipientName"
            required
          />
        </label>

        <label className={styles.field}>
          <span>Correo</span>
          <input
            defaultValue={sale.clientEmail}
            name="recipientEmail"
            required
            type="email"
          />
        </label>

        <label className={`${styles.field} ${styles.fullWidth}`}>
          <span>Servicio facturado</span>
          <input
            defaultValue={sale.service}
            name="serviceDescription"
            required
          />
        </label>

        <label className={styles.field}>
          <span>Monto neto</span>
          <input
            defaultValue={defaults.net}
            min="0"
            name="netAmount"
            required
            type="number"
          />
        </label>

        <label className={styles.field}>
          <span>IVA 19%</span>
          <input
            defaultValue={defaults.tax}
            min="0"
            name="taxAmount"
            required
            type="number"
          />
        </label>

        <label className={styles.field}>
          <span>Total factura</span>
          <input
            defaultValue={payment.amount}
            min="1"
            name="totalAmount"
            required
            type="number"
          />
        </label>

        <label className={styles.field}>
          <span>Condición de pago</span>
          <input defaultValue="Contado" name="paymentCondition" />
        </label>

        <label className={`${styles.field} ${styles.fullWidth}`}>
          <span>Factura PDF, máximo 4 MB</span>
          <input
            accept="application/pdf,.pdf"
            name="invoiceFile"
            required
            type="file"
          />
        </label>
      </div>

      <div role="status"><ActionMessage state={state} /></div>

      <div className={styles.formActions}>
        {state.message && !state.ok ? checkButton : null}
        <button className={styles.primaryButton} disabled={operation !== null} type="submit">
          {operation === "saving" ? "Guardando PDF…" : "Guardar y enviar factura"}
        </button>
      </div>
    </form>
  );
}

function paymentPath(id: string) {
  return `/pagos?filtro=pagados&cobro=${id}#pago-${id}`;
}

export default function SalePaymentManager({
  sale,
  onClose,
}: {
  sale: SaleFinancialItem;
  onClose: () => void;
}) {
  const [initialCount] = useState(sale.payments.length);
  const newPayment = sale.payments.length > initialCount;

  return (
    <SalesDialog titleId="sale-payment-title" onClose={onClose}>
      <div className={`${styles.modal} ${styles.financeModal}`}>
        <div className={styles.modalHeader}>
          <div>
            <span className={styles.eyebrow}>
              Venta N.º {sale.number}
            </span>
            <h2 id="sale-payment-title">Pagos y documentos</h2>
            <p>
              {sale.clientName} · {sale.service}
            </p>
          </div>

          <button
            aria-label="Cerrar"
            className={styles.closeButton}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>

        <div className={styles.financeSummary}>
          <article>
            <span>Total con IVA</span>
            <strong>{sale.formattedGrossAmount}</strong>
          </article>
          <article>
            <span>Pagado</span>
            <strong>{sale.formattedPaidAmount}</strong>
          </article>
          <article>
            <span>Saldo pendiente</span>
            <strong>{sale.formattedBalanceAmount}</strong>
          </article>
        </div>

        {newPayment && sale.balanceAmount > 0 && (
          <div className={styles.paidNotice} role="status">
            Abono registrado. Quedan {sale.formattedBalanceAmount} por cobrar.
          </div>
        )}
        {sale.status === "CANCELLED" ? (
          <p className={styles.formError}>Venta anulada</p>
        ) : sale.financialStatus !== "PAID" && sale.flowPaymentId ? (
          <div className={styles.financeForm}>
            <p className={styles.documentNote}>Esta cotización ya tiene una orden Flow. Puedes consultar su estado o registrar una transferencia desde el mismo cobro.</p>
            <Link className={styles.textButton} href={`/pagos?cobro=${sale.flowPaymentId}#pago-${sale.flowPaymentId}`} prefetch={false}>
              Revisar cobro en Pagos y hosting
            </Link>
          </div>
        ) : sale.financialStatus !== "PAID" ? (
          <RegisterPaymentForm key={sale.available} sale={sale} />
        ) : sale.paidAmount > sale.grossAmount ? (
          <p role="alert" className={styles.formError}>
            Los abonos superan la venta en ${(sale.paidAmount - sale.grossAmount).toLocaleString("es-CL")}.
            El excedente se incluye en caja y el total de la venta se conserva.
          </p>
        ) : (
          <div className={styles.paidNotice} role="status">
            {newPayment ? "Pago registrado. La venta quedó pagada." : "Esta venta se encuentra pagada."}
          </div>
        )}

        <section className={styles.paymentHistory}>
          <div className={styles.financeSectionHeader}>
            <h3>Pagos registrados</h3>
          </div>

          {sale.payments.length === 0 ? (
            <div className={styles.emptyState}>
              <strong>Aún no hay pagos</strong>
              <p>Registra el primer abono cuando el dinero sea recibido.</p>
            </div>
          ) : (
            sale.payments.map((payment, index) => (
              <article className={styles.paymentCard} key={payment.id}>
                <header>
                  <div>
                    <strong>
                      Abono {sale.payments.length - index} ·{" "}
                      {payment.formattedAmount}
                    </strong>
                    <span>
                      {payment.displayDate} · {payment.methodLabel}
                      {payment.linkedPayment ? (
                        <Link
                          className={styles.textButton}
                          href={paymentPath(payment.linkedPayment.paymentId)}
                          prefetch={false}
                        >
                          {" · Ver pago vinculado"}
                        </Link>
                      ) : payment.reference && !payment.reference.startsWith("payment:") ? ` · Operación ${payment.reference}` : null}
                    </span>
                  </div>
                </header>

                <details className={styles.documentDisclosure}>
                  <summary>
                    Recibo de pago
                    {payment.receipt && <EmailStatusBadge status={payment.receipt.emailStatus} />}
                  </summary>
                  {!payment.receipt && payment.linkedPayment?.paymentReceipt != null ? (
                    <Link className={styles.textButton}
                      href={paymentPath(payment.linkedPayment.paymentId)}>
                      Ver comprobante N.º {payment.linkedPayment.paymentReceipt} en Pagos
                    </Link>
                  ) : <ReceiptForm payment={payment} sale={sale} />}
                </details>

                <details className={styles.documentDisclosure}>
                  <summary>
                    Factura electrónica
                    {payment.invoice && (
                      <EmailStatusBadge
                        status={payment.invoice.emailStatus}
                        pendingLabel={payment.invoice.sendAttempts ? "Por confirmar" : "Por enviar"}
                      />
                    )}
                  </summary>
                  {!payment.invoice && payment.linkedPayment?.paymentInvoice ? (
                    <Link className={styles.textButton}
                      href={paymentPath(payment.linkedPayment.paymentId)}>
                      Ver factura N.º {payment.linkedPayment.paymentInvoice} en Pagos
                    </Link>
                  ) : <InvoiceForm payment={payment} sale={sale} />}
                </details>
              </article>
            ))
          )}
        </section>
      </div>
    </SalesDialog>
  );
}
