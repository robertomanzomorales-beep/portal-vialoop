"use client";

import styles from "./global-error.module.css";

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <html lang="es-CL">
      <body className={styles.body}>
        <title>Portal Vialoop</title>
        <main className={styles.card}>
          <span>Portal Vialoop</span>
          <h1>No pudimos cargar esta pantalla</h1>
          <p>Si estabas enviando una factura, consulta el estado del folio antes de repetir el envío.</p>
          <button type="button" onClick={retry}>Volver a cargar</button>
          {error.digest && <small>Código de referencia {error.digest}</small>}
        </main>
      </body>
    </html>
  );
}
