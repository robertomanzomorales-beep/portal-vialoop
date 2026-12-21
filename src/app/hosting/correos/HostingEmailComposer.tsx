"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { recipientAddress } from "@/lib/recipient-address";
import { useRouter } from "next/navigation";
import {
  buildHostingEmail,
  hasUnfilledHostingFields,
  HOSTING_EMAIL_ADDRESS,
  HOSTING_EMAIL_BODY_LIMIT,
  HOSTING_EMAIL_SENDER,
  HOSTING_EMAIL_SUBJECT_LIMIT,
  hostingEmailTemplates,
  isHostingEmailTemplate,
  type HostingEmailTemplate,
} from "@/lib/hosting-email";
import type { ClientSendResult } from "@/lib/client-mail";
import { resolveHostingRetry, sendHostingEmail } from "./actions";
import styles from "./correos.module.css";

type ClientOption = { id: string; name: string; email: string; contactName: string };

const uncertain: ClientSendResult = {
  status: "pending",
  message: "Falta confirmar el envío. Tu mensaje sigue aquí. Evita repetirlo hasta verificar el resultado.",
};

async function waitForSend(id: string, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
  while (!deadline.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    if (deadline.aborted) break;
    try {
      const response = await fetch(`/hosting/correos/historial?tipo=estado&id=${id}`, {
        cache: "no-store",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(5_000)]),
      });
      if (response.redirected || response.status === 401) break;
      if (!response.ok) continue;
      const result: ClientSendResult = await response.json();
      if (!result.queued) return result;
    } catch {
      // A temporary failure reading the status must never trigger another delivery.
    }
  }
  if (signal.aborted) return uncertain;
  const latest = await resolveHostingRetry(id).catch(() => null);
  return latest && !latest.queued ? latest : uncertain;
}

export default function HostingEmailComposer({
  clients,
  initialClient,
  draft,
  recoveryRequested,
}: {
  clients: ClientOption[];
  initialClient?: ClientOption;
  recoveryRequested?: boolean;
  draft?: { id: string; recipient: string; template: HostingEmailTemplate; subject: string; message: string } | null;
}) {
  const [clientId, setClientId] = useState(initialClient?.id ?? "");
  const [recipient, setRecipient] = useState(draft?.recipient ?? initialClient?.email ?? "");
  const [template, setTemplate] = useState<HostingEmailTemplate>(draft?.template ?? "libre");
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [message, setMessage] = useState(draft?.message ?? "");
  const [feedback, setFeedback] = useState<ClientSendResult | null>(() =>
    recoveryRequested && !draft ? {
      status: "failed", superseded: true,
      message: "Este borrador ya se reintentó o dejó de estar disponible. Consulta el historial de envíos.",
    } : null,
  );
  const retryOf = useRef(draft?.id);
  const pending = feedback?.status === "pending";
  const blocked = pending || feedback?.superseded;
  const matchedClients = !clientId && recipient.trim()
    ? clients.filter((client) => client.email.trim().toLowerCase() === recipient.trim().toLowerCase())
    : [];
  const matchingClient = matchedClients.length === 1 ? matchedClients[0] : undefined;
  const [sending, startSending] = useTransition();
  const router = useRouter();
  const polling = useRef<AbortController | null>(null);
  useEffect(() => () => polling.current?.abort(), []);
  const sendId = useRef<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const previewSubject = useDeferredValue(subject);
  const previewMessage = useDeferredValue(message);
  const hasDraft = Boolean(subject.trim() || message.trim());
  useEffect(() => {
    if (!hasDraft) return;
    function protectDraft(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [hasDraft]);

  const hasUnfilledFields = hasUnfilledHostingFields(message) || hasUnfilledHostingFields(subject);
  const previewHtml = useMemo(() => buildHostingEmail({
    subject: previewSubject.trim() || "Asunto del correo",
    message: previewMessage.trim() || "El mensaje aparecerá aquí mientras escribes.",
  }).html, [previewMessage, previewSubject]);

  function changeTemplate(value: string) {
    if (!isHostingEmailTemplate(value) || value === template) return;
    if (hasDraft && !window.confirm("¿Reemplazar el asunto y el mensaje con esta plantilla?")) return;

    const next = hostingEmailTemplates[value];
    const contact = clients.find((client) => client.id === clientId)?.contactName.trim();
    retryOf.current = undefined;
    setTemplate(value);
    setSubject(next.subject);
    setMessage(next.body ? `${contact ? `Hola, ${contact}:` : "Hola:"}\n\n${next.body}` : "");
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (hasUnfilledFields || sending || blocked) return;
    dialog.current?.showModal();
  }

  function resetMessage() {
    sendId.current = null;
    retryOf.current = undefined;
    setSubject("");
    setMessage("");
    setTemplate("libre");
    if (recoveryRequested) {
      const url = new URL(window.location.href);
      url.searchParams.delete("recuperar");
      window.history.replaceState(null, "", url);
    }
  }

  function applyResult(result: ClientSendResult) {
    setFeedback(result);
    if (result.status === "sent") {
      resetMessage();
    } else if (result.status === "failed") {
      sendId.current = null;
      if (result.failedId) retryOf.current = result.failedId;
    }
  }

  function checkStatus() {
    const id = sendId.current;
    if (!id || sending) return;
    startSending(async () => {
      const result = await resolveHostingRetry(id).catch(() => null);
      applyResult(result ?? uncertain);
      router.refresh();
    });
  }

  function send() {
    if (!form.current || sending || polling.current || blocked) return;
    const data = new FormData(form.current);
    const id = window.crypto.randomUUID();
    sendId.current = id;
    data.set("sendId", id);
    if (retryOf.current) data.set("retryOf", retryOf.current);
    const controller = new AbortController();
    polling.current = controller;

    startSending(async () => {
      try {
        let result = await sendHostingEmail(data).catch(() => ({ ...uncertain, queued: true }));
        if (controller.signal.aborted) return;
        if (result.queued) {
          setFeedback(result);
          dialog.current?.close();
          result = await waitForSend(id, controller.signal);
          if (controller.signal.aborted) return;
          router.refresh();
        }
        applyResult(result);
      } catch {
        setFeedback(uncertain);
      } finally {
        polling.current = null;
        dialog.current?.close();
      }
    });
  }

  return (
    <>
      <div className={styles.workspace}>
        <form className={styles.composer} onSubmit={review} ref={form} onChange={() => {
          if (!sending && !blocked && feedback) {
            sendId.current = null;
            setFeedback(null);
          }
        }}>
          <div className={styles.panelHeader}>
            <div>
              <h2>Redactar correo</h2>
              <p>{HOSTING_EMAIL_SENDER} &lt;{HOSTING_EMAIL_ADDRESS}&gt;</p>
            </div>
          </div>

          <fieldset className={styles.fields} disabled={sending || blocked}>
            <div className={styles.pairedFields}>
              <label>
                <span>Cliente {!initialClient && <small>Opcional</small>}</span>
                {initialClient ? (
                  <>
                    <input type="hidden" name="clientId" value={clientId} />
                    <input value={initialClient.name} readOnly />
                  </>
                ) : (
                  <select name="clientId" value={clientId} onChange={(event) => {
                    const id = event.target.value;
                    if (clientId && (message.trim() || subject.trim())) {
                      if (!window.confirm("¿Cambiar de cliente y limpiar el mensaje actual?")) return;
                      resetMessage();
                    }
                    retryOf.current = undefined;
                    setClientId(id);
                    setRecipient(clients.find((client) => client.id === id)?.email ?? "");
                  }}>
                    <option value="">Sin vincular a una ficha</option>
                    {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
                  </select>
                )}
              </label>
              <label>
                <span>Para</span>
                <input autoComplete="off" maxLength={254} name="recipient" onChange={(event) => setRecipient(recipientAddress(event.target.value))} placeholder="nombre@empresa.cl" required type="email" value={recipient} />
              </label>
            </div>
            {matchingClient && (
              <button className={styles.matchClient} type="button" onClick={() => {
                retryOf.current = undefined;
                setClientId(matchingClient.id);
                setFeedback(null);
              }}>Vincular a la ficha de {matchingClient.name}</button>
            )}
            <label>
              <span>Plantilla</span>
              <select name="template" onChange={(event) => changeTemplate(event.target.value)} value={template}>
                {Object.entries(hostingEmailTemplates).map(([key, option]) => (
                  <option key={key} value={key}>{option.label}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Asunto</span>
              <input maxLength={HOSTING_EMAIL_SUBJECT_LIMIT} name="subject" onChange={(event) => setSubject(event.target.value)} required value={subject} />
            </label>
            <label>
              <span id="hosting-message-label">Mensaje</span>
              <textarea aria-describedby="hosting-message-hint" aria-labelledby="hosting-message-label" maxLength={HOSTING_EMAIL_BODY_LIMIT} name="message" onChange={(event) => setMessage(event.target.value)} placeholder="Escribe el mensaje para el destinatario…" required rows={8} value={message} />
            </label>
            <small id="hosting-message-hint" className={hasUnfilledFields ? styles.incomplete : styles.fieldHint}>
              {hasUnfilledFields ? "Completa los campos entre corchetes, incluidos los datos de acceso ocultos, para enviar." : "La firma de Hosting Vialoop se agrega automáticamente."}
            </small>
          </fieldset>

          <div className={styles.formFooter}>
            <div role="status" aria-atomic="true">
              {feedback && (
                <p className={styles.feedback} data-status={feedback.status}>
                  {feedback.message}
                  {!blocked && <>{" "}<a className={styles.textLink} href="#historial">Ver historial</a></>}
                </p>
              )}
            </div>
            {blocked ? (
              <>
                <a className={styles.textLink} href="#historial">Ver historial</a>
                <button className={styles.secondaryButton} type="button" disabled={sending} onClick={() => {
                  resetMessage();
                  setRecipient(initialClient?.email ?? "");
                  setClientId(initialClient?.id ?? "");
                  setFeedback(null);
                }}>Nuevo correo</button>
                {pending && (
                  <button className={styles.primaryButton} type="button" disabled={sending} onClick={checkStatus}>
                    {sending ? "Comprobando…" : "Comprobar envío"}
                  </button>
                )}
              </>
            ) : (
              <button className={styles.primaryButton} disabled={hasUnfilledFields || sending} type="submit">
                {sending ? "Enviando…" : "Revisar envío"}
              </button>
            )}
          </div>
        </form>

        <section aria-labelledby="hosting-preview-title" className={styles.preview}>
          <div className={styles.panelHeader}>
            <div>
              <h2 id="hosting-preview-title">Vista previa</h2>
              <p>Para {recipient.trim() || "el destinatario"}</p>
            </div>
          </div>
          <iframe className={styles.previewFrame} loading="lazy" sandbox="" srcDoc={previewHtml} tabIndex={0} title="Vista previa del correo de Hosting Vialoop" />
        </section>
      </div>

      <dialog aria-labelledby="hosting-send-title" className={styles.dialog} onCancel={(event) => {
        if (sending) event.preventDefault();
      }} ref={dialog}>
        <div className={styles.dialogContent}>
          <h2 id="hosting-send-title">Confirmar envío</h2>
          <dl>
            <div><dt>De</dt><dd>{HOSTING_EMAIL_ADDRESS}</dd></div>
            <div><dt>Para</dt><dd>{recipient.trim()}</dd></div>
            <div><dt>Ficha</dt><dd>{clients.find((client) => client.id === clientId)?.name || "Sin vincular"}</dd></div>
            <div><dt>Asunto</dt><dd>{subject.trim()}</dd></div>
          </dl>
          <div className={styles.dialogActions}>
            <button className={styles.secondaryButton} disabled={sending} onClick={() => dialog.current?.close()} type="button">Seguir editando</button>
            <button className={styles.primaryButton} disabled={sending} onClick={send} type="button">{sending ? "Enviando…" : "Enviar correo"}</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
