"use client";

import { useActionState, useState } from "react";
import { recipientAddress } from "@/lib/recipient-address";
import { useRouter } from "next/navigation";
import { checkSupportReply, recoverSupportReply, sendSupportReply, type SupportReplyState } from "./actions";
import styles from "./solicitudes.module.css";

type SupportReplyFormProps = {
  requestId: string;
  version: string;
  failedId?: string;
  initialAttemptId: string;
  initialRecipient: string;
  initialStatus: string;
};

export default function SupportReplyForm({
  requestId,
  version,
  failedId,
  initialAttemptId,
  initialRecipient,
  initialStatus,
}: SupportReplyFormProps) {
  const router = useRouter();
  const [recipient, setRecipient] = useState(initialRecipient);
  const [selectedStatus, selectStatus] = useState({ version, value: initialStatus });
  const requestStatus = selectedStatus.version === version ? selectedStatus.value : initialStatus;
  function setRequestStatus(value: string) {
    selectStatus({ version, value });
  }
  const [draft, setDraft] = useState("");
  const [reply, formAction, pending] = useActionState(
    async (previous: SupportReplyState, formData: FormData): Promise<SupportReplyState> => {
      if (previous.status === "sent" && formData.get("attemptId") !== previous.attemptId) return previous;
      if (previous.status === "sentPendingHistory") return previous;
      if (formData.get("recover")) {
        if (!failedId || draft || previous.status !== "idle") return previous;
        const saved = await recoverSupportReply(requestId, failedId).catch(() => null);
        if (!saved) return { ...previous, message: "El borrador ya no está disponible. Consulta el historial." };
        setRecipient(saved.recipient);
        setDraft(saved.body);
        setRequestStatus(saved.status);
        return { ...previous, attemptId: saved.attemptId || initialAttemptId, message: "Borrador recuperado. Revisa el contenido y el destinatario antes de enviar." };
      }

      const attemptId = previous.attemptId || initialAttemptId;
      let result: SupportReplyState;
      try {
        result = previous.status === "uncertain"
          ? await checkSupportReply(requestId, attemptId)
          : await sendSupportReply(requestId, previous, formData);
      } catch {
        result = {
          status: "uncertain", attemptId,
          message: "Se interrumpió la conexión. Comprueba el resultado de este intento antes de volver a enviar.",
        };
      }

      if (result.requestStatus) setRequestStatus(result.requestStatus);
      if (result.status === "sent") setDraft("");
      router.refresh();
      return result;
    },
    { status: "idle", message: "", attemptId: initialAttemptId },
  );
  const verifyOnly = reply.status === "uncertain";
  const blocked = verifyOnly || reply.status === "sentPendingHistory";
  const recovering = failedId && !draft && reply.status === "idle";
  const feedbackClass = blocked || reply.status === "idle"
    ? styles.replyAttention
    : reply.status === "sent"
      ? styles.replySuccess
      : styles.replyError;

  return (
    <form
      action={formAction}
      className={styles.commentForm}
      aria-busy={pending}
      // El formulario controla sus campos. El reset nativo perdería el estado de la respuesta recuperada.
      onReset={(event) => event.preventDefault()}
    >
      <input type="hidden" name="attemptId" value={reply.attemptId ?? initialAttemptId} />
      <input type="hidden" name="version" value={version} />
      {recovering && (
        <button className={styles.secondaryButton} type="submit" name="recover" value="yes" formNoValidate disabled={pending}>
          {pending ? "Recuperando…" : "Recuperar respuesta sin enviar"}
        </button>
      )}

      <label className={styles.field}>
        <span>Destinatario *</span>
        <input
          maxLength={254}
          name="recipientEmail"
          type="email"
          required
          value={recipient}
          onChange={(event) => setRecipient(recipientAddress(event.target.value))}
          disabled={pending || blocked}
        />
      </label>

      <label className={styles.field}>
        <span>Nuevo estado *</span>
        <select
          name="status"
          required
          value={requestStatus}
          onChange={(event) => setRequestStatus(event.target.value)}
          disabled={pending || blocked}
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
          rows={7}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={pending || blocked}
        />
      </label>

      <div role="status" aria-atomic="true">
        {!pending && reply.message && (
          <p className={`${styles.replyFeedback} ${feedbackClass}`}>
            {reply.message}
          </p>
        )}
      </div>

      {verifyOnly ? (
        <button className={styles.secondaryButton} type="submit" disabled={pending} formNoValidate>
          {pending ? "Consultando…" : "Comprobar envío"}
        </button>
      ) : blocked ? (
        <a href="#historial" className={styles.textLink}>Ver historial</a>
      ) : (
        <button className={styles.primaryButton} type="submit" disabled={pending}>
          {pending && !recovering ? "Enviando actualización…" : "Enviar actualización"}
        </button>
      )}
    </form>
  );
}
