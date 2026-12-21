"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useActionState, type ReactNode } from "react";
import styles from "./equipo.module.css";

export default function TeamForm({
  action, label, children,
}: {
  action: (data: FormData) => Promise<string>;
  label: string;
  children?: ReactNode;
}) {
  const [error, submit, pending] = useActionState(async (_: string, data: FormData) => {
    try {
      return await action(data);
    } catch (error) {
      unstable_rethrow(error);
      return "No se pudo confirmar el cambio. Revisa el equipo antes de volver a intentarlo.";
    }
  }, "");

  return (
    <form action={submit} aria-busy={pending} onReset={(event) => event.preventDefault()} className={children ? styles.formPanel : undefined}>
      {children && <fieldset disabled={pending}>{children}</fieldset>}
      {error && !pending && <p role="alert" className={styles.issue}>{error}</p>}
      <div className={children ? styles.formFooter : undefined}>
        {children && <Link className={styles.secondaryButton} href="/equipo">Cancelar</Link>}
        <button type="submit" disabled={pending} className={children ? styles.primaryButton : styles.secondaryButton}>
          {pending ? "Guardando…" : label}
        </button>
      </div>
    </form>
  );
}
