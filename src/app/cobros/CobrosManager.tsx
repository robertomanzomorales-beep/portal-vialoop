"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import {
  cancelManualCharge,
  createAndSendManualCharge,
  markManualChargeAsPaid,
  verifyManualFlowPayment,
  resendManualCharge,
  type ChargeActionState,
} from "./actions";
import styles from "./cobros.module.css";

export type ChargeSaleOption = {
  id: string;
  number: number;
  clientName: string;
  contactName: string;
  email: string;
  service: string;
  balance: number;
  formattedBalance: string;
  remaining: string;
  reserved: string;
};

export type ChargeListItem = {
  id: string;
  number: number;
  saleNumber: number;
  clientId: string;
  saleId: string;
  period: string;
  version: string;
  open: boolean;
  canSend: boolean;
  canVerify: boolean;
  remaining: number;
  quotationPaymentId?: string;
  reviewFlow: boolean;
  received: number | null;
  paidAt: string;
  unconfirmed: boolean;
  clientName: string;
  concept: string;
  amount: number;
  recipientEmail: string;
  method: "FLOW" | "BANK_TRANSFER";
  status:
    | "PENDING"
    | "SENT"
    | "PAID"
    | "REJECTED"
    | "CANCELLED"
    | "ERROR";
  emailStatus: "PENDING" | "SENT" | "FAILED";
  dueDate: string;
  createdAt: string;
  paymentUrl: string;
  lastError: string;
};

const initialState: ChargeActionState = {
  ok: false,
  message: "",
};

const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

function saleUrl(charge: ChargeListItem) {
  return `/ventas?periodo=${charge.period}#venta-${charge.saleId}`;
}

function QuotationFlowLink({ paymentId }: { paymentId: string }) {
  return (
    <Link className={styles.textLink} prefetch={false} href={`/pagos?cobro=${paymentId}#pago-${paymentId}`}>
      Revisar Flow de la cotización
    </Link>
  );
}

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
}

function SubmitButton({
  idle,
  pending,
  className,
}: {
  idle: string;
  pending: string;
  className?: string;
}) {
  const status = useFormStatus();

  return (
    <button
      className={className || styles.primaryButton}
      disabled={status.pending}
      type="submit"
    >
      {status.pending ? pending : idle}
    </button>
  );
}

function ActionMessage({ state }: { state: ChargeActionState }) {
  if (!state.message) {
    return null;
  }

  return (
    <p role={state.ok ? "status" : "alert"} className={state.ok ? styles.successMessage : styles.errorMessage}>
      {state.message}
    </p>
  );
}

function NewChargeModal({
  sales, onClose, onLocate,
}: {
  sales: ChargeSaleOption[];
  onClose: () => void;
  onLocate: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState(createAndSendManualCharge, initialState);
  const [saleId, setSaleId] = useState(sales[0]?.id);
  const sale = sales.find((item) => item.id === saleId);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  return (
    <dialog
      className={styles.modal}
      ref={dialog}
      aria-labelledby="new-charge-title"
      onCancel={(event) => pending ? event.preventDefault() : onClose()}
    >
      <header className={styles.modalHeader}>
        <h2 id="new-charge-title">{state.chargeId ? "Detalle del envío" : "Crear y enviar cobro"}</h2>
        <button
          aria-label="Cerrar" className={styles.closeButton} disabled={pending}
          onClick={onClose} type="button"
        >×</button>
      </header>
      {state.chargeId || !sale ? (
        <div className={styles.form}>
          <ActionMessage state={state} />
          {!state.chargeId && <p>La venta ya no tiene saldo disponible para otro cobro.</p>}
          <div className={styles.formActions}>
            <button
              className={styles.primaryButton} type="button"
              onClick={() => state.chargeId ? onLocate(state.chargeId) : onClose()}
            >
              {state.chargeId ? "Ver cobro" : "Cerrar"}
            </button>
          </div>
        </div>
      ) : (
        <form action={formAction}>
          <fieldset className={styles.form} disabled={pending}>
            <input name="requestId" type="hidden" value={requestId} />
            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>Venta asociada</span>
              <select name="saleId" onChange={(event) => setSaleId(event.target.value)} value={sale.id}>
                {sales.map((item) => (
                  <option key={item.id} value={item.id}>
                    Venta #{item.number} · {item.clientName} · {item.service}
                  </option>
                ))}
              </select>
            </label>
            <div className={styles.saleSummary}>
              <span>
                Disponible para cobrar
                {sale.reserved && <small>Saldo {sale.remaining} · Ya solicitado {sale.reserved}</small>}
              </span>
              <strong>{sale.formattedBalance}</strong>
            </div>
            <ChargeFields key={sale.id} sale={sale} />
            <ActionMessage state={state} />
            <div className={styles.formActions}>
              <button className={styles.secondaryButton} onClick={onClose} type="button">Cancelar</button>
              <SubmitButton idle="Crear y enviar cobro" pending="Creando y enviando…" />
            </div>
          </fieldset>
        </form>
      )}
    </dialog>
  );
}

function ChargeFields({ sale }: { sale: ChargeSaleOption }) {
  const [draft, setDraft] = useState({
    concept: `Saldo pendiente ${sale.service}`, amount: String(sale.balance), method: "FLOW",
    recipientName: sale.contactName || sale.clientName, recipientEmail: sale.email, dueDate: "", message: "",
  });

  function field(name: keyof typeof draft) {
    return {
      name,
      value: draft[name],
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        setDraft({ ...draft, [name]: event.target.value });
      },
    };
  }

  return (
    <>
      <label className={`${styles.field} ${styles.fullWidth}`}>
        <span>Concepto del cobro</span>
        <input {...field("concept")} required />
      </label>
      <label className={styles.field}>
        <span>Monto a cobrar, IVA incluido</span>
        <input {...field("amount")} max={sale.balance} min="1" required step="1" type="number" />
      </label>
      <label className={styles.field}>
        <span>Método</span>
        <select {...field("method")}>
          <option value="FLOW">Flow + transferencia</option>
          <option value="BANK_TRANSFER">Solo transferencia</option>
        </select>
      </label>
      <label className={styles.field}>
        <span>Nombre del destinatario</span>
        <input {...field("recipientName")} required />
      </label>
      <label className={styles.field}>
        <span>Correo del destinatario</span>
        <input {...field("recipientEmail")} required type="email" />
      </label>
      <label className={styles.field}>
        <span>Fecha límite informativa</span>
        <input {...field("dueDate")} type="date" />
      </label>
      <label className={`${styles.field} ${styles.fullWidth}`}>
        <span>Mensaje adicional</span>
        <textarea {...field("message")} placeholder="Opcional" rows={3} />
      </label>
    </>
  );
}

const actionLabels = {
  resend: "Reenviar cobro",
  transfer: "Confirmar transferencia",
  verify: "Verificar pago en Flow",
  cancel: "Cancelar cobro",
};

type ChargeOperation = { charge: ChargeListItem; kind: keyof typeof actionLabels };

function ChargeDialog({
  operation: { charge, kind }, onClose,
}: {
  operation: ChargeOperation;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState(charge.recipientEmail);
  const [paidAt, setPaidAt] = useState(today);
  const [amount, setAmount] = useState(String(charge.amount));
  const received = Number(amount);
  const partial = received > 0 && received < charge.amount;
  const [reference, setReference] = useState("");
  const [state, action, pending] = useActionState(async (previous: ChargeActionState, data: FormData) => {
    switch (kind) {
      case "transfer": return markManualChargeAsPaid(charge.id, data);
      case "resend": return resendManualCharge(charge.id, previous, data);
      case "verify": return verifyManualFlowPayment(charge.id, previous);
      case "cancel": return cancelManualCharge(data);
    }
  }, initialState);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  const done = state.ok || Boolean(state.chargeId || (kind !== "transfer" && state.message));
  return (
    <dialog
      ref={dialog} className={`${styles.modal} ${styles.chargeDialog}`}
      aria-labelledby="charge-title"
      onCancel={(event) => pending ? event.preventDefault() : onClose()}
    >
      <header className={styles.modalHeader}>
        <div>
          <h2 id="charge-title">{actionLabels[kind]} · #{charge.number}</h2>
          <p>{charge.clientName} · Venta #{charge.saleNumber}</p>
        </div>
        <button aria-label="Cerrar" className={styles.closeButton} type="button" disabled={pending} onClick={onClose}>×</button>
      </header>
      <form action={action}>
        <fieldset className={styles.form} disabled={pending}>
          <input type="hidden" name="chargeId" value={charge.id} />
          <input type="hidden" name="version" value={charge.version} />
          <div className={styles.saleSummary}>
            <span>{charge.concept}<small>Monto solicitado</small></span><strong>{currency.format(charge.amount)}</strong>
          </div>
          {!done && kind === "resend" && (
            <>
              <label className={`${styles.field} ${styles.fullWidth}`}>
                <span>Destinatario de este cobro</span>
                <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} name="recipientEmail" required />
              </label>
              {charge.unconfirmed && (
                <label className={styles.fullWidth}>
                  <input type="checkbox" value="yes" name="confirmRepeat" required />
                  {" "}El último envío quedó sin confirmar. Quiero repetirlo.
                </label>
              )}
            </>
          )}
          {!done && kind === "transfer" && (
            <>
              <input type="hidden" name="expectedBalance" value={charge.remaining} />
              <label className={styles.field}>
                <span>Monto recibido, IVA incluido</span>
                <input name="amount" min="1" max={charge.amount} step="1" type="number" required
                  value={amount} onChange={(event) => setAmount(event.target.value)} />
              </label>
              <label className={styles.field}>
                <span>Fecha del pago</span>
                <input type="date" name="paidAt" max={today()} value={paidAt} onChange={(event) => setPaidAt(event.target.value)} required />
              </label>
              <label className={`${styles.field} ${styles.fullWidth}`}>
                <span>N.º de operación</span>
                <input name="reference" value={reference} onChange={(event) => setReference(event.target.value)} placeholder="Opcional" />
              </label>
              {Number.isSafeInteger(received) && received > 0 && received <= charge.amount && (
                <div className={styles.balancePreview} aria-live="polite">
                  <span>Saldo de la venta tras el abono</span>
                  <strong>{currency.format(charge.remaining - received)}</strong>
                  {partial && <small>Esta solicitud se cerrará por el monto recibido. Puedes cobrar la diferencia desde la venta.</small>}
                </div>
              )}
              {charge.canVerify && (
                <label className={styles.checkTransfer}>
                  <input type="checkbox" name="confirmTransfer" value="yes" required />
                  <span>Confirmo que recibí la transferencia y que el cliente dejará de usar el enlace de Flow.
                    Se verificará la orden antes de acreditar el abono.</span>
                </label>
              )}
            </>
          )}
          {!done && kind === "cancel" && (
            <p className={styles.fullWidth}>{charge.open
              ? "El monto volverá a estar disponible para cobrar en la venta."
              : "Se cerrará la solicitud de cobro sin registrar un pago."}</p>
          )}
          {!done && kind === "verify" && (
            <p className={styles.fullWidth}>Se consultará el estado del pago sin enviar otro correo.</p>
          )}
          <ActionMessage state={state} />
          <div className={styles.formActions}>
            {done && kind === "transfer" && (
              <Link href={saleUrl(charge)} className={styles.textLink} prefetch={false}>Ver pagos y documentos</Link>
            )}
            <button className={styles.secondaryButton} type="button" onClick={onClose}>
              {done ? "Cerrar" : "Volver"}
            </button>
            {!done && (
              <SubmitButton
                className={kind === "cancel" ? styles.cancelCharge : styles.primaryButton}
                idle={kind === "transfer" ? partial ? "Registrar abono" : "Registrar como pagado" : actionLabels[kind]}
                pending={kind === "resend" ? "Enviando…" : "Procesando…"}
              />
            )}
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}

function statusText(charge: ChargeListItem) {
  if (charge.received !== null && charge.received < charge.amount) return "Abono registrado";
  if (charge.status === "PAID") return "Pagado";
  if (charge.status === "CANCELLED") return "Cancelado";
  if (charge.status === "REJECTED") return "Rechazado";
  if (!charge.open) return "Revisar saldo";
  return "Por cobrar";
}

function emailText(charge: ChargeListItem) {
  if (charge.emailStatus === "SENT") return "Correo enviado";
  if (charge.emailStatus === "FAILED") return "Correo no enviado";
  return charge.unconfirmed ? "Correo por verificar" : "Correo pendiente";
}

function normalize(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export default function CobrosManager({
  sales, charges, saleId, saleNumber, saleLink, quotationPaymentId,
}: {
  sales: ChargeSaleOption[];
  charges: ChargeListItem[];
  saleId?: string;
  saleNumber?: number;
  saleLink: string;
  quotationPaymentId?: string;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [operation, setOperation] = useState<ChargeOperation | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const search = normalize(query.trim());
  const filtered = charges.filter((charge) => {
    if (filter === "open" && !charge.open) return false;
    if (filter === "paid" && charge.status !== "PAID") return false;
    if (filter === "cancelled" && charge.status !== "CANCELLED") return false;
    if (filter === "review" && !charge.reviewFlow && (["PAID", "CANCELLED"].includes(charge.status) ||
       (charge.open && charge.emailStatus === "SENT"))) return false;
    return !search || normalize([
      charge.clientName, charge.concept, charge.recipientEmail, "#" + charge.number,
      "#" + String(charge.number).padStart(4, "0"), "Venta #" + charge.saleNumber,
    ].join(" ")).includes(search);
  });

  function clearFilters() {
    setQuery("");
    setFilter("all");
  }

  function locateCharge(id: string) {
    setModalOpen(false);
    clearFilters();
    requestAnimationFrame(() => {
      window.location.hash = "cobro-" + id;
      document.getElementById("cobro-" + id)?.scrollIntoView({ block: "center" });
    });
  }

  useEffect(() => {
    function revealTarget() {
      if (window.location.hash.startsWith("#cobro-")) {
        clearFilters();
        requestAnimationFrame(() => document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "center" }));
      }
    }
    window.addEventListener("hashchange", revealTarget);
    return () => window.removeEventListener("hashchange", revealTarget);
  }, []);

  return (
    <>
      <div className={styles.listHeader}>
        <div>
          <h2>{saleId ? `Cobros de la venta #${saleNumber}` : "Historial de cobros"}</h2>
          {saleId && <Link className={styles.textLink} href="/cobros">Ver todos los cobros</Link>}
        </div>
        <button className={styles.primaryButton} disabled={!sales.length} onClick={() => setModalOpen(true)} type="button">
          Nuevo cobro
        </button>
      </div>

      {quotationPaymentId ? (
        <div className={styles.infoBanner}>
          Esta venta ya tiene una orden de pago en Flow. <QuotationFlowLink paymentId={quotationPaymentId} />
        </div>
      ) : !sales.length && (
        <div className={styles.infoBanner}>
          {saleId ? "Esta venta no tiene saldo disponible para otro cobro." : "No hay ventas con saldo disponible para cobrar."}{" "}
          <Link className={styles.textLink} href={saleLink}>{saleId ? "Ver venta" : "Ver ventas"}</Link>
        </div>
      )}
      {charges.length > 0 && (
        <div className={styles.filters}>
          <input type="search" aria-label="Buscar cobros" placeholder="Cliente, correo, concepto o número"
            onChange={(event) => setQuery(event.target.value)} value={query} />
          <select aria-label="Filtrar cobros" value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">Todos los cobros</option>
            <option value="open">Por cobrar</option>
            <option value="paid">Pagados</option>
            <option value="review">Requieren revisión</option>
            <option value="cancelled">Cancelados</option>
          </select>
          {(query || filter !== "all") && <button type="button" className={styles.textButton} onClick={clearFilters}>Limpiar filtros</button>}
          <span aria-live="polite">{filtered.length} {filtered.length === 1 ? "resultado" : "resultados"}</span>
        </div>
      )}
      {!filtered.length ? (
        <div className={styles.emptyState}>
          <strong>{query || filter !== "all" ? "Sin coincidencias" : "Sin cobros registrados"}</strong>
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table} aria-label="Historial de cobros">
            <thead>
              <tr>
                <th>N.º</th>
                <th>Cliente y venta</th>
                <th>Concepto</th>
                <th>Monto</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((charge) => (
                <tr key={charge.id} id={`cobro-${charge.id}`}>
                  <td>
                    #{String(charge.number).padStart(4, "0")}
                    <small>{charge.createdAt}</small>
                  </td>
                  <td>
                    <Link href={`/clientes/${charge.clientId}`} prefetch={false}><strong>{charge.clientName}</strong></Link>
                    <small>
                      <Link className={styles.textLink} prefetch={false} href={saleUrl(charge)}>Venta #{charge.saleNumber}</Link>
                    </small>
                    <small>{charge.recipientEmail}</small>
                  </td>
                  <td>
                    <strong>{charge.concept}</strong>
                    {charge.dueDate && <small>Fecha límite · {charge.dueDate}</small>}
                  </td>
                  <td>
                    <strong>{currency.format(charge.received ?? charge.amount)}</strong>
                    {charge.received !== null && charge.received !== charge.amount && (
                      <small>Solicitado {currency.format(charge.amount)}</small>
                    )}
                    <small>{charge.method === "FLOW" ? charge.paidAt ? "Flow" : "Flow o transferencia" : "Transferencia"}</small>
                  </td>
                  <td>
                    <span className={`${styles.statusBadge} ${charge.status === "PAID"
                      ? styles.statusPaid : charge.status === "CANCELLED"
                      ? styles.statusClosed : charge.open ? styles.statusOpen : styles.statusError}`}>
                      {statusText(charge)}
                    </span>
                    {charge.paidAt && <small>{charge.paidAt}</small>}
                    {charge.reviewFlow && (
                      <small className={styles.errorText}>Revisar conciliación con Flow</small>
                    )}
                    <small>{emailText(charge)}</small>
                    {charge.lastError && !["PAID", "CANCELLED"].includes(charge.status) && (
                      <small className={styles.errorText}>{charge.lastError}</small>
                    )}
                    {!charge.canSend && !["PAID", "CANCELLED"].includes(charge.status) && (
                      <small>Saldo actual de la venta · {currency.format(charge.remaining)}</small>
                    )}
                  </td>
                  <td>
                    <div className={styles.rowActions}>
                      {charge.status === "PAID" && (
                        <Link href={saleUrl(charge)} className={styles.textLink} prefetch={false}>Ver pagos y documentos</Link>
                      )}
                      {charge.open && charge.quotationPaymentId && <QuotationFlowLink paymentId={charge.quotationPaymentId} />}
                      {charge.canVerify && (
                        <button className={styles.textButton} type="button" onClick={() => setOperation({ charge, kind: "verify" })}>
                          Verificar pago en Flow
                        </button>
                      )}
                      {charge.paymentUrl && (
                        <a className={styles.textLink} href={charge.paymentUrl} rel="noreferrer" target="_blank">Abrir enlace de pago</a>
                      )}
                      {charge.open && charge.canSend && (
                        <button className={styles.textButton} type="button" onClick={() => setOperation({ charge, kind: "transfer" })}>
                          Confirmar transferencia
                        </button>
                      )}
                      {charge.canSend && (
                        <button className={styles.textButton} type="button" onClick={() => setOperation({ charge, kind: "resend" })}>
                          {charge.method === "FLOW" ? "Verificar y reenviar" : "Reenviar cobro"}
                        </button>
                      )}
                      {!charge.canVerify && !charge.reviewFlow && !["PAID", "CANCELLED"].includes(charge.status) && (
                        <button className={styles.dangerButton} type="button" onClick={() => setOperation({ charge, kind: "cancel" })}>
                          Cancelar cobro
                        </button>
                      )}
                      {charge.status === "PAID" && (
                        <Link className={styles.textLink} href={`/ventas?periodo=${charge.period}#venta-${charge.saleId}`} prefetch={false}>
                          Ver pago
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {modalOpen && <NewChargeModal onClose={() => setModalOpen(false)} onLocate={locateCharge} sales={sales} />}
      {operation && <ChargeDialog operation={operation} onClose={() => setOperation(null)} />}
    </>
  );
}
