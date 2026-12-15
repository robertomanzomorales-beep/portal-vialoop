"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { sendSupportReply, type SupportReplyState } from "./actions";
import styles from "./solicitudes.module.css";

type SupportReplyFormProps = {
  requestId: string;
  initialAttemptId: string;
  initialRecipient: string;
  initialStatus: string;
};

export default function SupportReplyForm({
  requestId,
  initialAttemptId,
  initialRecipient,
  initialStatus,
}: SupportReplyFormProps) {
  const router = useRouter();
  const [recipient, setRecipient] = useState(initialRecipient);
  const [requestStatus, setRequestStatus] = useState(initialStatus);
  const [draft, setDraft] = useState("");
  const [reply, formAction, pending] = useActionState(
    async (previous: SupportReplyState, formData: FormData): Promise<SupportReplyState> => {
      if (previous.status === "uncertain" || previous.status === "sentPendingHistory") {
        return previous;
      }

      let result: SupportReplyState;
      try {
        result = await sendSupportReply(requestId, previous, formData);
      } catch {
        return {
          ...previous,
          status: "uncertain",
          message:
            "La respuesta del servidor se interrumpió. Revisa el historial de la solicitud para confirmar el envío antes de intentarlo de nuevo.",
        };
      }

      if (result.status === "sent") {
        setDraft("");
        setRequestStatus(result.requestStatus ?? requestStatus);
        router.refresh();
      }
      return result;
    },
    { status: "idle", message: "", attemptId: initialAttemptId },
  );
  const blocked = reply.status === "uncertain" || reply.status === "sentPendingHistory";
  const feedbackClass = blocked
    ? styles.replyAttention
    : reply.status === "sent"
      ? styles.replySuccess
      : styles.replyError;

  return (
    <form action={formAction} className={styles.commentForm} aria-busy={pending}>
      <input type="hidden" name="attemptId" value={reply.attemptId ?? initialAttemptId} />

      <label className={styles.field}>
        <span>Destinatario *</span>
        <input
          name="recipientEmail"
          type="email"
          required
          value={recipient}
          onChange={(event) => setRecipient(event.target.value)}
          disabled={pending}
        />
      </label>

      <label className={styles.field}>
        <span>Nuevo estado *</span>
        <select
          name="status"
          required
          value={requestStatus}
          onChange={(event) => setRequestStatus(event.target.value)}
          disabled={pending}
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
          disabled={pending}
        />
      </label>

      <div role="status" aria-atomic="true">
        {!pending && reply.message && (
          <p className={`${styles.replyFeedback} ${feedbackClass}`}>
            {reply.message}
          </p>
        )}
      </div>

      <button className={styles.primaryButton} type="submit" disabled={pending || blocked}>
        {pending ? "Enviando actualización…" : "Enviar actualización"}
      </button>
    </form>
  );
}
