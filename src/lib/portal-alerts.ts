import "server-only";

import { cache } from "react";
import { Prisma } from "@/generated/prisma/client";
import { balanceFields, chargeBalances } from "@/app/cobros/balance";
import { closedRequests } from "@/app/clientes/client-view";
import { getPendingRenewalIds, operationalRenewalSelect, operationalRenewalWhere } from "@/lib/operational-renewals";
import { serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";
import { failedMailActions, mailRecordLink, pendingMailActions, sentMailActions } from "@/lib/mail-history";
import { maskMailCredentials } from "@/lib/mail-archive";
import { getQuotationBalances } from "@/lib/quotation-balances";
import { parseScheduledTaskMetadata } from "@/lib/scheduled-task";
import { parseExpenseMetadata } from "@/lib/expense";
import { prisma } from "@/lib/prisma";

export type PortalAlert = {
  id: string;
  kind: "renewal" | "payment" | "expense" | "mail" | "task" | "request";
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

function validDay(value: string) {
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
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

type MailHeader = {
  id: string;
  clientId: string | null;
  clientName: string | null;
  supportRequestId: string | null;
  entityId: string | null;
  createdAt: Date;
  action: string;
  subject: string;
  recipient: string;
  retryOf: string | null;
  paymentId: string | null;
  saleId: string | null;
  salePeriod: string | null;
};

function recentMail(since: Date) {
  const actions = [
    ...failedMailActions, ...pendingMailActions, ...sentMailActions,
    "RENEWAL_CONFIRMATION_QUEUED", "HOSTING_EMAIL_QUEUED",
  ];

  // The layout only needs headers. Avoid downloading encrypted copies of
  // every message (including HTML) on each page load.
  return prisma.$queryRaw<MailHeader[]>`
    SELECT log.id, log."clientId", log."supportRequestId", log."entityId", log."createdAt", log.action,
           COALESCE(NULLIF(c."tradeName", ''), c."businessName") AS "clientName",
           COALESCE(NULLIF(log.metadata->>'subject', ''), log.description, 'Correo de cliente') AS subject,
           COALESCE(log.metadata->>'recipient', log.metadata->>'recipientEmail', '') AS recipient,
           log.metadata->>'retryOf' AS "retryOf", p.id AS "paymentId",
           s.id AS "saleId", to_char(s."saleDate", 'YYYY-MM') AS "salePeriod"
    FROM "ActivityLog" log
    LEFT JOIN "Client" c ON c.id = log."clientId"
    LEFT JOIN "SupportRequest" r ON r.id = log."supportRequestId"
    LEFT JOIN "Sale" s ON s.id = log.metadata->>'saleId' AND s."clientId" = log."clientId"
    LEFT JOIN "Payment" p ON p.id = log.metadata->>'paymentId' AND p."clientId" = log."clientId"
    WHERE log."createdAt" >= ${since}
      AND log.action IN (${Prisma.join(actions)})
      AND (c.status = 'ACTIVE' OR log."clientId" IS NULL)
      AND (log.action NOT LIKE 'SUPPORT_REPLY_%' OR (
        r.id IS NOT NULL AND r."clientId" IS NOT DISTINCT FROM log."clientId"
        AND (r.status::text NOT IN (${Prisma.join(closedRequests)}) OR r."updatedAt" < log."createdAt")
      ))
      AND (log.action NOT LIKE 'SALE_%' OR log.metadata->>'saleId' IS NULL OR s.status = 'ACTIVE')
      AND (log.action NOT LIKE 'PAYMENT_%' OR log.metadata->>'paymentId' IS NULL OR p.status = 'PAID')
      AND (log.action NOT LIKE 'QUOTATION_EMAIL_%' OR EXISTS (
        SELECT 1 FROM "ActivityLog" q WHERE q.id = log."entityId" AND q."entityType" = 'Quotation'
          AND q."clientId" IS NOT DISTINCT FROM log."clientId"
      ))
    ORDER BY log."createdAt" DESC, log.id DESC
  `;
}

function mailAlertHref(log: MailHeader, failed: boolean) {
  // Only a definite rejection should lead directly to the sending controls.
  if (failed && log.action !== "RENEWAL_CONFIRMATION_FAILED") {
    const record = mailRecordLink(log);
    if (record) return record.href;
  }
  const params = new URLSearchParams({ estado: failed ? "fallidos" : "pendientes" });
  if (log.clientId) params.set("vista", "correos");
  // Position the attempt at the top even beyond the first page of history.
  params.set("antes", `${log.createdAt.getTime() + 1}~${log.id}`);
  return `${log.clientId ? "/clientes/" + log.clientId : "/hosting/correos"}?${params}#correo-${log.id}`;
}

function getMailAlerts(logs: MailHeader[], pendingIds: Set<string>, chargeIds: Set<string>) {
  const items: PortalAlert[] = [];
  const requests = new Set<string>();
  const answered = new Map<string, Date>();
  const charges = new Set<string>();
  const handled = new Set<string>();
  // Keep every link of the retry chain, including attempts still in progress.
  const retried = new Map(logs
    .filter(log => log.action.startsWith("HOSTING_EMAIL_") && log.retryOf)
    .map(log => [log.retryOf, log.clientId]));
  for (const log of logs) {
    const { subject, entityId } = log;
    const reminder = /^(?:AUTOMATIC_|MANUAL_)?RENEWAL_EMAIL_/.test(log.action);
    const charge = log.action.startsWith("MANUAL_SALE_CHARGE_");
    if (reminder && (!entityId || !pendingIds.has(entityId))) continue;
    if (charge && (!entityId || !chargeIds.has(entityId))) continue;
    if (log.action === "HOSTING_EMAIL_FAILED" && retried.get(log.id) === log.clientId) continue;

    // A corrected recipient on the same document supersedes the failed
    // attempt. Separate free-form messages still belong to their addressee.
    const scope = reminder ? "reminder" : log.action.replace(/_[A-Z]+$/, "");
    const documentId = log.supportRequestId ?? entityId;
    const topic = log.action.startsWith("HOSTING_EMAIL_") || !documentId
      ? [subject, log.recipient.trim().toLowerCase()]
      : documentId;
    const key = JSON.stringify([log.clientId, scope, topic]);
    if (handled.has(key)) continue;
    handled.add(key);
    if (sentMailActions.includes(log.action)) {
      if (log.supportRequestId) answered.set(log.supportRequestId, log.createdAt);
      continue;
    }
    const failed = failedMailActions.includes(log.action);
    const queued = log.action.endsWith("_QUEUED");
    if (!failed && Date.now() - log.createdAt.getTime() < 60_000) continue;
    if (log.supportRequestId) requests.add(log.supportRequestId);
    if (charge && entityId) charges.add(entityId);
    const dateKey = serviceDay(log.createdAt);
    items.push({
      id: `mail-${log.id}`, kind: "mail", tone: failed ? "critical" : "warning",
      label: failed ? "Correo no enviado" : queued ? "Correo en espera" : "Envío por verificar",
      title: log.clientName || "Correo sin cliente",
      detail: maskMailCredentials(subject),
      dateKey,
      dateLabel: formatDate(dateKey),
      href: mailAlertHref(log, failed),
    });
  }
  return { items, requests, answered, charges };
}

export const getPortalAlerts = cache(async (): Promise<PortalAlertSummary> => {
  const today = serviceDay(new Date());
  const nextWeek = addDays(today, 7);
  const recent = new Date(Date.now() - 7 * 86_400_000);
  const limit = addDays(today, 30);
  const limitDate = new Date(`${limit}T23:59:59.999Z`);

  const [renewals, hostingProjects, payments, expenseLogs, tasks, logs, requests, sales] = await Promise.all([
    prisma.renewal.findMany({
      where: operationalRenewalWhere,
      orderBy: { dueDate: "asc" },
      select: {
        ...operationalRenewalSelect,
        description: true,
        amount: true,
        client: { select: { ...operationalRenewalSelect.client.select, businessName: true, tradeName: true } },
        project: { select: { ...operationalRenewalSelect.project.select, domain: true, name: true } },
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
        flowOrders: { none: { status: "PAID" } },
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
        clientId: true,
        reference: true,
        description: true,
        amount: true,
        dueDate: true,
        subscription: { select: { startsAt: true, endsAt: true, project: { select: { status: true } } } },
        client: { select: { businessName: true, tradeName: true } },
      },
    }),
    prisma.activityLog.findMany({
      where: { entityType: "Expense" },
      orderBy: { createdAt: "desc" },
      select: { id: true, metadata: true },
    }),
    prisma.activityLog.findMany({
      where: {
        entityType: "ScheduledTask",
        client: { status: "ACTIVE" },
        OR: [{ projectId: null }, { project: { status: { in: ["ACTIVE", "DEVELOPMENT", "MAINTENANCE"] } } }],
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, clientId: true, projectId: true, metadata: true,
        client: { select: { tradeName: true, businessName: true } },
      },
    }),
    recentMail(recent),
    prisma.supportRequest.findMany({
      where: {
        status: { notIn: [...closedRequests, "WAITING_FOR_CLIENT"] },
        AND: [
          { OR: [{ client: { status: "ACTIVE" } }, { clientId: null, source: "EMAIL" }] },
          { OR: [{ projectId: null }, { project: { status: { in: ["ACTIVE", "DEVELOPMENT", "MAINTENANCE"] } } }] },
          { OR: [
            { estimatedDelivery: { lte: new Date(`${nextWeek}T23:59:59Z`) } },
            { createdAt: { gte: recent }, status: "RECEIVED" },
            { comments: { some: { authorType: "CLIENT", internal: false, createdAt: { gte: recent } } } },
          ] },
        ],
      },
      select: {
        id: true, number: true, status: true, priority: true, createdAt: true,
        estimatedDelivery: true, subject: true, requesterName: true,
        client: { select: { businessName: true, tradeName: true } },
        comments: {
          // A team note is not an email reply, even if marked visible.
          where: { internal: false, authorType: "CLIENT" },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { authorType: true, createdAt: true },
        },
      },
    }),
    prisma.sale.findMany({
      where: {
        status: "ACTIVE", client: { status: "ACTIVE" },
        manualCharges: { some: {
          status: { in: ["PENDING", "SENT", "ERROR"] }, payment: null,
          OR: [{ dueDate: { lte: limitDate } }, { updatedAt: { gte: recent } }, { status: "ERROR" }],
        } },
      },
      select: {
        ...balanceFields,
        client: { select: { businessName: true, tradeName: true } },
        manualCharges: {
          ...balanceFields.manualCharges,
          where: { payment: null, flowOrders: { none: { status: "PAID" } } },
          select: {
            ...balanceFields.manualCharges.select, number: true, dueDate: true, concept: true,
            emailStatus: true, lastAttemptAt: true, updatedAt: true,
          },
        },
      },
    }),
  ]);

  const [pendingIds, quotationBalances] = await Promise.all([
    getPendingRenewalIds(renewals), getQuotationBalances(prisma, payments),
  ]);
  const chargeIds = new Set(sales.flatMap(sale => [...chargeBalances(sale).openIds]));
  const mail = getMailAlerts(logs, pendingIds, chargeIds);
  const requestAlerts: PortalAlert[] = requests.flatMap((request) => {
    if (mail.requests.has(request.id)) return [];
    const lastReply = request.comments[0];
    const deadlineKey = request.estimatedDelivery && serviceDay(request.estimatedDelivery);
    const due = deadlineKey && deadlineKey <= nextWeek ? deadlineKey : null;
    const answered = mail.answered.get(request.id);
    const alreadyReplied = answered && answered >= (lastReply?.createdAt ?? request.createdAt);
    const awaitingReply = lastReply?.authorType === "CLIENT" && !alreadyReplied;
    const newRequest = request.status === "RECEIVED" && !lastReply && !alreadyReplied;
    if (!due && !awaitingReply && !newRequest) return [];
    const dateKey = due || serviceDay(lastReply?.createdAt || request.createdAt);
    const timing = due ? deadline(dateKey, today) : null;
    return [{
      id: `request-${request.id}`,
      kind: "request",
      tone: request.priority === "URGENT" ? "critical" : timing?.tone ?? "warning",
      label: timing?.label ?? (awaitingReply ? "Respuesta del cliente" : "Solicitud recibida"),
      title: request.client?.tradeName || request.client?.businessName || request.requesterName || "Soporte",
      detail: `Solicitud #${request.number} · ${maskMailCredentials(request.subject)}`,
      dateKey, dateLabel: formatDate(dateKey),
      href: `/solicitudes/${request.id}${awaitingReply || newRequest ? "#respuesta" : ""}`,
    }];
  });

  const activeWorkflows = new Map<string, string>();
  const taskAlerts: PortalAlert[] = tasks.flatMap((log) => {
    const task = parseScheduledTaskMetadata(log.metadata);
    if (!task || !log.client || !log.clientId || (task.projectId && task.projectId !== log.projectId)) return [];
    if (task.workflow) {
      if (!activeWorkflows.has(log.clientId)) activeWorkflows.set(log.clientId, task.workflow.id);
      if (activeWorkflows.get(log.clientId) !== task.workflow.id) return [];
    }
    if (task.status === "COMPLETED" || task.dueDate > nextWeek || !validDay(task.dueDate)) return [];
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

  const currentRenewals = renewals.filter(renewal => pendingIds.has(renewal.id) && renewal.dueDate <= limitDate);
  const renewalAlerts: PortalAlert[] = currentRenewals.map((renewal) => {
    const dateKey = serviceDay(renewal.dueDate);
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
    currentRenewals
      .filter((renewal) => renewal.type === "HOSTING" && renewal.projectId)
      .map((renewal) => renewal.projectId),
  );
  const hostingProjectAlerts: PortalAlert[] = hostingProjects.flatMap(
    (project) => {
      if (
        !project.hostingRenewalDate ||
        openHostingProjectIds.has(project.id) ||
        (project.renewals[0] && serviceDay(project.renewals[0].dueDate) >= serviceDay(project.hostingRenewalDate))
      ) {
        return [];
      }

      const dateKey = serviceDay(project.hostingRenewalDate);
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
        href: `/clientes/${project.client.id}/editar?proyecto=${project.id}&renovacion=nueva#renovacion`,
        dateKey,
      }];
    },
  );

  const paymentAlerts: PortalAlert[] = payments.flatMap((payment) => {
    if (!payment.dueDate) return [];
    const balance = quotationBalances.get(payment.id);
    if (balance && balance.available <= 0) return [];
    const dateKey = serviceDay(payment.dueDate);
    const plan = payment.subscription;
    if (plan && (subscriptionTermEnded(plan.endsAt, today) || subscriptionTermEnded(plan.endsAt, dateKey) ||
        serviceDay(plan.startsAt) > dateKey || plan.project?.status === "FINISHED" || plan.project?.status === "SUSPENDED")) return [];
    const timing = deadline(dateKey, today);
    const clientName = payment.client.tradeName || payment.client.businessName;

    return [{
      id: `payment-${payment.id}`,
      kind: "payment" as const,
      tone: timing.tone,
      label: timing.label,
      title: `${clientName} · ${payment.description}`,
      detail: `Cobro pendiente · ${formatCurrency(balance?.available ?? payment.amount)}`,
      dateLabel: formatDate(dateKey),
      href: balance
        ? `/ventas?periodo=${balance.period}#venta-${balance.saleId}`
        : `/pagos?cobro=${payment.id}#pago-${payment.id}`,
      dateKey,
    }];
  });

  const chargeAlerts: PortalAlert[] = sales.flatMap((sale) => {
    return sale.manualCharges.flatMap((charge) => {
      if (!chargeIds.has(charge.id) || mail.charges.has(charge.id)) return [];
      const failed = charge.emailStatus === "FAILED" || charge.status === "ERROR";
      const dateKey = failed
        ? serviceDay(charge.lastAttemptAt ?? charge.updatedAt)
        : charge.dueDate?.toISOString().slice(0, 10);
      if (!dateKey || (!failed && dateKey > limit)) return [];
      const timing = failed ? { tone: "critical" as const, label: "Revisar cobro" } : deadline(dateKey, today);
      return [{
        id: `charge-${charge.id}`, kind: "payment" as const,
        ...timing,
        title: `${sale.client.tradeName || sale.client.businessName} · Cobro #${charge.number}`,
        detail: `${charge.concept} · ${formatCurrency(charge.amount)}`,
        dateKey, dateLabel: formatDate(dateKey),
        href: `/cobros#cobro-${charge.id}`,
      }];
    });
  });

  const expenseAlerts: PortalAlert[] = expenseLogs.flatMap((log) => {
    const expense = parseExpenseMetadata(log.metadata);

    if (
      !expense?.active ||
      expense.category !== "VIALOOP" ||
      !validDay(expense.nextDueDate) ||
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
      href: `/gastos#gasto-${log.id}`,
      dateKey: expense.nextDueDate,
    }];
  });

  const items = [
    ...mail.items,
    ...requestAlerts,
    ...chargeAlerts,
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
