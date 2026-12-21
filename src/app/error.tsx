"use client";

import { useTransition } from "react";
import styles from "./error.module.css";

export default function PortalError({ retry, error }: { retry: () => void; error: Error & { digest?: string } }) {
  const [pending, startTransition] = useTransition();
  return (
    <main className={styles.recovery}>
      <section role="alert">
        <h1>Esta vista no pudo cargarse</h1>
        <p>Vuelve a cargar los datos. Si acabas de enviar un correo o un pago, confirma su estado antes de repetirlo.</p>
        {error.digest && <small>Referencia {error.digest}</small>}
        <button type="button" disabled={pending} onClick={() => startTransition(retry)}>
          {pending ? "Cargando…" : "Volver a cargar"}
        </button>
      </section>
    </main>
  );
}
