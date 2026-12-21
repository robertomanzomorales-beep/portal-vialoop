import "server-only";

import { cache } from "react";
import { failedMailActions, pendingMailActions, sentMailActions } from "@/lib/mail-history";
import { maskMailCredentials } from "@/lib/mail-archive";
import { parseScheduledTaskMetadata } from "@/lib/scheduled-task";
import { parseExpenseMetadata } from "@/lib/expense";
import { prisma } from "@/lib/prisma";

export type PortalAlert = {
  id: string;
  kind: "renewal" | "payment" | "expense" | "mail" | "task";
  tone: "critical" | "warning" | "neutral";
  label: string;
  title: string;
  detail: string;
  dateLabel: string;
  href: string;
  dateKey: string;
};

export type PortalAlertSummary = {
  items: PortalAlert[];
  timestamp: number;
  total: number;
  critical: number;
};

function chileDateKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "America/Santiago",
  }).format(date);
}

function addDays(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatDate(dateKey: string) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dateKey}T12:00:00.000Z`));
}

function formatCurrency(value: unknown) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(Number(value) || 0);
}

function deadline(dateKey: string, today: string) {
  const difference = Math.round(
    (new Date(`${dateKey}T12:00:00.000Z`).getTime() -
      new Date(`${today}T12:00:00.000Z`).getTime()) /
      86_400_000,
  );

  if (difference < 0) {
    return {
      tone: "critical" as const,
      label: `Vencido hace ${Math.abs(difference)} día${difference === -1 ? "" : "s"}`,
    };
  }

  if (difference === 0) {
    return { tone: "critical" as const, label: "Vence hoy" };
  }

  if (difference <= 7) {
    return {
      tone: "warning" as const,
      label: `Vence en ${difference} día${difference === 1 ? "" : "s"}`,
    };
  }

  return {
    tone: "neutral" as const,
    label: `Vence en ${difference} días`,
  };
}

async function getMailAlerts(): Promise<PortalAlert[]> {
  const logs = await prisma.activityLog.findMany({
    where: {
      action: { in: [...failedMailActions, ...pendingMailActions, ...sentMailActions, "RENEWAL_CONFIRMATION_QUEUED", "HOSTING_EMAIL_QUEUED"] },
      createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) },
      OR: [{ clientId: null }, { client: { status: "ACTIVE" } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true, action: true, clientId: true, supportRequestId: true,
      createdAt: true, metadata: true, description: true,
      client: { select: { businessName: true, tradeName: true } },
    },
  });

  const items: PortalAlert[] = [];
  const handled = new Set<string>();
  for (const log of logs) {
    const data = log.metadata as { subject?: string; recipient?: string; recipientEmail?: string } | null;
    const subject = data?.subject || log.description || "Correo de cliente";
    const recipient = String(data?.recipient ?? data?.recipientEmail ?? "").trim().toLowerCase();
    const topic = log.supportRequestId || subject;
    const key = JSON.stringify([log.clientId, topic, recipient]);
    if (handled.has(key)) continue;
    handled.add(key);
    if (sentMailActions.includes(log.action)) continue;
    const failed = failedMailActions.includes(log.action);
    const queued = log.action.endsWith("_QUEUED");
    if (!failed && Date.now() - log.createdAt.getTime() < 60_000) continue;
    const params = new URLSearchParams({ estado: failed ? "fallidos" : "pendientes" });
    if (log.clientId) params.set("cliente", log.clientId);
    const dateKey = chileDateKey(log.createdAt);
    items.push({
      id: `mail-${log.id}`, kind: "mail", tone: failed ? "critical" : "warning",
      label: failed ? "Correo no enviado" : queued ? "Correo en espera" : "Envío por verificar",
      title: log.client?.tradeName || log.client?.businessName || "Correo sin cliente",
      detail: maskMailCredentials(subject),
      dateKey,
      dateLabel: formatDate(dateKey),
      href: `/hosting/correos?${params}#historial`,
    });
  }
  return items;
}

export const getPortalAlerts = cache(async (): Promise<PortalAlertSummary> => {
  const today = chileDateKey();
  const limit = addDays(today, 30);
  const limitDate = new Date(`${limit}T23:59:59.999Z`);

  const [renewals, hostingProjects, payments, expenseLogs, tasks, mailAlerts] = await Promise.all([
    prisma.renewal.findMany({
      where: {
        status: { in: ["UPCOMING", "NOTIFIED", "EXPIRED"] },
        dueDate: { lte: limitDate },
        client: { status: "ACTIVE" },
        AND: [
          { OR: [
            { projectId: null },
            { project: { status: { in: ["DEVELOPMENT", "ACTIVE", "MAINTENANCE"] } } },
          ] },
          { OR: [
            { type: { not: "SUBSCRIPTION" }, subscriptionId: null },
            { subscription: { status: "ACTIVE" } },
          ] },
        ],
      },
      orderBy: { dueDate: "asc" },
      select: {
        id: true,
        projectId: true,
        type: true,
        description: true,
        dueDate: true,
        amount: true,
        client: { select: { businessName: true, tradeName: true } },
        project: { select: { domain: true, name: true, hostingRenewalDate: true, domainRenewalDate: true } },
        subscription: { select: { renewsAt: true, endsAt: true } },
      },
    }),
    prisma.project.findMany({
      where: {
        hostingRenewalDate: { not: null, lte: limitDate },
        status: { in: ["DEVELOPMENT", "ACTIVE", "MAINTENANCE"] },
        client: { status: "ACTIVE" },
      },
      orderBy: { hostingRenewalDate: "asc" },
      select: {
        id: true,
        name: true,
        domain: true,
        hostingRenewalDate: true,
        renewals: {
          where: { type: "HOSTING" },
          orderBy: { dueDate: "desc" },
          select: { dueDate: true },
          take: 1,
        },
        client: {
          select: { id: true, businessName: true, tradeName: true },
        },
      },
    }),
    prisma.payment.findMany({
      where: {
        status: { in: ["PENDING", "OVERDUE"] },
        dueDate: { not: null, lte: limitDate },
        client: { status: "ACTIVE" },
        AND: [
          { OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }] },
          { OR: [{ subscriptionId: null }, { subscription: { status: "ACTIVE" } }] },
        ],
        OR: [
          { reference: null },
          { NOT: { reference: { startsWith: "renewal:" } } },
        ],
      },
      orderBy: { dueDate: "asc" },
      select: {
        id: true,
        description: true,
        amount: true,
        dueDate: true,
        subscription: { select: { endsAt: true } },
        client: { select: { businessName: true, tradeName: true } },
      },
    }),
    prisma.activityLog.findMany({
      where: { entityType: "Expense" },
      orderBy: { createdAt: "desc" },
      select: { id: true, metadata: true },
    }),
    prisma.activityLog.findMany({
      where: { entityType: "ScheduledTask", client: { status: "ACTIVE" } },
      select: {
        id: true, clientId: true, metadata: true,
        client: { select: { tradeName: true, businessName: true } },
      },
    }),
    getMailAlerts(),
  ]);

  const taskAlerts: PortalAlert[] = tasks.flatMap((log) => {
    const task = parseScheduledTaskMetadata(log.metadata);
    if (!task || !log.client || task.status === "COMPLETED" || task.dueDate > addDays(today, 7)) return [];
    return [{
      ...deadline(task.dueDate, today),
      id: `task-${log.id}`,
      kind: "task" as const,
      title: log.client.tradeName || log.client.businessName,
      detail: task.title,
      dateKey: task.dueDate,
      dateLabel: formatDate(task.dueDate),
      href: `/clientes/${log.clientId}?vista=tareas`,
    }];
  });

  const renewalAlerts: PortalAlert[] = renewals.filter((renewal) => {
    const currentDate = renewal.type === "HOSTING"
      ? renewal.project?.hostingRenewalDate
      : renewal.type === "DOMAIN" ? renewal.project?.domainRenewalDate : renewal.subscription?.renewsAt;
    const due = renewal.dueDate.toISOString().slice(0, 10);
    if (currentDate && currentDate.toISOString().slice(0, 10) > due) return false;
    const end = renewal.subscription?.endsAt && chileDateKey(renewal.subscription.endsAt);
    return !end || (end >= today && end >= due);
  }).map((renewal) => {
    const dateKey = renewal.dueDate.toISOString().slice(0, 10);
    const timing = deadline(dateKey, today);
    const clientName = renewal.client.tradeName || renewal.client.businessName;
    const reference = renewal.project?.domain || renewal.project?.name;

    return {
      id: `renewal-${renewal.id}`,
      kind: "renewal",
      tone: timing.tone,
      label: timing.label,
      title: reference ? `${clientName} · ${reference}` : clientName,
      detail: `${renewal.description}${renewal.amount === null ? "" : ` · ${formatCurrency(renewal.amount)}`}`,
      dateLabel: formatDate(dateKey),
      href: `/renovaciones?renovacion=${renewal.id}#renewal-${renewal.id}`,
      dateKey,
    };
  });

  const openHostingProjectIds = new Set(
    renewals
      .filter((renewal) => renewal.type === "HOSTING" && renewal.projectId)
      .map((renewal) => renewal.projectId),
  );
  const hostingProjectAlerts: PortalAlert[] = hostingProjects.flatMap(
    (project) => {
      if (
        !project.hostingRenewalDate ||
        openHostingProjectIds.has(project.id) ||
        (project.renewals[0] && project.renewals[0].dueDate.toISOString().slice(0, 10) >=
          project.hostingRenewalDate.toISOString().slice(0, 10))
      ) {
        return [];
      }

      const dateKey = project.hostingRenewalDate.toISOString().slice(0, 10);
      const timing = deadline(dateKey, today);
      const clientName = project.client.tradeName || project.client.businessName;

      return [{
        id: `hosting-project-${project.id}`,
        kind: "renewal" as const,
        tone: timing.tone,
        label: timing.label,
        title: `${clientName} · ${project.domain || project.name}`,
        detail: "Hosting con fecha técnica pendiente de regularizar",
        dateLabel: formatDate(dateKey),
        href: `/clientes/${project.client.id}#renovaciones`,
        dateKey,
      }];
    },
  );

  const paymentAlerts: PortalAlert[] = payments.flatMap((payment) => {
    if (!payment.dueDate || (payment.subscription?.endsAt && chileDateKey(payment.subscription.endsAt) < today)) return [];

    const dateKey = payment.dueDate.toISOString().slice(0, 10);
    const timing = deadline(dateKey, today);
    const clientName = payment.client.tradeName || payment.client.businessName;

    return [{
      id: `payment-${payment.id}`,
      kind: "payment" as const,
      tone: timing.tone,
      label: timing.label,
      title: `${clientName} · ${payment.description}`,
      detail: `Cobro pendiente · ${formatCurrency(payment.amount)}`,
      dateLabel: formatDate(dateKey),
      href: "/pagos",
      dateKey,
    }];
  });

  const expenseAlerts: PortalAlert[] = expenseLogs.flatMap((log) => {
    const expense = parseExpenseMetadata(log.metadata);

    if (
      !expense?.active ||
      expense.category !== "VIALOOP" ||
      !expense.nextDueDate ||
      expense.nextDueDate > limit
    ) {
      return [];
    }

    const timing = deadline(expense.nextDueDate, today);

    return [{
      id: `expense-${log.id}`,
      kind: "expense" as const,
      tone: timing.tone,
      label: timing.label,
      title: expense.concept,
      detail: `Pago Vialoop · ${formatCurrency(expense.amount)}`,
      dateLabel: formatDate(expense.nextDueDate),
      href: "/gastos",
      dateKey: expense.nextDueDate,
    }];
  });

  const items = [
    ...mailAlerts,
    ...taskAlerts,
    ...renewalAlerts,
    ...hostingProjectAlerts,
    ...paymentAlerts,
    ...expenseAlerts,
  ].sort(
    (first, second) => {
      const toneOrder = { critical: 0, warning: 1, neutral: 2 };
      return (
        toneOrder[first.tone] - toneOrder[second.tone] ||
        Number(second.kind === "mail") - Number(first.kind === "mail") ||
        first.dateKey.localeCompare(second.dateKey)
      );
    },
  );

  return {
    timestamp: Date.now(),
    items,
    total: items.length,
    critical: items.filter((item) => item.tone === "critical").length,
  };
});
