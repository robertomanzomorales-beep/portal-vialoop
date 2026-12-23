"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { supportReplyContent, type SupportEnvelope } from "@/lib/support-reply";
import { getStatusLabel } from "./request-view";
import { recipientAddress } from "@/lib/recipient-address";
import { unstable_rethrow, useRouter } from "next/navigation";
import { checkSupportReply, recoverSupportReply, sendSupportReply, type SupportReplyState } from "./actions";
import styles from "./solicitudes.module.css";

const subscribe = () => () => {};

type SupportReplyFormProps = {
  requestId: string;
  version: string;
  failedId?: string;
  initialAttemptId: string;
  envelope: SupportEnvelope;
  lastSender?: string;
  initialStatus: string;
};

export default function SupportReplyForm({
  requestId,
  version,
  failedId,
  initialAttemptId,
  envelope,
  lastSender,
  initialStatus,
}: SupportReplyFormProps) {
  const router = useRouter();
  // Esperar a React evita que la hidratación revierta un destinatario editado al abrir la ficha.
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const preview = useRef<HTMLDialogElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const restored = useRef(false);
  const [mail, setMail] = useState<ReturnType<typeof supportReplyContent> | null>(null);
  const [recipient, setRecipient] = useState(envelope.email);
  const [edited, setEdited] = useState(false);
  const [selectedStatus, selectStatus] = useState({ version, value: initialStatus });
  const requestStatus = selectedStatus.version === version ? selectedStatus.value : initialStatus;
  function setRequestStatus(value: string) {
    selectStatus({ version, value });
  }
  const [draft, setDraft] = useState("");
  const [reply, formAction, pending] = useActionState(
    async (previous: SupportReplyState, formData: FormData): Promise<SupportReplyState> => {
      if (previous.status === "sent" && formData.get("attemptId") !== previous.attemptId) return previous;
      setEdited(false);
      if (formData.get("recover")) {
        if (!failedId || draft || previous.status !== "idle") return previous;
        const saved = await recoverSupportReply(requestId, failedId).catch(error => {
          unstable_rethrow(error);
          return null;
        });
        if (!saved) return { ...previous, message: "El borrador ya no está disponible. Consulta el historial." };
        restored.current = true;
        setRecipient(saved.recipient);
        setDraft(saved.body);
        setRequestStatus(saved.status);
        return { ...previous, attemptId: saved.attemptId || initialAttemptId, message: "Borrador recuperado. Revisa el contenido y el destinatario antes de enviar." };
      }

      const attemptId = previous.attemptId || initialAttemptId;
      const completing = previous.status === "sentPendingHistory";
      let result: SupportReplyState;
      try {
        result = completing || previous.status === "uncertain"
          ? await checkSupportReply(requestId, attemptId)
          : await sendSupportReply(requestId, previous, formData);
      } catch (error) {
        unstable_rethrow(error);
        try {
          result = await checkSupportReply(requestId, attemptId);
        } catch (verificationError) {
          unstable_rethrow(verificationError);
          result = {
            status: "uncertain", attemptId,
            message: "Se interrumpió la conexión. Comprueba el resultado de este intento antes de volver a enviar.",
          };
        }
      }

      // A missing journal entry can never turn a known acceptance into a new delivery.
      if (completing && result.status !== "sent") {
        return { ...previous, message: "El correo ya fue aceptado. Sigue pendiente el registro en la solicitud. Vuelve a completarlo más tarde." };
      }
      if (result.requestStatus) setRequestStatus(result.requestStatus);
      if (result.status === "sent") setDraft("");
      router.refresh();
      return { ...result, attemptId: result.attemptId ?? attemptId };
    },
    { status: "idle", message: "", attemptId: initialAttemptId },
  );
  useEffect(() => {
    if (pending || !restored.current) return;
    restored.current = false;
    address.current?.focus({ preventScroll: true });
    address.current?.closest("form")?.scrollIntoView({ block: "nearest" });
  }, [pending, reply]);

  const busy = !ready || pending;
  const verifyOnly = reply.status === "uncertain";
  const blocked = verifyOnly || reply.status === "sentPendingHistory";
  const recovering = failedId && !draft && reply.status === "idle";
  const feedbackClass = blocked || reply.status === "idle"
    ? styles.replyAttention
    : reply.status === "sent"
      ? styles.replySuccess
      : styles.replyError;

  if (reply.status === "sentPendingHistory") {
    return (
      <form className={styles.commentForm} action={formAction} aria-busy={busy}>
        <p role="status" className={styles.replyFeedback + " " + styles.replyAttention}>{reply.message}</p>
        <button className={styles.secondaryButton} type="submit" disabled={busy}>
          {pending ? "Registrando…" : "Completar registro sin reenviar"}
        </button>
        <a className={styles.textLink} href={`#mensaje-support-reply-${requestId}-${reply.attemptId}`}>Ver correo</a>
      </form>
    );
  }

  return (
    <form
      action={formAction}
      className={styles.commentForm}
      onChange={() => setEdited(true)}
      onSubmit={event => {
        if (busy) event.preventDefault();
        preview.current?.close();
      }}
      aria-busy={busy}
      // El formulario controla sus campos. El reset nativo perdería el estado de la respuesta recuperada.
      onReset={(event) => event.preventDefault()}
    >
      <input type="hidden" name="attemptId" value={reply.attemptId ?? initialAttemptId} />
      <input type="hidden" name="version" value={version} />
      {recovering && (
        <button className={styles.secondaryButton} type="submit" name="recover" value="yes" formNoValidate disabled={busy}>
          {pending ? "Recuperando…" : "Recuperar respuesta sin enviar"}
        </button>
      )}

      <label className={styles.field}>
        <span>Destinatario *</span>
        <input
          ref={address}
          maxLength={254}
          name="recipientEmail"
          type="email"
          required
          value={recipient}
          onChange={(event) => setRecipient(recipientAddress(event.target.value))}
          disabled={busy || blocked}
        />
      </label>

      {lastSender && lastSender !== recipient.toLowerCase() && (
        <button type="button" disabled={busy || blocked} className={styles.senderLink}
          onClick={() => { setRecipient(lastSender); setEdited(true); }}>
          Usar correo de la última respuesta · {lastSender}
        </button>
      )}

      <label className={styles.field}>
        <span>Nuevo estado *</span>
        <select
          name="status"
          required
          value={requestStatus}
          onChange={(event) => setRequestStatus(event.target.value)}
          disabled={busy || blocked}
        >
          <option value="RECEIVED">Recibida</option>
          <option value="UNDER_REVIEW">En revisión</option>
          <option value="WAITING_FOR_CLIENT">Esperando cliente</option>
          <option value="APPROVED">Aprobada</option>
          <option value="IN_PROGRESS">En proceso</option>
          <option value="READY_FOR_REVIEW">Lista para revisión</option>
          <option value="COMPLETED">Completada</option>
          <option value="REJECTED">Rechazada</option>
          <option value="OUT_OF_SCOPE">Fuera de alcance</option>
        </select>
      </label>

      <label className={styles.field}>
        <span>Respuesta *</span>
        <textarea
          name="message"
          placeholder="Escribe la actualización que recibirá el cliente."
          required
          rows={8}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={busy || blocked}
        />
      </label>

      <div role="status" aria-atomic="true">
        {!pending && !edited && reply.message && (
          <p className={`${styles.replyFeedback} ${feedbackClass}`}>
            {reply.message}
          </p>
        )}
      </div>

      {verifyOnly ? (
        <button className={styles.secondaryButton} type="submit" disabled={busy} formNoValidate>
          {pending ? "Consultando…" : "Comprobar envío"}
        </button>
      ) : (
        <div className={styles.replyActions}>
          <button className={styles.secondaryButton} type="button" disabled={busy || !draft.trim()}
            onClick={() => {
              if (!preview.current?.closest("form")?.reportValidity()) return;
              setMail(supportReplyContent(envelope, recipient, getStatusLabel(requestStatus), draft));
              preview.current?.showModal();
            }}>
            Vista previa
          </button>
          <button className={styles.primaryButton} type="submit" disabled={busy}>
            {pending && !recovering ? "Enviando actualización…" : "Enviar actualización"}
          </button>
        </div>
      )}
      <dialog ref={preview} className={styles.preview} aria-label="Vista previa del correo" onClose={() => setMail(null)}>
        {mail && (
          <>
            <header>
              <h2>{mail.subject}</h2>
              <p>De {envelope.from} · Para {recipient || "destinatario pendiente"}</p>
            </header>
            <iframe sandbox="" title="Correo de soporte" srcDoc={mail.html} />
            <footer className={styles.replyActions}>
              <button className={styles.secondaryButton} type="button" onClick={() => preview.current?.close()}>
                Volver a editar
              </button>
              <button className={styles.primaryButton} type="submit" disabled={busy || !recipient}>
                Enviar actualización
              </button>
            </footer>
          </>
        )}
      </dialog>
    </form>
  );
}
