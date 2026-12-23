"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { recipientAddress } from "@/lib/recipient-address";
import { confirmRenewalAsPaid } from "./actions";
import { useSaleMatch } from "./useSaleMatch";
import styles from "./renovaciones.module.css";

type Props = {
  renewalId: string;
  renewalVersion: string;
  clientName: string;
  contactName: string;
  recipient: string;
  description: string;
  domain: string;
  amount: string;
  amountCLP: number;
  recordOnly?: boolean;
  returnTo?: string;
};

const chileDate = new Intl.DateTimeFormat("en-CA", {
  year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Santiago",
});

export default function RenewalCompletionForm({
  renewalId, renewalVersion, clientName, contactName, recipient,
  description, domain, amount, amountCLP, recordOnly = false, returnTo = "",
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [pending, startTransition] = useTransition();
  const [openedVersion, setOpenedVersion] = useState<string | null>(null);
  const [error, setError] = useState<Awaited<ReturnType<typeof confirmRenewalAsPaid>> | null>(null);
  const [sendConfirmation, setSendConfirmation] = useState(
    !recordOnly && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientAddress(recipient)),
  );
  const [confirmationRecipient, setConfirmationRecipient] = useState(recipientAddress(recipient));
  const [confirmationSubject, setConfirmationSubject] = useState(`Pago confirmado · ${domain}`.slice(0, 180));
  const [message, setMessage] = useState(
    contactName
      ? `Recibimos tu pago. Gracias, ${contactName}, por continuar confiando en Vialoop.`
      : "Recibimos tu pago. Gracias por continuar confiando en Vialoop.",
  );
  const [enteredAmount, setEnteredAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState<string>();
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [scheduleNext, setScheduleNext] = useState(true);
  const needsAmount = !amountCLP || amountCLP <= 0;
  const match = useSaleMatch({
    renewalId,
    renewalVersion: openedVersion ?? renewalVersion,
    amount: needsAmount ? Number(enteredAmount) : amountCLP,
    enabled: openedVersion !== null,
  });

  function openPayment() {
    match.reset();
    setError(null);
    setOpenedVersion(renewalVersion);
    setPaymentDate(previous => previous ?? (recordOnly ? "" : chileDate.format(new Date())));
    dialog.current?.showModal();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || pending || match.blocked || !match.cycle) return;
    const data = new FormData(event.currentTarget);
    submitting.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await confirmRenewalAsPaid(renewalId, data);
        if (result.reviewSale) match.reset();
        setError(result);
      } catch (error) {
        unstable_rethrow(error);
        setError({ error: "Se interrumpió la conexión. Comprueba el pago en la ficha antes de repetirlo." });
      } finally {
        submitting.current = false;
      }
    });
  }

  const submitLabel = match.linked ? "Vincular pago" : "Registrar pago";
  const nextDueDate = match.cycle?.nextDueDate;
  const titleId = `renewal-completion-${renewalId}`;
  return (
    <>
      <button className={styles.completeAction} onClick={openPayment} type="button">
        {recordOnly ? "Vincular pago" : "Registrar pago"}
      </button>
      <dialog
        aria-labelledby={titleId}
        className={styles.completionModal}
        ref={dialog}
        onCancel={event => { if (pending || submitting.current) event.preventDefault(); }}
        onClose={() => setOpenedVersion(null)}
      >
        {openedVersion && (
          <form onSubmit={submit} aria-busy={pending}>
            <header className={styles.modalHeader}>
              <h2 id={titleId}>{recordOnly ? "Pago de un ciclo cerrado" : "Confirmar renovación"}</h2>
              <button className={styles.modalClose} aria-label="Cerrar" type="button"
                disabled={pending} onClick={() => dialog.current?.close()}>×</button>
            </header>

            <fieldset className={styles.completionBody} disabled={pending} onChange={() => setError(null)}>
              <input name="renewalVersion" type="hidden" value={openedVersion} />
              {returnTo && <input name="returnTo" type="hidden" value={returnTo} />}
              <div className={styles.completionSummary}>
                <div>
                  <strong>{clientName}</strong>
                  <span>{description}</span>
                  {match.cycle && <span>Vencimiento del ciclo · {match.cycle.dueDate}</span>}
                </div>
                {!needsAmount && (
                  <div>
                    <span>Total con IVA</span>
                    <strong>{amount}</strong>
                    <input name="amount" type="hidden" value={amountCLP} />
                  </div>
                )}
              </div>
              {recordOnly && (
                <p className={styles.paymentHint}>
                  Solo se asociará el pago a este ciclo. Se mantendrán las fechas y se omitirá el correo.
                </p>
              )}
              {needsAmount && (
                <label className={styles.field}>
                  <span>Total pagado con IVA (CLP)</span>
                  <input name="amount" type="number" min="1" max="9999999999" step="1" required
                    value={enteredAmount} onChange={event => {
                      match.reset();
                      setEnteredAmount(event.target.value);
                    }} />
                </label>
              )}
              {match.control}
              {!match.linked && (
                <div className={styles.completionGrid}>
                  <label className={styles.field}>
                    <span>Fecha real del pago</span>
                    <input value={paymentDate} max={chileDate.format(new Date())} name="paidAt"
                      required type="date" onChange={event => setPaymentDate(event.target.value)} />
                  </label>
                  <label className={styles.field}>
                    <span>Medio de pago</span>
                    <select value={method} name="paymentMethod" onChange={event => setMethod(event.target.value)}>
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
              {recordOnly ? <input type="hidden" name="recordOnly" value="on" /> : (
                <div className={styles.completionOptions}>
                  {nextDueDate && (
                    <label className={styles.completionOption}>
                      <input checked={scheduleNext} name="createNextRenewal" type="checkbox"
                        onChange={event => setScheduleNext(event.target.checked)} />
                      <span>
                        <strong>Programar el próximo vencimiento</strong>
                        <small>{scheduleNext
                          ? `El servicio se renovará hasta el ${nextDueDate}.`
                          : "Se cerrará este ciclo sin programar otro vencimiento."}</small>
                      </span>
                    </label>
                  )}
                  {match.cycle && !nextDueDate && (
                    <p className={styles.paymentHint}>El servicio termina en este ciclo. Solo se registrará el pago.</p>
                  )}

                  <label className={styles.completionOption}>
                    <input checked={sendConfirmation} name="sendConfirmation" type="checkbox"
                      onChange={event => setSendConfirmation(event.target.checked)} />
                    <span>
                      <strong>Enviar confirmación de pago</strong>
                      <small>{sendConfirmation
                        ? "El pago se guarda antes de enviar el correo desde Hosting Vialoop."
                        : "El pago se registrará sin enviar correo al cliente."}</small>
                    </span>
                  </label>
                  {sendConfirmation && (
                    <div className={styles.confirmationFields}>
                      <label className={styles.field}>
                        <span>Destinatario</span>
                        <input type="email" name="confirmationRecipient" required maxLength={254}
                          autoComplete="off" value={confirmationRecipient}
                          onChange={event => setConfirmationRecipient(recipientAddress(event.target.value))} />
                      </label>
                      <label className={styles.field}>
                        <span>Asunto</span>
                        <input maxLength={180} name="confirmationSubject" required
                          value={confirmationSubject} onChange={event => setConfirmationSubject(event.target.value)} />
                      </label>
                      <label className={`${styles.field} ${styles.confirmationMessage}`}>
                        <span>Mensaje</span>
                        <textarea name="confirmationMessage" required rows={3} maxLength={3000}
                          value={message} onChange={event => setMessage(event.target.value)} />
                        <small className={styles.paymentHint}>
                          El correo incluye el servicio, el monto y la fecha de pago{nextDueDate && scheduleNext
                            ? `, con próximo vencimiento el ${nextDueDate}.` : "."}
                        </small>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </fieldset>
            <footer className={styles.completionFooter}>
              {error && (
                <p role="alert">
                  {error.error}{" "}
                  {error.paymentHref && (
                    <a className={styles.textLink} href={error.paymentHref} target="_blank" rel="noopener noreferrer">Ver cobro en Pagos</a>
                  )}
                </p>
              )}
              <button className={styles.cancelModalButton} type="button" disabled={pending}
                onClick={() => dialog.current?.close()}>Volver</button>
              <button className={styles.confirmSentButton} type="submit"
                disabled={pending || match.blocked || !match.cycle}>
                {pending ? "Registrando pago…" : sendConfirmation ? `${submitLabel} y enviar` : submitLabel}
              </button>
            </footer>
          </form>
        )}
      </dialog>
    </>
  );
}
