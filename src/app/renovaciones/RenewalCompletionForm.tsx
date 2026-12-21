"use client";

import {
  useEffect,
  useState,
} from "react";
import { useFormStatus } from "react-dom";
import { confirmRenewalAsPaid, findRenewalSalePayments } from "./actions";
import styles from "./renovaciones.module.css";

type Props = {
  renewalId: string;
  clientName: string;
  contactName: string;
  recipient: string;
  description: string;
  domain: string;
  amount: string;
  amountCLP?: number;
  recordOnly?: boolean;
  returnTo?: string;
};

function chileToday() {
  return new Intl.DateTimeFormat(
    "en-CA",
    {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: "America/Santiago",
    },
  ).format(new Date());
}

function SubmitButton({
  canSubmit,
  sendConfirmation,
}: {
  canSubmit: boolean;
  sendConfirmation: boolean;
}) {
  const { pending } = useFormStatus();

  return (
    <button
      className={styles.confirmSentButton}
      disabled={pending || !canSubmit}
      type="submit"
    >
      {pending
        ? "Registrando pago…"
        : sendConfirmation
          ? "Registrar pago y enviar"
          : "Registrar pago"}
    </button>
  );
}

export default function RenewalCompletionForm({
  renewalId,
  clientName,
  contactName,
  recipient,
  description,
  domain,
  amount,
  amountCLP,
  recordOnly = false,
  returnTo = "",
}: Props) {
  const [open, setOpen] = useState(false);
  const [sendConfirmation, setSendConfirmation] = useState(
    !recordOnly && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient),
  );
  const [confirmationRecipient, setConfirmationRecipient] = useState(recipient);
  const [matches, setMatches] = useState<Awaited<ReturnType<typeof findRenewalSalePayments>>>([]);
  const [paymentChoice, setPaymentChoice] = useState("");
  const [loading, setLoading] = useState(false);
  const [failedLookup, setFailedLookup] = useState(false);
  const needsAmount = amountCLP == null ? !/[1-9]/.test(amount) : amountCLP <= 0;
  const linkedPayment = paymentChoice !== "" && paymentChoice !== "new";

  async function openPayment() {
    setPaymentChoice("");
    setMatches([]);
    setOpen(true);
    setFailedLookup(false);
    if (needsAmount) return;
    setLoading(true);
    try {
      setMatches(await findRenewalSalePayments(renewalId));
    } catch {
      setFailedLookup(true);
    } finally {
      setLoading(false);
    }
  }

  const action = confirmRenewalAsPaid.bind(
    null,
    renewalId,
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    function handleKeyDown(
      event: KeyboardEvent,
    ) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener(
      "keydown",
      handleKeyDown,
    );
    document.body.style.overflow =
      "hidden";

    return () => {
      document.removeEventListener(
        "keydown",
        handleKeyDown,
      );
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <>
      <button
        className={styles.completeAction}
        onClick={openPayment}
        type="button"
      >
        {recordOnly ? "Vincular pago" : "Registrar pago"}
      </button>

      {open ? (
        <div
          className={styles.modalBackdrop}
          onMouseDown={(event) => {
            if (
              event.target ===
              event.currentTarget
            ) {
              setOpen(false);
            }
          }}
          role="presentation"
        >
          <section
            aria-labelledby={`renewal-completion-${renewalId}`}
            aria-modal="true"
            className={`${styles.modal} ${styles.completionModal}`}
            role="dialog"
          >
            <header
              className={styles.modalHeader}
            >
              <div>
                <span
                  className={styles.modalEyebrow}
                >
                  Cierre de ciclo
                </span>
                <h2
                  id={`renewal-completion-${renewalId}`}
                >
                  {recordOnly ? "Pago de un ciclo cerrado" : "Confirmar renovación"}
                </h2>
              </div>

              <button
                aria-label="Cerrar"
                className={styles.modalClose}
                onClick={() => setOpen(false)}
                type="button"
              >
                ×
              </button>
            </header>

            <p className={styles.modalIntro}>
              {recordOnly
                ? "Selecciona el pago de Ventas o registra el que falta. El ciclo ya está cerrado y el cliente no recibirá otro correo."
                : "El pago aparecerá en Ventas y en la ficha del cliente."}
            </p>

            <div className={styles.emailSummary}>
              <div>
                <span>Cliente</span>
                <strong>{clientName}</strong>
              </div>
              <div>
                <span>Servicio</span>
                <strong>{description}</strong>
              </div>
              <div>
                <span>Monto registrado</span>
                <strong>{amount}</strong>
              </div>
            </div>

            <form
              action={action}
              className={styles.emailForm}
            >
              {returnTo ? (
                <input name="returnTo" type="hidden" value={returnTo} />
              ) : null}

              {needsAmount && (
                <label className={styles.field}>
                  <span>Total pagado con IVA (CLP)</span>
                  <input name="amount" type="number" min="1" max="9999999999" step="1" required />
                </label>
              )}
              {loading && <p role="status">Buscando pagos en Ventas…</p>}
              {failedLookup && (
                <p className={styles.noticeMessage}>
                  No pudimos comprobar los pagos anteriores.
                  <button type="button" className={styles.viewButton} onClick={openPayment}>Reintentar</button>
                </p>
              )}
              {matches.length > 0 && (
                <label className={styles.field}>
                  <span>Hay pagos de este cliente por el mismo monto</span>
                  <select
                    required
                    value={paymentChoice}
                    onChange={event => setPaymentChoice(event.target.value)}
                  >
                    <option value="">Selecciona un pago existente o registra uno nuevo</option>
                    <option value="new">Es un pago nuevo</option>
                    {matches.map(match => (
                      <option key={match.id} value={match.id}>{match.label}</option>
                    ))}
                  </select>
                  {linkedPayment && (
                    <small>Se usarán la fecha y el medio de pago de esa venta. El ingreso se contará una sola vez.</small>
                  )}
                </label>
              )}
              {linkedPayment ? (
                <>
                  <input name="salePaymentId" type="hidden" value={paymentChoice} />
                  <input name="paidAt" type="hidden" value={chileToday()} />
                </>
              ) : (
                <div className={styles.completionGrid}>
                  <label className={styles.field}>
                    <span>Fecha real del pago</span>
                    <input defaultValue={recordOnly ? "" : chileToday()} max={chileToday()} name="paidAt" required type="date" />
                  </label>
                  <label className={styles.field}>
                    <span>Medio de pago</span>
                    <select defaultValue="BANK_TRANSFER" name="paymentMethod">
                      <option value="BANK_TRANSFER">Transferencia bancaria</option>
                      <option value="FLOW">Flow</option>
                      <option value="DEBIT_CARD">Tarjeta de débito</option>
                      <option value="CREDIT_CARD">Tarjeta de crédito</option>
                      <option value="CASH">Efectivo</option>
                      <option value="OTHER">Otro</option>
                    </select>
                  </label>
                </div>
              )}

              {recordOnly ? (
                <input type="hidden" name="recordOnly" value="on" />
              ) : (
                <>
                  <label
                    className={styles.completionOption}
                  >
                    <input
                      defaultChecked
                      name="createNextRenewal"
                      type="checkbox"
                    />
                    <span>
                      <strong>
                        Crear el próximo vencimiento
                      </strong>
                      <small>
                        Mantiene el calendario futuro según
                        el ciclo mensual, semestral o anual
                        del servicio.
                      </small>
                    </span>
                  </label>

                  <section className={styles.confirmationPanel}>
                    <label className={styles.confirmationToggle}>
                      <input
                        checked={sendConfirmation}
                        name="sendConfirmation"
                        onChange={(event) => setSendConfirmation(event.target.checked)}
                        type="checkbox"
                      />
                      <span>
                        <strong>Enviar confirmación de pago</strong>
                        <small>
                          El correo usa el formato Vialoop e informa pago, servicio y
                          próximo vencimiento. Puedes editarlo antes de enviar.
                        </small>
                      </span>
                    </label>

                    {sendConfirmation ? (
                      <div className={styles.confirmationFields}>
                        <label className={styles.field}>
                          <span>Destinatario</span>
                          <input
                            name="confirmationRecipient"
                            onChange={(event) => setConfirmationRecipient(event.target.value)}
                            required
                            type="email"
                            value={confirmationRecipient}
                          />
                        </label>

                        <label className={styles.field}>
                          <span>Asunto</span>
                          <input
                            defaultValue={`Pago confirmado · ${domain}`}
                            maxLength={180}
                            name="confirmationSubject"
                            required
                          />
                        </label>

                        <label className={`${styles.field} ${styles.confirmationMessage}`}>
                          <span>Mensaje editable</span>
                          <textarea
                            defaultValue={
                              contactName
                                ? `Recibimos tu pago. Gracias, ${contactName}, por continuar confiando en Vialoop.`
                                : "Recibimos tu pago. Gracias por continuar confiando en Vialoop."
                            }
                            maxLength={3000}
                            name="confirmationMessage"
                            required
                            rows={4}
                          />
                        </label>
                      </div>
                    ) : null}
                  </section>

                  <div className={styles.manualNotice}>
                    <strong>Resultado del registro</strong>
                    <p>
                      El pago queda registrado aunque falle el envío de la confirmación.
                    </p>
                  </div>
                </>
              )}

              <footer className={styles.modalFooter}>
                <button
                  className={styles.cancelModalButton}
                  onClick={() => setOpen(false)}
                  type="button"
                >
                  Cancelar
                </button>
                <SubmitButton
                  canSubmit={
                    !loading && !failedLookup &&
                    (!sendConfirmation || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(confirmationRecipient.trim()))
                  }
                  sendConfirmation={sendConfirmation}
                />
              </footer>
            </form>
          </section>
        </div>
      ) : null}
    </>
  );
}
