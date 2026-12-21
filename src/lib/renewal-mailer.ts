import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { mailFailure } from "@/lib/client-mail";
import { createFlowPayment } from "@/lib/flow";
import { sendEmail } from "@/lib/mail";
import { protectMailText } from "@/lib/mail-archive";
import { isCurrentCycle, operationalRenewalSelect, operationalRenewalWhere } from "@/lib/operational-renewals";
import { validConfirmationRecipient } from "@/lib/renewal-confirmation-email";
import { lockRenewal } from "@/lib/renewal-lifecycle";
import { possibleManualPayment, serviceDay } from "@/lib/subscription-renewals";
import { prisma } from "@/lib/prisma";
import { buildVialoopEmailLayout } from "@/lib/vialoop-email";

type ReminderType =
  | "FIRST_NOTICE"
  | "SECOND_NOTICE"
  | "FINAL_NOTICE"
  | "OVERDUE_NOTICE";

type AutomaticEmailMode =
  | "off"
  | "test"
  | "live";

const renewalInclude = {
  client: { select: { status: true, businessName: true, mainContactName: true, email: true } },
  project: { select: { ...operationalRenewalSelect.project.select, domain: true, name: true } },
  subscription: { select: {
    ...operationalRenewalSelect.subscription.select,
    billingCycle: true, plan: { select: { name: true } },
    payments: {
      where: {
        status: { not: "CANCELLED" },
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      select: { clientId: true, reference: true, dueDate: true, paidAt: true },
    },
  } },
  notifications: { select: { type: true, sentOn: true } },
} satisfies Prisma.RenewalInclude;

type RenewalCandidate = Prisma.RenewalGetPayload<{ include: typeof renewalInclude }>;

type AutomaticPayment = {
  id: string;
  clientId: string;
  description: string;
  amount: unknown;
  status: string;
  reference: string | null;
  flowOrders: Array<{
    id: string;
    status: string;
    paymentUrl: string | null;
    flowOrder: number | null;
    createdAt: Date;
  }>;
};

type AutomaticRenewalResult = {
  mode: AutomaticEmailMode;
  reviewed: number;
  eligible: number;
  sent: number;
  skipped: number;
  errors: number;
  details: Array<{
    renewalId: string;
    client: string;
    recipient: string | null;
    reminderType:
      | ReminderType
      | null;
    status:
      | "sent"
      | "test-sent"
      | "skipped"
      | "error";
    message: string;
  }>;
};

const BANK_ACCOUNT = {
  holder:
    "Vialoop Studio SPA",
  rut:
    "78.455.385-k",
  bank:
    "Mercado Pago",
  accountType:
    "Cuenta Vista",
  accountNumber:
    "1038393364",
  email:
    "rmanzo@vialoop.cl",
};

function getAutomaticEmailMode():
  AutomaticEmailMode {
  const value =
    process.env.AUTO_RENEWAL_MODE
      ?.trim()
      .toLowerCase() ??
    "off";

  return value === "test" ||
    value === "live"
    ? value
    : "off";
}

function getMaximumEmails() {
  const value =
    Number(
      process.env
        .AUTO_RENEWAL_MAX_EMAILS ??
        "5",
    );

  return Number.isInteger(value) &&
    value > 0
    ? Math.min(
        value,
        100,
      )
    : 5;
}

function getRequiredTestRecipient() {
  const value =
    process.env
      .AUTO_RENEWAL_TEST_RECIPIENT
      ?.trim();

  if (!value) {
    throw new Error(
      "Falta configurar AUTO_RENEWAL_TEST_RECIPIENT para utilizar el modo test.",
    );
  }

  return value;
}

function getRequiredAppUrl() {
  const value =
    process.env.FLOW_APP_URL
      ?.trim()
      .replace(
        /\/+$/,
        "",
      );

  if (!value) {
    throw new Error(
      "Falta configurar FLOW_APP_URL.",
    );
  }

  return value;
}

function getDaysDifference(dueDate: Date, today: Date) {
  return (Date.parse(serviceDay(dueDate)) - Date.parse(serviceDay(today))) / 86_400_000;
}

function formatDate(
  date: Date,
) {
  return new Intl.DateTimeFormat(
    "es-CL",
    {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function formatCurrency(
  value: unknown,
) {
  const amount =
    Number(value);

  if (
    !Number.isFinite(
      amount,
    )
  ) {
    return "Sin monto registrado";
  }

  return new Intl.NumberFormat(
    "es-CL",
    {
      style: "currency",
      currency: "CLP",
      maximumFractionDigits: 0,
    },
  ).format(amount);
}

function appendNote(
  currentNotes:
    | string
    | null,
  newNote: string,
) {
  return [
    currentNotes,
    newNote,
  ]
    .filter(Boolean)
    .join("\n");
}

function getGreeting(
  mainContactName:
    | string
    | null,
) {
  const name =
    mainContactName?.trim();

  return name
    ? `A la atención de ${name}:`
    : "Estimados,";
}

function getRenewalTypeLabel(
  type:
    RenewalCandidate["type"],
) {
  const labels: Record<
    RenewalCandidate["type"],
    string
  > = {
    DOMAIN:
      "Dominio",
    HOSTING:
      "Hosting",
    EMAIL:
      "Correo",
    SSL:
      "Certificado SSL",
    SUBSCRIPTION:
      "Suscripción",
    ADDITIONAL_SERVICE:
      "Servicio adicional",
  };

  return labels[type];
}

function getReminderLabel(
  type: ReminderType,
) {
  const labels: Record<
    ReminderType,
    string
  > = {
    FIRST_NOTICE:
      "Primer aviso",
    SECOND_NOTICE:
      "Segundo recordatorio",
    FINAL_NOTICE:
      "Recordatorio final",
    OVERDUE_NOTICE:
      "Seguimiento de servicio vencido",
  };

  return labels[type];
}

function getReminderType(
  daysUntilDueDate: number,
): ReminderType {
  if (
    daysUntilDueDate < 0
  ) {
    return "OVERDUE_NOTICE";
  }

  if (
    daysUntilDueDate <= 7
  ) {
    return "FINAL_NOTICE";
  }

  if (
    daysUntilDueDate <= 15
  ) {
    return "SECOND_NOTICE";
  }

  return "FIRST_NOTICE";
}

function getIntroduction(
  type: ReminderType,
) {
  const values: Record<
    ReminderType,
    string
  > = {
    FIRST_NOTICE:
      "Junto con saludar, informamos la próxima renovación del siguiente servicio administrado por Vialoop:",

    SECOND_NOTICE:
      "Junto con saludar, nos ponemos nuevamente en contacto para recordar la próxima renovación del siguiente servicio administrado por Vialoop:",

    FINAL_NOTICE:
      "Junto con saludar, enviamos este recordatorio final respecto de la próxima renovación del siguiente servicio administrado por Vialoop:",

    OVERDUE_NOTICE:
      "Junto con saludar, informamos que el siguiente servicio administrado por Vialoop ha superado su fecha de vencimiento y requiere regularización:",
  };

  return values[type];
}

function getClosingParagraph(
  type: ReminderType,
) {
  if (
    type ===
    "OVERDUE_NOTICE"
  ) {
    return "Para evitar la suspensión o interrupción del servicio, agradeceremos regularizar el pago a la brevedad.";
  }

  if (
    type ===
    "FINAL_NOTICE"
  ) {
    return "Para mantener la continuidad del servicio y evitar interrupciones, agradeceremos gestionar el pago antes de la fecha indicada.";
  }

  return "Para mantener la continuidad del servicio, agradeceremos gestionar el pago antes de la fecha indicada.";
}

function getSubject(
  type: ReminderType,
  serviceName: string,
  domain: string,
) {
  const service =
    serviceName.toLowerCase();

  const subjects: Record<
    ReminderType,
    string
  > = {
    FIRST_NOTICE:
      `Aviso de renovación de ${service} · ${domain}`,

    SECOND_NOTICE:
      `Segundo aviso: renovación de ${service} · ${domain}`,

    FINAL_NOTICE:
      `Recordatorio final: renovación de ${service} · ${domain}`,

    OVERDUE_NOTICE:
      `Servicio vencido: renovación de ${service} · ${domain}`,
  };

  return subjects[type];
}

function scheduledReminder(renewal: RenewalCandidate, today: Date): ReminderType | null {
  if (!isCurrentCycle(renewal, serviceDay(today))) return null;

  const days = getDaysDifference(renewal.dueDate, today);
  if (days > 30) return null;
  const subscription = renewal.subscription;
  if (subscription) {
    // Older payments can be linked directly to a plan or a manual sale.
    // Use the invoiced period, even when the payment was received late.
    const monthly = subscription.billingCycle === "MONTHLY";
    const due = serviceDay(renewal.dueDate).slice(0, monthly ? 7 : 10);
    const occupied = subscription.payments.some(payment => {
      const period = payment.dueDate ?? payment.paidAt;
      return payment.clientId === renewal.clientId && payment.reference !== `renewal:${renewal.id}` &&
        period && serviceDay(period).startsWith(due);
    });
    if (occupied) return null;
    // Do not chase legacy or stale debt automatically.
    if (days < 0 && (!renewal.notifiedAt || days < -2)) return null;
    if (monthly) {
      if (days > 7) return null;
      return days > 0 ? "FIRST_NOTICE" : "FINAL_NOTICE";
    }
  }
  return getReminderType(days);
}

function alreadyNotified(renewal: RenewalCandidate, type: ReminderType, today: Date) {
  return renewal.notifications.some((notice) =>
    notice.type === type || notice.sentOn.toISOString().slice(0, 10) === serviceDay(today),
  );
}

function createCommerceOrder() {
  const suffix =
    randomUUID()
      .replaceAll(
        "-",
        "",
      )
      .slice(
        0,
        12,
      );

  return `PV-${Date.now()}-${suffix}`;
}

function normalizeFlowSubject(
  description: string,
) {
  const value =
    description.trim();

  return value.length <= 120
    ? value
    : `${value.slice(
        0,
        117,
      )}...`;
}

const preparing = "AUTOMATIC_RENEWAL_EMAIL_PREPARING";
const sending = "AUTOMATIC_RENEWAL_EMAIL_SENDING";
const failed = "AUTOMATIC_RENEWAL_EMAIL_FAILED";

// Both the editor and cron call this under the same renewal lock. A lost
// SMTP acknowledgement must not trigger another notice for the same day.
export async function hasPendingReminder(tx: Prisma.TransactionClient, renewalId: string) {
  const previous = await tx.activityLog.findFirst({
    where: {
      entityType: "Renewal", entityId: renewalId,
      action: { in: [sending, "MANUAL_RENEWAL_EMAIL_SENDING", "MANUAL_RENEWAL_EMAIL_UNCONFIRMED"] },
      createdAt: { gte: new Date(Date.now() - 86_400_000) },
    },
    select: { id: true },
  });
  return Boolean(previous);
}

// Claim a reminder and prepare its charge together. No SMTP or Flow request
// runs inside the transaction. A lost SMTP response must not trigger a resend.
async function prepareReminder(
  renewal: RenewalCandidate,
  reminderType: ReminderType,
  today: Date,
  recipient: string,
  subject: string,
  attemptId: string,
) {
  return prisma.$transaction(async (tx) => {
    await lockRenewal(tx, renewal.id);
    const current = await tx.renewal.findUnique({
      where: { id: renewal.id },
      include: renewalInclude,
    });
    if (!current || !current.amount || current.updatedAt.getTime() !== renewal.updatedAt.getTime() ||
        current.client.email?.trim() !== recipient ||
        scheduledReminder(current, today) !== reminderType ||
        alreadyNotified(current, reminderType, today) ||
        await hasPendingReminder(tx, renewal.id)) return null;

    const claim = await tx.activityLog.findUnique({
      where: { id: attemptId },
      select: { action: true, createdAt: true },
    });
    const stale = claim?.action === preparing && claim.createdAt.getTime() < Date.now() - 120_000;
    if (claim && claim.action !== failed && !stale) return null;

    const reference = `renewal:${renewal.id}`;
    const payments = await tx.payment.findMany({
      where: {
        clientId: renewal.clientId,
        reference,
        OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
      },
      include: { flowOrders: { orderBy: { createdAt: "desc" } } },
    });
    if (payments.some((row) => ["PAID", "REFUNDED"].includes(row.status) ||
        row.flowOrders.some((order) => order.status === "PAID"))) return null;
    const open = payments.filter((row) => row.status !== "CANCELLED");
    if (open.length > 1 || (payments.length && !open.length)) return null;
    if ((current.subscription || current.type === "HOSTING") && await possibleManualPayment(tx, current)) return null;

    const existing = open[0];
    if (existing && Number(existing.amount) !== Number(current.amount) &&
        existing.flowOrders.some((order) => order.status === "PENDING")) return null;
    const data = {
      subscriptionId: current.subscriptionId,
      description: current.description,
      dueDate: current.dueDate,
      amount: current.amount,
      status: getDaysDifference(current.dueDate, today) < 0 ? "OVERDUE" : "PENDING",
    } as const;
    const payment = existing
      ? await tx.payment.update({
          where: { id: existing.id, status: { in: ["PENDING", "OVERDUE"] } },
          data, include: { flowOrders: { orderBy: { createdAt: "desc" } } },
        })
      : await tx.payment.create({
          data: { ...data, clientId: current.clientId, reference, notes: "Cobro automático por renovación." },
          include: { flowOrders: true },
        });

    const attempt = {
      action: preparing,
      description: subject,
      createdAt: new Date(),
      metadata: { recipient, subject, reminderType, paymentId: payment.id },
    };
    await tx.activityLog.upsert({
      where: { id: attemptId },
      create: {
        ...attempt, id: attemptId, clientId: current.clientId, projectId: current.projectId,
        entityType: "Renewal", entityId: current.id,
      },
      update: attempt,
    });
    return payment;
  });
}

type ReminderMessage = {
  recipient: string;
  subject: string;
  reminderType: ReminderType;
  paymentId: string;
  protectedText: string;
};

async function readyToSend(renewal: RenewalCandidate, attemptId: string, message: ReminderMessage) {
  return prisma.$transaction(async (tx) => {
    await lockRenewal(tx, renewal.id);
    const current = await tx.renewal.findUnique({ where: { id: renewal.id }, include: renewalInclude });
    const today = new Date();
    if (!current || current.updatedAt.getTime() !== renewal.updatedAt.getTime() ||
        current.client.email !== renewal.client.email ||
        scheduledReminder(current, today) !== message.reminderType ||
        alreadyNotified(current, message.reminderType, today) ||
        await hasPendingReminder(tx, renewal.id) ||
        ((current.subscription || current.type === "HOSTING") && await possibleManualPayment(tx, current))) return false;

    const payment = await tx.payment.findFirst({
      where: {
        id: message.paymentId, clientId: current.clientId, reference: `renewal:${current.id}`,
        amount: current.amount ?? 0, status: { in: ["PENDING", "OVERDUE"] },
        flowOrders: { none: { status: "PAID" } },
      },
      select: { id: true },
    });
    if (!payment) return false;
    const moved = await tx.activityLog.updateMany({
      where: { id: attemptId, action: preparing },
      data: { action: sending, metadata: message },
    });
    return moved.count === 1;
  });
}

async function ensureFlowOrderForPayment(
  payment:
    AutomaticPayment,
  renewal:
    RenewalCandidate,
) {
  if (
    payment.status ===
    "PAID"
  ) {
    return {
      state:
        "paid" as const,

      paymentUrl:
        null,

      flowOrder:
        null,
    };
  }

  const paidOrder =
    payment.flowOrders.find(
      ({
        status,
      }) =>
        status === "PAID",
    );

  if (paidOrder) {
    return {
      state:
        "paid" as const,

      paymentUrl:
        null,

      flowOrder:
        paidOrder.flowOrder,
    };
  }

  const reusableOrder =
    payment.flowOrders.find(
      ({
        status,
        paymentUrl,
      }) =>
        status ===
          "PENDING" &&
        Boolean(
          paymentUrl,
        ),
    );

  if (
    reusableOrder
      ?.paymentUrl
  ) {
    return {
      state:
        "ready" as const,

      paymentUrl:
        reusableOrder
          .paymentUrl,

      flowOrder:
        reusableOrder
          .flowOrder,
    };
  }

  const payerEmail =
    renewal.client.email
      ?.trim() ??
    "";

  const amount =
    Math.round(
      Number(
        payment.amount,
      ),
    );

  if (
    !validConfirmationRecipient(
      payerEmail,
    )
  ) {
    throw new Error(
      "El cliente no tiene un correo válido para generar Flow.",
    );
  }

  if (
    !Number.isFinite(
      amount,
    ) ||
    amount <= 0
  ) {
    throw new Error(
      "El cobro no tiene un monto válido para generar Flow.",
    );
  }

  const appUrl =
    getRequiredAppUrl();

  const commerceOrder =
    createCommerceOrder();

  const subject =
    normalizeFlowSubject(
      payment.description,
    );

  const flowResult =
    await createFlowPayment({
      commerceOrder,
      signal: AbortSignal.timeout(7_000),

      subject,

      amount,

      email:
        payerEmail,

      urlConfirmation:
        `${appUrl}/api/flow/confirmacion`,

      urlReturn:
        `${appUrl}/api/flow/retorno`,

      optional: {
        paymentId:
          payment.id,

        clientId:
          payment.clientId,

        renewalId:
          renewal.id,

        reference:
          payment.reference,

        source:
          "automatic-renewal-email",
      },
    });

  const localOrder =
    await prisma.flowOrder
      .create({
        data: {
          paymentId:
            payment.id,

          commerceOrder,

          flowOrder:
            flowResult.flowOrder,

          token:
            flowResult.token,

          paymentUrl:
            flowResult.url,

          status:
            "PENDING",

          amount,

          payerEmail,

          subject,

          rawResponse: {
            flowOrder:
              flowResult.flowOrder,

            token:
              flowResult.token,

            paymentUrl:
              flowResult.url,

            source:
              "automatic-renewal-email",
          },
        },
      });

  await prisma.activityLog
    .create({
      data: {
        clientId:
          payment.clientId,

        projectId:
          renewal.projectId,

        action:
          "AUTOMATIC_FLOW_ORDER_CREATED",

        entityType:
          "FlowOrder",

        entityId:
          localOrder.id,

        description:
          `Orden Flow ${flowResult.flowOrder} creada automáticamente para la renovación ${renewal.id}.`,

        metadata: {
          paymentId:
            payment.id,

          renewalId:
            renewal.id,

          commerceOrder,

          flowOrder:
            flowResult.flowOrder,

          payerEmail,

          amount,
        },
      },
    });

  return {
    state:
      "ready" as const,

    paymentUrl:
      flowResult.url,

    flowOrder:
      flowResult.flowOrder,
  };
}

function escapeHtml(
  value: string,
) {
  return value
    .replaceAll(
      "&",
      "&amp;",
    )
    .replaceAll(
      "<",
      "&lt;",
    )
    .replaceAll(
      ">",
      "&gt;",
    )
    .replaceAll(
      '"',
      "&quot;",
    )
    .replaceAll(
      "'",
      "&#039;",
    );
}

function buildEmailText(
  renewal:
    RenewalCandidate,
  reminderType:
    ReminderType,
  domain: string,
  amount: unknown,
  paymentUrl:
    | string
    | null,
  testMode: boolean,
  realRecipient: string,
) {
  const content = [
    getGreeting(
      renewal.client
        .mainContactName,
    ),

    "",

    getIntroduction(
      reminderType,
    ),

    "",

    `Servicio: ${renewal.description}`,

    `Dominio o proyecto: ${domain}`,

    `Fecha de vencimiento: ${formatDate(
      renewal.dueDate,
    )}`,

    `Monto total con IVA: ${formatCurrency(
      amount,
    )}`,

    "",

    getClosingParagraph(
      reminderType,
    ),

    "",

    ...(
      paymentUrl
        ? [
            "Pagar en línea con Flow:",
            paymentUrl,
            "",
          ]
        : []
    ),

    "Datos para transferencia bancaria",

    "",

    BANK_ACCOUNT.holder,

    `RUT: ${BANK_ACCOUNT.rut}`,

    `Banco: ${BANK_ACCOUNT.bank}`,

    `Tipo de cuenta: ${BANK_ACCOUNT.accountType}`,

    `N.º de cuenta: ${BANK_ACCOUNT.accountNumber}`,

    `Correo: ${BANK_ACCOUNT.email}`,

    "",

    "Una vez realizado el pago, favor responder este correo adjuntando el comprobante correspondiente.",

    "",

    "Saludos cordiales,",

    "",

    "Equipo Vialoop",

    "Vialoop Studio SpA",

    "hosting@vialoop.cl",

    "www.vialoop.cl",
  ].join("\n");

  return testMode
    ? [
        "MODO DE PRUEBA",

        "",

        `Destinatario real: ${realRecipient}`,

        `Cliente: ${renewal.client.businessName}`,

        "",

        "El siguiente contenido habría sido enviado al cliente:",

        "",

        content,
      ].join("\n")
    : content;
}

function buildEmailHtml(
  renewal: RenewalCandidate,
  reminderType: ReminderType,
  domain: string,
  amount: unknown,
  paymentUrl: string | null,
  testMode: boolean,
  realRecipient: string,
) {
  const dueDate = formatDate(renewal.dueDate);
  const amountText = formatCurrency(amount);
  const reminderLabel = getReminderLabel(reminderType);
  const paymentAction = paymentUrl
    ? `
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;margin:16px 0 18px;border-collapse:collapse;">
        <tr>
          <td align="left">
            <a href="${escapeHtml(paymentUrl)}" target="_blank" style="display:inline-block;border-radius:7px;background:#245bd6;padding:11px 16px;color:#ffffff;font-size:12px;font-weight:750;text-decoration:none;">Pagar en línea con Flow</a>
          </td>
        </tr>
      </table>
    `
    : "";
  const testBanner = testMode
    ? `
      <div style="margin:0 0 15px;border:1px solid #f0d9a4;background:#fff8e8;padding:10px 12px;color:#8a5407;font-size:11px;line-height:1.55;">
        <strong style="display:block;margin-bottom:3px;">MODO DE PRUEBA</strong>
        Destinatario real: ${escapeHtml(realRecipient)}<br />
        Cliente: ${escapeHtml(renewal.client.businessName)}
      </div>
    `
    : "";

  const content = `
    ${testBanner}
    <p style="margin:0 0 8px;color:#172033;font-size:14px;font-weight:700;line-height:1.55;">${escapeHtml(getGreeting(renewal.client.mainContactName))}</p>
    <p style="margin:0 0 16px;color:#475569;font-size:13px;line-height:1.65;">${escapeHtml(getIntroduction(reminderType))}</p>

    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border:1px solid #dfe6ee;border-collapse:collapse;background:#ffffff;">
      <tr>
        <td style="padding:9px 13px;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">Servicio</td>
        <td align="right" style="padding:9px 13px;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:750;">${escapeHtml(renewal.description)}</td>
      </tr>
      <tr>
        <td style="padding:9px 13px;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">Dominio o referencia</td>
        <td align="right" style="padding:9px 13px;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:750;">${escapeHtml(domain)}</td>
      </tr>
      <tr>
        <td style="padding:9px 13px;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">Vencimiento</td>
        <td align="right" style="padding:9px 13px;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:750;">${escapeHtml(dueDate)}</td>
      </tr>
      <tr>
        <td style="padding:12px 13px;color:#64748b;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;">Total con IVA</td>
        <td align="right" style="padding:12px 13px;color:#245bd6;font-size:20px;font-weight:800;">${escapeHtml(amountText)}</td>
      </tr>
    </table>

    <p style="margin:16px 0 0;color:#475569;font-size:12.5px;line-height:1.65;">${escapeHtml(getClosingParagraph(reminderType))}</p>
    ${paymentAction}

    <div style="margin:0 0 8px;color:#172033;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;">Transferencia bancaria</div>
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;border-top:1px solid #e5eaf0;border-collapse:collapse;">
      <tr><td style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">Titular</td><td align="right" style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:700;">${escapeHtml(BANK_ACCOUNT.holder)}</td></tr>
      <tr><td style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">RUT</td><td align="right" style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:700;">${escapeHtml(BANK_ACCOUNT.rut)}</td></tr>
      <tr><td style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">Banco / tipo</td><td align="right" style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:700;">${escapeHtml(BANK_ACCOUNT.bank)} · ${escapeHtml(BANK_ACCOUNT.accountType)}</td></tr>
      <tr><td style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#64748b;font-size:11px;">N.º de cuenta</td><td align="right" style="padding:7px 0;border-bottom:1px solid #edf1f5;color:#172033;font-size:11px;font-weight:700;">${escapeHtml(BANK_ACCOUNT.accountNumber)}</td></tr>
      <tr><td style="padding:7px 0;color:#64748b;font-size:11px;">Correo</td><td align="right" style="padding:7px 0;color:#172033;font-size:11px;font-weight:700;">${escapeHtml(BANK_ACCOUNT.email)}</td></tr>
    </table>

    <p style="margin:15px 0 0;color:#475569;font-size:12px;line-height:1.6;">Una vez realizado el pago, responde este correo adjuntando el comprobante correspondiente.</p>
    <p style="margin:17px 0 0;padding-top:13px;border-top:1px solid #e5eaf0;color:#475569;font-size:12px;line-height:1.55;">Saludos cordiales,<br /><strong style="color:#172033;">Equipo Vialoop</strong><br />hosting@vialoop.cl</p>
  `;

  return buildVialoopEmailLayout({
    eyebrow: "Renovaciones Vialoop",
    title:
      reminderType === "OVERDUE_NOTICE"
        ? "Servicio pendiente de regularización"
        : "Renovación de servicio",
    reference: reminderLabel,
    preheader: `${renewal.client.businessName} · ${renewal.description} · ${dueDate}`,
    content,
    footer:
      "Vialoop Studio SpA · vialoop.cl<br />Control de hosting, dominios y servicios recurrentes.",
  });
}
export async function processAutomaticRenewalEmails(
  deadline = Date.now() + 52_000,
): Promise<AutomaticRenewalResult> {
  const mode = getAutomaticEmailMode();
  const result: AutomaticRenewalResult = {
    mode, reviewed: 0, eligible: 0, sent: 0, skipped: 0, errors: 0, details: [],
  };
  if (mode === "off") {
    result.details.push({
      renewalId: "system", client: "Sistema", recipient: null, reminderType: null,
      status: "skipped", message: "La automatización se encuentra desactivada.",
    });
    return result;
  }

  const testRecipient = mode === "test" ? getRequiredTestRecipient() : null;
  if (testRecipient && !validConfirmationRecipient(testRecipient)) {
    throw new Error("AUTO_RENEWAL_TEST_RECIPIENT no contiene un correo válido.");
  }

  const today = new Date();
  const renewals = await prisma.renewal.findMany({
    where: {
      ...operationalRenewalWhere,
      dueDate: { lt: new Date(today.getTime() + 32 * 86_400_000) },
    },
    include: renewalInclude,
  });
  // Give today's invoices and upcoming renewals priority over old debt.
  const start = Date.parse(serviceDay(today));
  renewals.sort((left, right) => {
    const leftPast = left.dueDate.getTime() < start;
    const rightPast = right.dueDate.getTime() < start;
    if (leftPast !== rightPast) return leftPast ? 1 : -1;
    return (left.dueDate.getTime() - right.dueDate.getTime()) * (leftPast ? -1 : 1);
  });
  result.reviewed = renewals.length;
  const maximumEmails = getMaximumEmails();
  let attempts = 0;

  for (const renewal of renewals) {
    const reminderType = scheduledReminder(renewal, today);
    if (!reminderType) continue;

    result.eligible += 1;
    const realRecipient = renewal.client.email?.trim() ?? "";
    const recipient = testRecipient ?? realRecipient;
    const detail = {
      renewalId: renewal.id, client: renewal.client.businessName, recipient, reminderType,
    };
    const skip = (message: string) => {
      result.skipped += 1;
      result.details.push({ ...detail, status: "skipped", message });
    };

    if (alreadyNotified(renewal, reminderType, today)) {
      skip("Aviso ya registrado.");
      continue;
    }
    if (!validConfirmationRecipient(realRecipient) || !renewal.amount || Number(renewal.amount) <= 0) {
      skip("Falta un correo o monto válido.");
      continue;
    }
    if (attempts >= maximumEmails || deadline - Date.now() < 14_000) {
      skip("Se alcanzó el límite de esta ejecución.");
      continue;
    }

    const domain = renewal.project?.domain || renewal.project?.name || renewal.client.businessName;
    const serviceName = renewal.subscription?.plan.name ?? getRenewalTypeLabel(renewal.type);
    const title = getSubject(reminderType, serviceName, domain);
    const subject = mode === "test" ? `[PRUEBA AUTOMÁTICA] ${title}` : title;
    const attemptId = `automatic-renewal:${renewal.id}:${reminderType}`;
    let paymentId: string | null = null;
    let paymentUrl: string | null = null;
    let flowOrder: number | null = null;
    let message: ReminderMessage | undefined;
    let startedSending = false;
    let accepted = false;

    try {
      if (mode === "live") {
        const payment = await prepareReminder(renewal, reminderType, today, recipient, subject, attemptId);
        if (!payment) {
          skip("Aviso reservado, cobro conciliado o pago por revisar.");
          continue;
        }
        paymentId = payment.id;
        try {
          const order = await ensureFlowOrderForPayment(payment, renewal);
          if (order.state === "paid") {
            skip("La orden Flow ya se pagó.");
            continue;
          }
          paymentUrl = order.paymentUrl;
          flowOrder = order.flowOrder;
        } catch {
          // A transfer remains available when Flow cannot create a checkout.
          console.warn("Renovación con transferencia, sin enlace Flow", { renewalId: renewal.id });
        }
      }

      const text = buildEmailText(renewal, reminderType, domain, renewal.amount, paymentUrl, mode === "test", realRecipient);
      const html = buildEmailHtml(renewal, reminderType, domain, renewal.amount, paymentUrl, mode === "test", realRecipient);
      if (paymentId) {
        message = { recipient, subject, paymentId, reminderType, protectedText: protectMailText(attemptId, text) };
        if (!(await readyToSend(renewal, attemptId, message))) {
          skip("El cobro cambió antes del envío.");
          continue;
        }
      }

      attempts += 1;
      const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      startedSending = true;
      const mail = await sendEmail({ to: recipient, subject, text, html, signal });
      if (!mail.accepted.length) throw Object.assign(new Error("El destinatario no fue aceptado."), { code: "EENVELOPE" });
      accepted = true;
      result.sent += 1;

      if (mode === "test") {
        await prisma.activityLog.create({
          data: {
            clientId: renewal.clientId, projectId: renewal.projectId,
            action: "AUTOMATIC_RENEWAL_EMAIL_TEST", entityType: "Renewal", entityId: renewal.id,
            description: "Prueba de aviso de renovación.",
            metadata: { mode, realRecipient, testRecipient: recipient, reminderType, subject, smtpMessageId: mail.messageId },
          },
        });
        result.details.push({ ...detail, status: "test-sent", message: "Prueba enviada al correo de prueba." });
        continue;
      }

      const sentAt = new Date();
      await prisma.$transaction(async (tx) => {
        await tx.renewalNotification.create({
          data: {
            renewalId: renewal.id, type: reminderType, recipient, subject, body: text,
            sentOn: new Date(serviceDay(sentAt)), sentAt,
          },
        });
        // Settlement can occur while SMTP is in progress. Never reopen a paid renewal.
        await tx.renewal.updateMany({
          where: { id: renewal.id, updatedAt: renewal.updatedAt, status: { in: ["UPCOMING", "NOTIFIED", "EXPIRED"] } },
          data: {
            status: "NOTIFIED", notifiedAt: sentAt,
            notes: appendNote(renewal.notes, `${getReminderLabel(reminderType)} automático enviado el ${formatDate(sentAt)}.`),
          },
        });
        await tx.activityLog.update({
          where: { id: attemptId },
          data: {
            action: "AUTOMATIC_RENEWAL_EMAIL_SENT",
            description: `${getReminderLabel(reminderType)} automático enviado a ${recipient}.`,
            metadata: {
              mode, recipient, reminderType, subject, paymentId, flowOrder, paymentUrl, smtpMessageId: mail.messageId,
              accepted: mail.accepted, rejected: mail.rejected,
            },
          },
        });
      });
      result.details.push({
        ...detail, status: "sent",
        message: paymentUrl ? "Aviso enviado con enlace Flow y transferencia." : "Aviso enviado con transferencia.",
      });
    } catch (error) {
      result.errors += 1;
      const failure = !startedSending
        ? { status: "failed", message: "No se pudo preparar el aviso de renovación." }
        : accepted
          ? { status: "pending", message: "El servidor aceptó el aviso, pero falta confirmar su registro." }
          : mailFailure(error);
      const retryable = failure.status === "failed";
      if (paymentId) {
        await prisma.activityLog.updateMany({
          where: { id: attemptId, action: startedSending ? sending : preparing },
          data: {
            action: retryable ? failed : sending,
            metadata: { ...(message ?? { recipient, subject, reminderType, paymentId }), failure: failure.message },
          },
        }).catch(() => console.error("No se pudo guardar el resultado del aviso", { attemptId }));
      }
      console.error("Error en aviso automático", { renewalId: renewal.id, retryable, accepted });
      result.details.push({
        ...detail, status: "error",
        message: failure.message,
      });
    }
  }
  return result;
}
