"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { retryRenewalEmail } from "./actions";
import { waitForSend } from "./send-status";
import { HistoryVisible } from "./MailWorkspace";
import { useContext, useEffect, useEffectEvent, useId, useRef, useState, useTransition } from "react";
import styles from "./correos.module.css";

type MailDetail = {
  text?: string;
  notice?: string;
  failure?: string;
  retry?: { id: string; clientId: string; recipient: string };
  related?: { href: string; label: string };
};

export default function MailReader({
  query, subject, recoverUrl, checkId,
}: {
  query: string;
  subject: string;
  recoverUrl?: string;
  checkId?: string;
}) {
  const visible = useContext(HistoryVisible);
  const router = useRouter();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const request = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, startRetry] = useTransition();
  const [outcome, setOutcome] = useState("");
  const sending = useRef(false);
  useEffect(() => () => request.current?.abort(), []);

  const showLinkedConfirmation = useEffectEvent(() => {
    if (open) return;
    setOpen(true);
    void loadMessage();
  });
  useEffect(() => {
    if (!visible) return;
    const id = new URLSearchParams(query).get("id");
    if (id?.startsWith("renewal-confirmation:") && window.location.hash === `#correo-${id}`) {
      const frame = requestAnimationFrame(() => showLinkedConfirmation());
      return () => cancelAnimationFrame(frame);
    }
  }, [visible, query]);

  // Resume checking an in-flight delivery after a reload. This only reads
  // its existing receipt, even if the sending tab has been closed.
  useEffect(() => {
    if (!visible || !checkId) return;
    const controller = new AbortController();
    void waitForSend(checkId, controller.signal).then(result => {
      if (!controller.signal.aborted && result.status !== "pending") router.refresh();
    });
    return () => controller.abort();
  }, [visible, checkId, router]);

  function retry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const copy = detail?.retry;
    if (!copy || sending.current) return;
    const address = String(new FormData(event.currentTarget).get("recipient") ?? "");
    sending.current = true;
    startRetry(async () => {
      try {
        setOutcome(await retryRenewalEmail(copy.id, copy.clientId, address));
      } catch {
        setOutcome("Se interrumpió la conexión. Consulta el último intento en el historial antes de repetir el envío.");
      }
      await loadMessage();
      sending.current = false;
    });
  }

  async function toggle() {
    if (open) {
      request.current?.abort();
      setOpen(false);
      setOutcome("");
      setDetail(null);
      return;
    }
    setOpen(true);
    await loadMessage();
  }

  async function loadMessage() {
    request.current?.abort();
    setFailed(false);
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch(`/hosting/correos/historial?${query}`, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (response.redirected || !response.ok) throw new Error();
      const body = await response.json();
      if (!controller.signal.aborted) setDetail(body);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
  }

  return (
    <>
      <div className={styles.readerActions}>
        <button
          type="button"
          className={styles.readButton}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${open ? "Cerrar" : "Ver correo"} · ${subject}`}
          disabled={retrying}
          onClick={toggle}
        >
          {open ? "Cerrar" : "Ver correo"}
        </button>
        {recoverUrl && (
          <a className={styles.textLink} href={recoverUrl} target="_blank" rel="noopener"
            aria-label={`Recuperar borrador de ${subject} en otra pestaña`}>
            Recuperar
          </a>
        )}
      </div>
      {open && (
        <section id={panelId} className={styles.mailDetail} aria-live="polite" aria-label={subject}>
          {failed && (
            <p>
              No se pudo abrir el correo.{" "}
              <button type="button" className={styles.textLink} onClick={loadMessage}>Volver a cargar</button>
            </p>
          )}
          {!detail && !failed && <p>Cargando correo…</p>}
          {detail?.failure && <p className={styles.pending}>{detail.failure}</p>}
          {detail?.notice && <p>{detail.notice}</p>}
          {detail?.related && (
            <p><Link className={styles.textLink} href={detail.related.href} prefetch={false}>{detail.related.label}</Link></p>
          )}
          {detail?.text && <div className={styles.mailBody}>{detail.text}</div>}
          {outcome && <p role="status">{outcome}</p>}
          {detail?.retry && !outcome && (
            <form className={styles.retryConfirmation} onSubmit={retry}>
              <label>
                Destinatario de la confirmación
                <input name="recipient" required type="email" maxLength={254} defaultValue={detail.retry.recipient}
                  disabled={retrying} autoComplete="off" />
              </label>
              <button type="submit" disabled={retrying} className={styles.primaryButton}>
                {retrying ? "Enviando…" : "Reenviar confirmación"}
              </button>
              <small>El pago ya está registrado. Este envío conserva el mensaje original y usa la dirección indicada solo para esta confirmación.</small>
            </form>
          )}
        </section>
      )}
    </>
  );
}
