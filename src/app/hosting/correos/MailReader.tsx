"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { waitForSend } from "./send-status";
import { HistoryVisible } from "./MailWorkspace";
import { useContext, useEffect, useId, useRef, useState } from "react";
import styles from "./correos.module.css";

type MailDetail = {
  text?: string;
  notice?: string;
  failure?: string;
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
  useEffect(() => () => request.current?.abort(), []);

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

  async function toggle() {
    if (open) {
      request.current?.abort();
      setOpen(false);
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
        </section>
      )}
    </>
  );
}
