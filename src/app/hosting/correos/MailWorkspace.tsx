"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import styles from "./correos.module.css";

function subscribeToHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

function currentHash() {
  return window.location.hash;
}

export default function MailWorkspace({
  composer, history, initialHistory,
}: {
  composer: ReactNode;
  history: ReactNode;
  initialHistory: boolean;
}) {
  const hash = useSyncExternalStore(subscribeToHash, currentHash, () => "");
  const linkedMessage = /^#(?:correo|aviso)-/.test(hash);
  const showHistory = hash === "#historial" || linkedMessage || (!hash && initialHistory);

  useEffect(() => {
    if (linkedMessage) {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
    }
  }, [hash, linkedMessage]);

  // Keep the editor mounted while filtering or reading. Drafts can include
  // hosting details and must not be written to the browser's storage.
  return (
    <div className={styles.mailWorkspace}>
      <nav className={styles.viewLinks} aria-label="Correos de hosting">
        <a href="#redactar" aria-current={showHistory ? undefined : "page"}>Redactar</a>
        <a href="#historial" aria-current={showHistory ? "page" : undefined}>Historial</a>
      </nav>
      <div hidden={showHistory} id="redactar" className={styles.composeView}>{composer}</div>
      <div hidden={!showHistory}>{history}</div>
    </div>
  );
}
