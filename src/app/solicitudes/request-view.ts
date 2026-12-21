import styles from "./solicitudes.module.css";

export function formatDate(date: Date | null | undefined) {
  if (!date) {
    return "Sin fecha";
  }

  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "America/Santiago",
  }).format(date);
}

export function formatDateTime(date: Date) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Santiago",
  }).format(date);
}

export function getStatusLabel(status: string) {
  const labels: Record<string, string> = {
    RECEIVED: "Recibida",
    UNDER_REVIEW: "En revisión",
    WAITING_FOR_CLIENT: "Esperando cliente",
    APPROVED: "Aprobada",
    IN_PROGRESS: "En proceso",
    READY_FOR_REVIEW: "Lista para revisión",
    COMPLETED: "Completada",
    REJECTED: "Rechazada",
    OUT_OF_SCOPE: "Fuera de alcance",
  };

  return labels[status] ?? status;
}

export function getStatusClass(status: string) {
  const classes: Record<string, string> = {
    RECEIVED: styles.statusReceived,
    UNDER_REVIEW: styles.statusReview,
    WAITING_FOR_CLIENT: styles.statusWaiting,
    APPROVED: styles.statusApproved,
    IN_PROGRESS: styles.statusProgress,
    READY_FOR_REVIEW: styles.statusReady,
    COMPLETED: styles.statusCompleted,
    REJECTED: styles.statusRejected,
    OUT_OF_SCOPE: styles.statusOutOfScope,
  };

  return classes[status] ?? styles.statusReceived;
}

export function getPriorityLabel(priority: string) {
  const labels: Record<string, string> = {
    LOW: "Baja",
    NORMAL: "Normal",
    HIGH: "Alta",
    URGENT: "Urgente",
  };

  return labels[priority] ?? priority;
}

export function getPriorityClass(priority: string) {
  const classes: Record<string, string> = {
    LOW: styles.priorityLow,
    NORMAL: styles.priorityNormal,
    HIGH: styles.priorityHigh,
    URGENT: styles.priorityUrgent,
  };

  return classes[priority] ?? styles.priorityNormal;
}

export function requestNumber(number: number) {
  return "#" + String(number).padStart(4, "0");
}
