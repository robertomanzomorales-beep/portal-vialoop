"use client";

import { type FormEvent, type ReactNode, useState, useTransition } from "react";
import Link from "next/link";
import { createClient, updateClient, type ClientIssue } from "./actions";
import styles from "./clientes.module.css";

export function ImplementationFields({ children }: { children: ReactNode }) {
  const [start, setStart] = useState(true);
  return (
    <>
      <label className={styles.implementationSwitch}>
        <input type="checkbox" checked={start} onChange={(event) => setStart(event.target.checked)} />
        Iniciar la implementación y programar tareas
      </label>
      <input type="hidden" name="operation" value={start ? "start" : "later"} />
      <fieldset hidden={!start} disabled={!start}>{children}</fieldset>
    </>
  );
}

export default function ClientEditor({ clientId, children }: { clientId?: string; children: ReactNode }) {
  const [issue, setIssue] = useState<ClientIssue | null>(null);
  const [saving, startSaving] = useTransition();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);
    setIssue(null);
    startSaving(async () => {
      const result = clientId ? await updateClient(clientId, data) : await createClient(data);
      if (result) setIssue(result);
    });
  }

  return (
    <form method="post" onSubmit={save} className={styles.formPanel} aria-busy={saving}>
      <fieldset disabled={saving}>
        {children}
      </fieldset>
      {saving && <p className={styles.formNotice} role="status">Guardando ficha…</p>}
      {issue && (
        <div className={styles.formNotice} role="alert">
          {issue.message}
          {issue.clientId && (
            <Link className={styles.textLink} target="_blank" href={"/clientes/" + issue.clientId}>Abrir ficha</Link>
          )}
        </div>
      )}
    </form>
  );
}
