"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { recipientAddress } from "@/lib/recipient-address";
import { useFormStatus } from "react-dom";
import { cancelPayment, markPaymentAsPaid, verifyPaymentFlow } from "./actions";
import { useSaleMatch } from "@/app/renovaciones/useSaleMatch";
import styles from "./pagos.module.css";

type Props = {
  paymentId: string;
  version: string;
  clientName: string;
  description: string;
  amount: number;
  renewal: boolean;
  recipient: string | null;
  allowsPartial: boolean;
  matchService: boolean;
  pendingFlow: boolean;
};

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
}

const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

function VerifyFlowButton() {
  const { pending } = useFormStatus();
  return (
    <button className={styles.viewButton} type="submit" disabled={pending}>
      {pending ? "Consultando…" : "Verificar en Flow"}
    </button>
  );
}

export function VerifyFlowForm({ paymentId, version }: Pick<Props, "paymentId" | "version">) {
  return (
    <form action={verifyPaymentFlow.bind(null, paymentId, version)}>
      <VerifyFlowButton />
    </form>
  );
}

function CancelButton() {
  const { pending } = useFormStatus();
  return (
    <button className={styles.dangerAction} type="submit" disabled={pending}>
      {pending ? "Cancelando…" : "Cancelar cobro"}
    </button>
  );
}

export function CancelPaymentForm({
  paymentId, version, clientName, amount, pendingFlow,
}: Pick<Props, "paymentId" | "version" | "clientName" | "amount" | "pendingFlow">) {
  const question = `¿Cancelar el cobro de ${currency.format(amount)} a ${clientName}?`;
  const warning = pendingFlow ? "\nComprueba antes la orden pendiente en Flow. Cancelar aquí solo modifica el registro del portal." : "";
  return (
    <form
      action={cancelPayment.bind(null, paymentId, version)}
      onSubmit={event => { if (!window.confirm(question + warning)) event.preventDefault(); }}
    >
      <CancelButton />
    </form>
  );
}

export default function PaymentForm({
  paymentId, version, clientName, description, amount, renewal, recipient, allowsPartial, matchService, pendingFlow,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [simulation, setSimulation] = useState(false);
  const [send, setSend] = useState(Boolean(recipient));
  const [address, setAddress] = useState(recipient ?? "");
  const [received, setReceived] = useState(amount);
  const [saving, startSaving] = useTransition();
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [scheduleNext, setScheduleNext] = useState(true);
  const match = useSaleMatch({
    paymentId, amount: received,
    enabled: open && !simulation && (renewal || matchService) && !allowsPartial,
  });
  const partial = allowsPartial && received > 0 && received < amount;
  const submitLabel = simulation ? "Simular pago" : match.linked ? "Vincular pago" : partial ? "Confirmar abono" : "Confirmar pago";
  const savingLabel = pendingFlow && !simulation ? "Verificando pago…" : "Registrando…";

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || saving || match.blocked) return;
    const data = new FormData(event.currentTarget);
    submitting.current = true;
    setError("");
    startSaving(async () => {
      let interrupted = false;
      try {
        await markPaymentAsPaid(paymentId, data);
      } catch (error) {
        unstable_rethrow(error);
        interrupted = true;
        setError("Se interrumpió la conexión. Comprueba el estado del cobro antes de repetir el registro.");
      } finally {
        submitting.current = false;
        if (!interrupted) dialog.current?.close();
      }
    });
  }

  return (
    <>
      <button className={styles.primaryAction} type="button" onClick={() => {
        match.reset();
        setSimulation(false);
        setReceived(amount);
        setSend(Boolean(recipient));
        setError("");
        setScheduleNext(true);
        setAddress(recipientAddress(recipient ?? ""));
        setOpen(true);
        dialog.current?.showModal();
      }}>
        {pendingFlow ? "Registrar transferencia" : "Registrar pago"}
      </button>
      <dialog
        ref={dialog}
        aria-label="Confirmar pago"
        className={styles.modal}
        onCancel={event => { if (saving) event.preventDefault(); }}
        onClose={() => setOpen(false)}
      >
        {open && <>
          <header className={styles.modalHeader}>
            <h2>{simulation ? "Simular pago" : partial ? "Registrar abono" : "Confirmar pago"}</h2>
            <button type="button" aria-label="Cerrar" disabled={saving} className={styles.modalClose} onClick={() => dialog.current?.close()}>×</button>
          </header>
          <div className={styles.paymentSummary}>
            <div>
              <strong>{clientName}</strong>
              <span>{description}</span>
              {match.cycle && <span>Vencimiento del ciclo · {match.cycle.dueDate}</span>}
            </div>
            <div><span>Por cobrar</span><strong>{currency.format(amount)}</strong></div>
          </div>
          <form onSubmit={register} aria-busy={saving} className={styles.paymentForm}>
            <input type="hidden" name="expectedBalance" value={amount} />
            <input type="hidden" name="expectedVersion" value={version} />
            {pendingFlow && !simulation && (
              <label className={styles.checkboxField}>
                <input name="confirmTransfer" type="checkbox" value="yes" required />
                <span>
                  <strong>Recibí la transferencia y el cliente dejará de usar el enlace.</strong>
                  <small>Consultaremos Flow antes de registrar el abono. Si ya está pagado, se aplicará solo el pago de Flow.</small>
                </span>
              </label>
            )}
            {match.control}
            {renewal && !simulation && !match.blocked && !match.cycle && (
              <div className={styles.noticeMessage} role="alert">
                El vencimiento del cobro y el del plan difieren. Revisa el período en la ficha del cliente.
              </div>
            )}
            {match.linked ? (
              <input type="hidden" name="paidAmount" value={received} />
            ) : (
              <div className={styles.formGrid}>
                <label className={styles.field}>
                  <span>Fecha real del pago</span>
                  <input defaultValue={today()} max={today()} name="paidAt" required type="date" />
                </label>
                <label className={styles.field}>
                  <span>Medio de pago</span>
                  <select key={String(simulation)} defaultValue="BANK_TRANSFER" name="paymentMethod">
                    <option value="BANK_TRANSFER">Transferencia bancaria</option>
                    {(!pendingFlow || simulation) && <>
                      <option value="FLOW">Flow</option>
                      <option value="DEBIT_CARD">Tarjeta de débito</option>
                      <option value="CREDIT_CARD">Tarjeta de crédito</option>
                      <option value="CASH">Efectivo</option>
                      <option value="OTHER">Otro</option>
                    </>}
                  </select>
                </label>
                <label className={styles.field}>
                  <span>Monto recibido</span>
                  <input
                    key={String(simulation)}
                    defaultValue={amount}
                    min={allowsPartial || simulation ? 1 : amount}
                    max={simulation || amount <= 0 ? undefined : amount}
                    readOnly={!allowsPartial && !simulation && amount > 0}
                    name="paidAmount"
                    required
                    step="1"
                    type="number"
                    onChange={event => {
                      match.reset();
                      setReceived(event.target.valueAsNumber);
                    }}
                  />
                  {partial && !simulation && <small>Quedarán {currency.format(amount - received)} por cobrar.</small>}
                </label>
                <label className={styles.field}>
                  <span>Número de operación</span>
                  <input name="paymentReference" type="text" />
                </label>
                <label className={`${styles.field} ${styles.fullWidth}`}>
                  <span>Observaciones</span>
                  <textarea name="paymentNotes" rows={2} />
                </label>
              </div>
            )}
            <div className={styles.paymentOptions}>
              {renewal && !simulation && <>
                {match.cycle?.nextDueDate ? (
                  <label className={styles.checkboxField}>
                    <input name="createNextRenewal" type="checkbox" checked={scheduleNext}
                      onChange={event => setScheduleNext(event.target.checked)} />
                    <span>
                      <strong>Programar el próximo vencimiento</strong>
                      <small>{scheduleNext ? `El servicio se renovará hasta el ${match.cycle.nextDueDate}.`
                        : "Se cerrará este ciclo sin programar otro vencimiento."}</small>
                    </span>
                  </label>
                ) : match.cycle && <small>Último ciclo del servicio. Se registrará solo el pago.</small>}
                <label className={styles.checkboxField}>
                  <input checked={send} onChange={event => setSend(event.target.checked)} name="sendConfirmation" type="checkbox" />
                  <span>
                    <strong>Enviar confirmación de pago</strong>
                    <small>{address || "Indica un destinatario para esta confirmación."}</small>
                  </span>
                </label>
                <details className={styles.confirmation} hidden={!send} open={!recipient && send}>
                  <summary>Editar correo de confirmación</summary>
                  <fieldset disabled={!send || saving}>
                    <label className={styles.field}>
                      <span>Destinatario</span>
                      <input type="email" required maxLength={254} name="confirmationRecipient"
                        value={address} onChange={event => setAddress(recipientAddress(event.target.value))} />
                    </label>
                    <label className={styles.field}>
                      <span>Asunto</span>
                      <input name="confirmationSubject" required maxLength={180} pattern=".*\S.*"
                        defaultValue={`Pago confirmado · ${description}`.replace(/[\r\n]+/g, " ").slice(0, 180)} />
                    </label>
                    <label className={styles.field}>
                      <span>Mensaje</span>
                      <textarea rows={3} required name="confirmationMessage" maxLength={3000}
                        onChange={event => event.target.setCustomValidity(event.target.value.trim() ? "" : "Escribe un mensaje.")}
                        defaultValue="Recibimos tu pago. Gracias por confiar en Vialoop." />
                    </label>
                    <small>El portal agrega el saludo, el detalle del pago y el próximo vencimiento cuando corresponda.</small>
                  </fieldset>
                </details>
              </>}
              <label className={`${styles.checkboxField} ${styles.testOption}`}>
                <input name="isTest" type="checkbox" checked={simulation} onChange={event => {
                  match.reset();
                  setSimulation(event.target.checked);
                  setReceived(amount);
                }} />
                <span>
                  <strong>Registro de prueba</strong>
                  <small>El cobro real seguirá pendiente. La simulación omite la renovación y los correos.</small>
                </span>
              </label>
            </div>
            {error && <div role="alert" className={styles.noticeMessage}>{error}</div>}
            <footer className={styles.modalFooter}>
              <button type="button" className={styles.cancelModalButton} disabled={saving} onClick={() => dialog.current?.close()}>Volver</button>
              <button type="submit" className={styles.submitButton} disabled={saving || match.blocked || (renewal && !simulation && !match.cycle)}>
                {saving ? savingLabel : renewal && send && !simulation ? `${submitLabel} y enviar` : submitLabel}
              </button>
            </footer>
          </form>
        </>}
      </dialog>
    </>
  );
}
