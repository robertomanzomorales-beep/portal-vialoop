"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useActionState,
  useEffect,
  useMemo,
  useOptimistic,
  useState,
  useTransition,
} from "react";
import {
  getClientOperationSummary,
  type ClientOperationTaskRecord,
} from "@/lib/client-operation";
import {
  clientOperationServiceTypes,
  getClientOperationServiceTypeLabel,
  getScheduledTaskStatusLabel,
  scheduledTaskStatuses,
  type ScheduledTaskStatus,
} from "@/lib/scheduled-task";
import { setTaskStatus } from "@/app/planificacion/actions";
import {
  startClientOperation,
  type ClientOperationActionState,
} from "./actions";
import styles from "./clientes.module.css";

type TeamMember = {
  id: string;
  name: string;
};

type ClientOperationBoardProps = {
  clientId: string;
  clientName: string;
  defaultServiceName: string;
  tasks: ClientOperationTaskRecord[];
  teamMembers: TeamMember[];
  currentUserId: string;
  today: string;
};

const initialState: ClientOperationActionState = {
  ok: false,
  message: "",
};

function date(value: string) {
  if (!value) return "Sin fecha";

  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  })
    .format(new Date(`${value}T12:00:00.000Z`))
    .replace(".", "");
}

function targetDate(today: string) {
  const result = new Date(`${today}T12:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + 30);
  return result.toISOString().slice(0, 10);
}

function health(summary: ReturnType<typeof getClientOperationSummary>) {
  if (summary.finished) return { label: "Finalizado", tone: "complete" };
  if (summary.blocked > 0) return { label: "Bloqueado", tone: "blocked" };
  if (summary.overdue > 0) return { label: "Con atraso", tone: "late" };
  if (summary.waitingClient > 0) {
    return { label: "Esperando al cliente", tone: "waiting" };
  }
  return { label: "En curso", tone: "active" };
}

export default function ClientOperationBoard({
  clientId,
  clientName,
  defaultServiceName,
  tasks,
  teamMembers,
  currentUserId,
  today,
}: ClientOperationBoardProps) {
  const router = useRouter();
  const startAction = startClientOperation.bind(null, clientId);
  const [startState, formAction, startPending] = useActionState(
    startAction,
    initialState,
  );
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ taskId: string; ok: boolean; message: string } | null>(null);
  const [optimisticTasks, changeStage] = useOptimistic(
    tasks,
    (current, update: { taskId: string; status: ScheduledTaskStatus }) =>
      current.map((task) => task.id === update.taskId
        ? { ...task, metadata: { ...task.metadata, status: update.status } }
        : task),
  );

  useEffect(() => {
    if (startState.ok) {
      router.refresh();
    }
  }, [router, startState.ok]);

  const summary = useMemo(
    () => getClientOperationSummary(optimisticTasks, today),
    [optimisticTasks, today],
  );
  const operationHealth = health(summary);

  function changeStatus(taskId: string, nextStatus: ScheduledTaskStatus) {
    if (isPending) return;
    setFeedback(null);
    startTransition(async () => {
      changeStage({ taskId, status: nextStatus });
      try {
        const result = await setTaskStatus(taskId, nextStatus);
        setFeedback({ taskId, ok: result.ok, message: result.message });
        if (result.ok) router.refresh();
      } catch {
        setFeedback({ taskId, ok: false, message: "No fue posible confirmar el cambio de estado." });
      }
    });
  }

  if (tasks.length === 0) {
    return (
      <section className={styles.operationBoardEmpty}>
        <div>
          <h2>Iniciar implementación</h2>
          <p>
            Define el servicio, el responsable y la fecha de entrega para programar las etapas.
          </p>
        </div>

        <form action={formAction} className={styles.operationStartForm}>
          <label>
            <span>Tipo de servicio</span>
            <select defaultValue="WEB" name="serviceType" required>
              {clientOperationServiceTypes.map((serviceType) => (
                <option key={serviceType} value={serviceType}>
                  {getClientOperationServiceTypeLabel(serviceType)}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.operationStartWide}>
            <span>Servicio o alcance</span>
            <input
              defaultValue={defaultServiceName}
              maxLength={160}
              name="serviceName"
              required
            />
          </label>
          <label>
            <span>Responsable</span>
            <select defaultValue={currentUserId} name="responsibleUserId" required>
              {teamMembers.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Fecha objetivo</span>
            <input
              defaultValue={targetDate(today)}
              min={today}
              name="operationTargetDate"
              required
              type="date"
            />
          </label>
          {startState.message ? (
            <p
              role={startState.ok ? "status" : "alert"}
              className={
                startState.ok
                  ? styles.operationFeedbackSuccess
                  : styles.operationFeedbackError
              }
            >
              {startState.message}
            </p>
          ) : null}
          <button className={styles.primaryButton} disabled={startPending} type="submit">
            {startPending ? "Creando flujo…" : `Iniciar operación para ${clientName}`}
          </button>
        </form>
      </section>
    );
  }

  return (
    <section className={styles.operationBoard}>
      <header className={styles.operationBoardHeader}>
        <div>
          <h2>{summary.serviceName}</h2>
          <p>
            {summary.serviceType} · Responsable actual: {summary.responsible}
          </p>
        </div>
        <div className={styles.operationBoardMeta}>
          <span className={styles[`operationHealth${operationHealth.tone}`]}>
            {operationHealth.label}
          </span>
          <strong>{summary.progress}%</strong>
          <small>Objetivo {date(summary.targetDate)}</small>
        </div>
      </header>

      <div className={styles.operationProgress}>
        <span style={{ width: `${summary.progress}%` }} />
      </div>

      <div className={styles.operationStageList}>
        {optimisticTasks.map((task) => {
          const status = task.metadata.status;
          const overdue = status !== "COMPLETED" && task.metadata.dueDate < today;

          return (
            <article className={styles.operationStage} key={task.id}>
              <span
                aria-hidden="true"
                className={`${styles.operationStageMarker} ${styles[`operationStageMarker${status}`]}`}
              />
              <div className={styles.operationStageMain}>
                <strong>{task.metadata.title}</strong>
                <small>{task.metadata.notes}</small>
                {feedback?.taskId === task.id && (
                  <span role={feedback.ok ? "status" : "alert"}
                    className={feedback.ok ? styles.operationFeedbackSuccess : styles.operationFeedbackError}>
                    {feedback.message}
                  </span>
                )}
              </div>
              <div className={overdue ? styles.operationStageLate : styles.operationStageDate}>
                <span>{overdue ? "Atrasada" : "Fecha límite"}</span>
                <strong>{date(task.metadata.dueDate)}</strong>
              </div>
              <label className={styles.operationStageStatus}>
                <span className={styles.srOnly}>Estado de {task.metadata.title}</span>
                <select
                  aria-label={`Estado de ${task.metadata.title}`}
                  disabled={isPending}
                  onChange={(event) =>
                    changeStatus(
                      task.id,
                      event.target.value as ScheduledTaskStatus,
                    )
                  }
                  value={status}
                >
                  {scheduledTaskStatuses.map((item) => (
                    <option key={item} value={item}>
                      {getScheduledTaskStatusLabel(item)}
                    </option>
                  ))}
                </select>
              </label>
            </article>
          );
        })}
      </div>

      <footer className={styles.operationBoardFooter}>
        <div>
          <strong>Etapa actual: {summary.currentTitle}</strong>
          <span>
            {summary.completed} de {summary.total} hitos completados
          </span>
        </div>
        <Link className={styles.secondaryButton} href="#task-editor">
          Programar tarea
        </Link>
      </footer>
    </section>
  );
}
