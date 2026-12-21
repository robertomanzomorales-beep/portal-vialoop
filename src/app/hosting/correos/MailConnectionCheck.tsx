"use client";

import { useActionState } from "react";
import { checkPortalMail } from "./actions";
import styles from "./correos.module.css";

export default function MailConnectionCheck() {
  const [results, check, pending] = useActionState(checkPortalMail, null);

  return (
    <form action={check} className={styles.connection}>
      <button className={styles.textLink} type="submit" disabled={pending}>
        {pending ? "Comprobando conexión…" : "Comprobar conexión"}
      </button>
      <div role="status">
        {pending ? "Probando las cuatro cuentas sin enviar correos…" : results?.map((result) => (
          <span key={result.name} data-ok={result.ok}>
            {result.name} · {result.status}
          </span>
        ))}
      </div>
    </form>
  );
}
