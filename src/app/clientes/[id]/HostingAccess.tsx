"use client";

import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { hasHostingAccessData, type HostingAccessMetadata } from "@/lib/hosting-access";
import { saveHostingAccess, showHostingPassword } from "../hosting-actions";
import HostingFields from "./HostingFields";
import common from "../clientes.module.css";
import styles from "./hosting.module.css";

type Account = {
  clientId: string;
  projectId: string | null;
  version: string;
};

type Props = Account & {
  label: string;
  domain?: string | null;
  provider?: string | null;
  admin: boolean;
  access: HostingAccessMetadata | null;
};

function CopyValue({ value, label }: { value: string; label: string }) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 2500);
    return () => window.clearTimeout(timer);
  }, [message]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copiado");
    } catch {
      setMessage("Selecciona el texto y cópialo manualmente.");
    }
  }

  return (
    <span className={styles.copy}>
      <button type="button" aria-label={`Copiar ${label}`} title={`Copiar ${label}`} onClick={copy}>
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="7" y="7" width="10" height="10" rx="2" />
          <path d="M13 5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
        </svg>
      </button>
      {message && <span role="status">{message}</span>}
    </span>
  );
}

function Password({ clientId, projectId, version }: Account) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"show" | "copy" | null>(null);
  const [copied, setCopied] = useState(false);
  const request = useRef<symbol | null>(null);

  useEffect(() => {
    function hide() {
      request.current = null;
      setPassword("");
      setBusy(null);
      setCopied(false);
    }
    window.addEventListener("blur", hide);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    const timer = password ? window.setTimeout(hide, 30_000) : undefined;
    return () => {
      request.current = null;
      window.removeEventListener("blur", hide);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
      window.clearTimeout(timer);
    };
  }, [password]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 3500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function access(action: "copy" | "show") {
    if (busy) return;
    setError("");
    setCopied(false);
    if (password && action === "show") {
      setPassword("");
      return;
    }
    const id = Symbol();
    request.current = id;
    setBusy(action);
    let value = password;
    try {
      if (!value) value = await showHostingPassword(clientId, projectId, version) ?? "";
      if (request.current !== id || document.hidden) return;
      if (!value) {
        setError("No se pudo consultar la contraseña. Actualiza la ficha.");
      } else if (action === "show") {
        setPassword(value);
      } else {
        await navigator.clipboard.writeText(value);
        if (request.current !== id) return;
        setPassword("");
        setCopied(true);
      }
    } catch (error) {
      unstable_rethrow(error);
      if (request.current !== id) return;
      if (!value) setError("No se pudo consultar la contraseña. Actualiza la ficha.");
      else setError(password ? "Selecciona la contraseña para copiarla manualmente." : "El navegador bloqueó la copia. Pulsa Mostrar para copiarla manualmente.");
    } finally {
      if (request.current === id) setBusy(null);
    }
  }

  return (
    <div className={styles.password}>
      {password && <div className={styles.value}><code dir="ltr">{password}</code></div>}
      <div className={styles.passwordActions}>
        <button className={common.textLink} disabled={!!busy} type="button" onClick={() => access("copy")}>
          {busy === "copy" ? "Copiando…" : "Copiar contraseña"}
        </button>
        <button className={common.textLink} disabled={!!busy} type="button" onClick={() => access("show")}
          aria-label={password ? "Ocultar contraseña" : "Mostrar contraseña"} aria-expanded={!!password}>
          {busy === "show" ? "Consultando…" : password ? "Ocultar" : "Mostrar"}
        </button>
      </div>
      {copied && <p role="status" className={styles.success}>Contraseña copiada.</p>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export default function HostingAccess({ clientId, projectId, label, domain, provider, admin, version, access }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [editingVersion, setEditingVersion] = useState<string | null>(null);
  const editing = editingVersion !== null;
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const registered = access && hasHostingAccessData(access);
  const mayEdit = admin || !access?.hasPassword;
  const details = access && (access.accountReference || access.recoveryEmail || access.credentialReference || access.notes);
  const panel = access?.panelUrl;
  const server = access?.server || (panel && new URL(panel).hostname);

  useEffect(() => {
    if (editing) dialog.current?.showModal();
  }, [editing]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 3500);
    return () => window.clearTimeout(timer);
  }, [saved]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setError("");
    start(async () => {
      try {
        const problem = await saveHostingAccess(clientId, projectId, data);
        if (problem) {
          setError(problem);
          return;
        }
        dialog.current?.close();
        setSaved(true);
      } catch (error) {
        unstable_rethrow(error);
        setError("Se interrumpió la conexión. Abre la ficha para comprobar qué datos se guardaron.");
      }
    });
  }

  return (
    <article id={projectId ? `acceso-${projectId}` : undefined} className={styles.account}>
      <div className={styles.row}>
        <div className={styles.identity}>
          <strong>{label}</strong>
          {provider && <small>{provider}</small>}
        </div>
        {(registered || server) && (
          <div className={styles.login}>
            {server && <div className={styles.value}><span>Servidor</span><code>{server}</code><CopyValue value={server} label="servidor" /></div>}
            {access?.username && <div className={styles.value}><span>Usuario</span><code>{access.username}</code><CopyValue value={access.username} label="usuario" /></div>}
            {admin && access?.hasPassword && !editing && (
              <Password key={version} clientId={clientId} projectId={projectId} version={version} />
            )}
          </div>
        )}
        <div className={styles.actions}>
          {panel && (
            <a className={common.secondaryButton} href={panel} target="_blank" rel="noopener noreferrer"
              title="Abrir cPanel en otra pestaña">
              Abrir cPanel
            </a>
          )}
          {mayEdit && (
            <button type="button" className={common.textLink} onClick={() => {
              setSaved(false);
              setError("");
              setEditingVersion(version);
            }}>{registered ? "Editar acceso" : "Agregar acceso"}</button>
          )}
        </div>
      </div>
      {details && (
        <details className={common.compactDetails}>
          <summary>Más datos de acceso</summary>
          <dl className={common.detailList}>
            {access.accountReference && <div><dt>Cuenta</dt><dd>{access.accountReference}</dd></div>}
            {access.recoveryEmail && <div><dt>Recuperación</dt><dd>{access.recoveryEmail}</dd></div>}
            {access.credentialReference && <div><dt>Referencia de bóveda</dt><dd>{access.credentialReference}</dd></div>}
            {access.notes && <div><dt>Notas de acceso</dt><dd className={styles.notes}>{access.notes}</dd></div>}
          </dl>
        </details>
      )}
      {saved && <p role="status" className={styles.success}>Acceso actualizado.</p>}
      {mayEdit && (
        <dialog className={styles.dialog} ref={dialog} aria-labelledby={heading}
          onCancel={event => { if (pending) event.preventDefault(); }} onClose={() => setEditingVersion(null)}>
          {editing && (
            <form method="post" onSubmit={save} autoComplete="off">
              <header>
                <h2 id={heading}>{registered ? "Editar acceso" : "Agregar acceso"}</h2>
                <p>{label}</p>
              </header>
              <fieldset disabled={pending}>
                <HostingFields admin={admin} version={editingVersion} access={access} domain={domain} managePassword />
              </fieldset>
              <footer>
                {error && <p role="alert">{error}</p>}
                <button type="button" className={common.secondaryButton} onClick={() => dialog.current?.close()} disabled={pending}>Cancelar</button>
                <button type="submit" className={common.primaryButton} disabled={pending}>{pending ? "Guardando…" : "Guardar acceso"}</button>
              </footer>
            </form>
          )}
        </dialog>
      )}
    </article>
  );
}
