"use client";

import { useActionState, type ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import styles from "./solicitudes.module.css";

export default function RequestForm({
  action, className, children, confirmMessage,
}: {
  action: (data: FormData) => Promise<string>;
  className?: string;
  children: ReactNode;
  confirmMessage?: string;
}) {
  const [error, submit, pending] = useActionState(async (_: string, data: FormData) => {
    try {
      return await action(data);
    } catch (error) {
      unstable_rethrow(error);
      return "Se interrumpió la conexión. Comprueba el historial antes de repetir la operación.";
    }
  }, "");

  return (
    <form
      className={className}
      action={submit}
      aria-busy={pending}
      onReset={(event) => event.preventDefault()}
      onSubmit={(event) => {
        if (pending || (confirmMessage && !window.confirm(confirmMessage))) event.preventDefault();
      }}
    >
      <fieldset disabled={pending} className={styles.requestFields}>{children}</fieldset>
      {pending && <p role="status" className={styles.progress}>{confirmMessage ? "Eliminando…" : "Guardando…"}</p>}
      {error && !pending && <p role="alert" className={`${styles.replyFeedback} ${styles.replyError}`}>{error}</p>}
    </form>
  );
}
