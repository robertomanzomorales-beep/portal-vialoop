"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import type { TestSender } from "@/lib/mail-test";
import { lastMailTest, runMailTest, type TestResult } from "./test-actions";
import styles from "./correos.module.css";

export default function MailTest({ email, senders }: { email: string; senders: readonly TestSender[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [count, setCount] = useState(0);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const [sending, setSending] = useState(false);
  const request = useRef<string | null>(null);

  function loadLast() {
    if (busy) return;
    setError("");
    start(async () => {
      try {
        const data = await lastMailTest();
        if (data) setResult(data);
        else setError("Aún no has realizado pruebas de envío.");
      } catch {
        setError("Falló la consulta. Vuelve a intentar abrir el resultado.");
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !count || request.current) return;
    const data = new FormData(event.currentTarget);
    const id = crypto.randomUUID();
    request.current = id;
    data.set("request", id);
    setSending(true);
    setError("");
    start(async () => {
      try {
        const response = await runMailTest(data);
        if (typeof response === "string") setError(response);
        else setResult(response);
      } catch {
        setError("Se interrumpió la conexión. Consulta el último resultado antes de repetir el envío.");
      } finally {
        request.current = null;
        setSending(false);
      }
    });
  }

  return (
    <>
      <button type="button" className={styles.secondaryButton} onClick={() => dialog.current?.showModal()}>
        Probar envío
      </button>
      <dialog ref={dialog} aria-labelledby="delivery-test-title" className={`${styles.dialog} ${styles.testDialog}`}>
        <div className={styles.dialogContent}>
          <header className={styles.testHeader}>
            <h2 id="delivery-test-title">Prueba de envío</h2>
            <button type="button" aria-label="Cerrar" onClick={() => dialog.current?.close()}>×</button>
          </header>
          {result ? (
            <p>Prueba del {new Date(result.requestedAt).toLocaleString("es-CL", {
              timeZone: "America/Santiago", dateStyle: "short", timeStyle: "short",
            })}</p>
          ) : (
            <p>Se enviará un mensaje por remitente a la dirección indicada. La prueba se guarda aparte del historial de clientes.</p>
          )}
          <form onSubmit={submit} hidden={Boolean(result)}>
            <fieldset disabled={busy} className={styles.testFields}>
              <label>Destinatario de prueba
                <input type="email" name="recipient" maxLength={254} required defaultValue={email} autoComplete="off" />
              </label>
              <fieldset onChange={event => setCount(event.currentTarget.querySelectorAll("input:checked").length)}>
                <legend>Remitentes</legend>
                {senders.map(item => (
                  <label key={item.key}>
                    <input name="sender" type="checkbox" value={item.key} />
                    {item.label}
                    {"attachment" in item && <small>PDF de prueba</small>}
                  </label>
                ))}
              </fieldset>
            </fieldset>
            <div className={styles.dialogActions}>
              <button type="button" disabled={busy} className={styles.textLink} onClick={loadLast}>Último resultado</button>
              <button type="submit" disabled={busy || !count} className={styles.primaryButton}>
                {busy ? (sending ? "Enviando…" : "Consultando…") : count > 1 ? `Enviar ${count} pruebas` : "Enviar prueba"}
              </button>
            </div>
          </form>
          {error && <p role="alert" className={styles.testError}>{error}</p>}
          {result && (
            <section className={styles.testResults} role="status">
              <strong>{result.to}</strong>
              {result.results.map(item => (
                <div key={item.name}>
                  <span>{item.name}</span>
                  <span data-result={item.status}>{item.message}</span>
                </div>
              ))}
              <p>Busca <b>{result.reference}</b> en la bandeja de entrada y en spam para comprobar la recepción.</p>
              {result.warning && <p role="alert">{result.warning}</p>}
            </section>
          )}
          {result && (
            <div className={styles.dialogActions}>
              <button type="button" className={styles.textLink} onClick={() => setResult(null)}>Nueva prueba</button>
              <button type="button" className={styles.secondaryButton} onClick={() => dialog.current?.close()}>Listo</button>
            </div>
          )}
        </div>
      </dialog>
    </>
  );
}
