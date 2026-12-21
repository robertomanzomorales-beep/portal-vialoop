"use client";

import { type FormEvent, type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import {
  type ClientOperationServiceType,
  clientOperationServiceTypes,
  getClientOperationServiceTypeLabel,
} from "@/lib/scheduled-task";
import { buildClientOperationTasks } from "@/lib/client-operation";
import { formatDate } from "./client-view";
import Link from "next/link";
import { createClient, updateClient, type ClientIssue } from "./actions";
import styles from "./clientes.module.css";

export function ImplementationFields({ today, currentUserId, teamMembers }: {
  today: string;
  currentUserId: string;
  teamMembers: { id: string; name: string }[];
}) {
  const [type, setType] = useState<ClientOperationServiceType>("WEB");
  const [start, setStart] = useState(true);
  const [service, setService] = useState("");
  const [target, setTarget] = useState(() => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 30);
    return date.toISOString().slice(0, 10);
  });
  const stages = target && target >= today ? buildClientOperationTasks({
    startDate: today,
    targetDate: target,
    serviceName: service.trim() || "el servicio",
    serviceType: type,
    clientName: "", clientId: "", workflowId: "", responsible: "", updatedAt: "",
  }) : [];

  return (
    <div>
      <label className={styles.implementationSwitch}>
        <input type="checkbox" checked={start} onChange={(event) => setStart(event.target.checked)} />
        Iniciar la implementación y programar tareas
      </label>
      <input type="hidden" name="operation" value={start ? "start" : "later"} />
      <fieldset hidden={!start} disabled={!start}>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span>Tipo de servicio *</span>
            <select value={type} onChange={(event) => setType(event.target.value as ClientOperationServiceType)} name="serviceType" required>
              {clientOperationServiceTypes.map((serviceType) => (
                <option key={serviceType} value={serviceType}>
                  {getClientOperationServiceTypeLabel(serviceType)}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.field}>
            <span>Responsable interno *</span>
            <select
              defaultValue={currentUserId}
              name="responsibleUserId"
              required
            >
              {teamMembers.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </label>

          <label className={`${styles.field} ${styles.fullWidth}`}>
            <span>Servicio contratado o alcance principal *</span>
            <input
              maxLength={160}
              name="serviceName"
              value={service}
              onChange={(event) => setService(event.target.value)}
              placeholder="Ej. Sitio web corporativo"
              required
              type="text"
            />
          </label>
          <label className={styles.field}>
            <span>Fecha objetivo *</span>
            <input name="operationTargetDate" type="date" required min={today}
              value={target} onChange={(event) => setTarget(event.target.value)} />
          </label>
        </div>
        {stages.length > 0 && (
          <details className={styles.operationSteps}>
            <summary>Ver las {stages.length} etapas y sus fechas</summary>
            <ol>
              {stages.map((stage) => (
                <li key={stage.workflow?.stepId}>
                  <span>{stage.title}</span>
                  <time dateTime={stage.dueDate}>{formatDate(new Date(stage.dueDate))}</time>
                </li>
              ))}
            </ol>
          </details>
        )}
      </fieldset>
    </div>
  );
}

export default function ClientEditor({ clientId, children }: { clientId?: string; children: ReactNode }) {
  const [issue, setIssue] = useState<ClientIssue | null>(null);
  const [saving, startSaving] = useTransition();

  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!issue) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: "center" });
  }, [issue]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget, submitter);
    setIssue(null);
    startSaving(async () => {
      try {
        const result = clientId ? await updateClient(clientId, data) : await createClient(data);
        if (result) setIssue(result);
      } catch (error) {
        unstable_rethrow(error);
        setIssue({
          message: "Se interrumpió el guardado. Conservamos los datos en esta pantalla. Comprueba la ficha antes de volver a guardar.",
          clientId,
        });
      }
    });
  }

  return (
    <form method="post" onSubmit={save} className={styles.formPanel} aria-busy={saving}>
      <fieldset disabled={saving}>
        {children}
      </fieldset>
      {saving && <p className={styles.formNotice} role="status">Guardando ficha…</p>}
      {issue && (
        <div ref={notice} className={styles.formNotice} role="alert" tabIndex={-1}>
          {issue.message}
          {issue.clientId && (
            <Link className={styles.textLink} target="_blank" href={"/clientes/" + issue.clientId}>Abrir ficha</Link>
          )}
        </div>
      )}
    </form>
  );
}
