"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import styles from "./correos.module.css";

type MailDetail = {
  text?: string;
  notice?: string;
  failure?: string;
  related?: { href: string; label: string };
};

export default function MailReader({
  query, subject, recoverUrl,
}: {
  query: string;
  subject: string;
  recoverUrl?: string;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const request = useRef<AbortController | null>(null);

  async function toggle() {
    if (open) {
      request.current?.abort();
      setOpen(false);
      setDetail(null);
      return;
    }
    setOpen(true);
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
      if (!controller.signal.aborted) {
        setDetail({ notice: "No se pudo abrir el correo. Cierra el detalle y vuelve a intentarlo." });
      }
    }
  }

  return (
    <>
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
      {open && (
        <section id={panelId} className={styles.mailDetail} aria-live="polite" aria-label={subject}>
          {!detail && <p>Cargando correo…</p>}
          {detail?.failure && <p className={styles.pending}>{detail.failure}</p>}
          {detail?.notice && <p>{detail.notice}</p>}
          {detail?.related && (
            <p><Link className={styles.textLink} href={detail.related.href} prefetch={false}>{detail.related.label}</Link></p>
          )}
          {detail?.text && (
            <>
              <div className={styles.mailBody}>{detail.text}</div>
              {recoverUrl && (
                <a className={styles.textLink} href={recoverUrl} target="_blank" rel="noopener">
                  Recuperar borrador en otra pestaña
                </a>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}
