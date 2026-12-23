"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { checkInvoiceNumber } from "@/app/ventas/check-invoice-number";
import { linkedSaleDocuments } from "./linked-sales";
import { sendDocumentEmail } from "@/app/ventas/document-email";
import { SALE_INVOICE_ATTEMPT_WINDOW, MAX_INVOICE_BYTES } from "@/app/ventas/invoice-summary";
import { serviceDay } from "@/lib/subscription-renewals";
import {
  buildInvoiceEmail,
  buildPaymentReceiptEmail,
} from "@/lib/payment-email-templates";
import { InvalidQuotationLink, lockQuotationPayment } from "@/lib/quotation-balances";
import { synchronizeFlowPayment } from "@/lib/flow-payment-processor";
import { synchronizeQuotationPaymentToSale, updateQuotationFromSale } from "@/lib/quotation-sales";
import { duplicateOperation } from "@/lib/sale-payments";
import { collectionFields, reviewOpenCharges } from "@/lib/payment-review";
import { requireUser } from "@/lib/auth";
import {
  InvalidRenewalPayment, linkSalePayment, lockRenewal, resolveSalePayment, salePaymentDate,
  settleRenewal, settleRenewalInTransaction,
} from "@/lib/renewal-lifecycle";
import { findPlanPeriodPayment } from "@/lib/plan-period";
import { recurringKind } from "@/lib/monthly-financials";
import { directPlanCharge, resolvePlanCycle } from "@/lib/subscription-charge";
import { sendQueuedConfirmation, validConfirmationRecipient } from "@/lib/renewal-confirmation-email";

type PaymentMethodValue =
  | "BANK_TRANSFER"
  | "FLOW"
  | "CREDIT_CARD"
  | "DEBIT_CARD"
  | "CASH"
  | "OTHER";

function getOptionalString(
  formData: FormData,
  field: string,
) {
  const value = formData.get(field);

  if (typeof value !== "string") {
    return null;
  }

  const normalizedValue =
    value.trim();

  return normalizedValue.length > 0
    ? normalizedValue
    : null;
}

function getBoolean(
  formData: FormData,
  field: string,
) {
  return (
    formData.get(field) === "on"
  );
}

function getPaymentMethod(
  formData: FormData,
): PaymentMethodValue {
  const value =
    getOptionalString(
      formData,
      "paymentMethod",
    );

  const allowedMethods:
    PaymentMethodValue[] = [
      "BANK_TRANSFER",
      "FLOW",
      "CREDIT_CARD",
      "DEBIT_CARD",
      "CASH",
      "OTHER",
    ];

  if (
    value &&
    allowedMethods.includes(
      value as PaymentMethodValue,
    )
  ) {
    return value as PaymentMethodValue;
  }

  return "BANK_TRANSFER";
}

function getPaymentMethodLabel(
  method: PaymentMethodValue,
) {
  const labels: Record<
    PaymentMethodValue,
    string
  > = {
    BANK_TRANSFER:
      "Transferencia bancaria",
    FLOW: "Flow",
    CREDIT_CARD:
      "Tarjeta de crédito",
    DEBIT_CARD:
      "Tarjeta de débito",
    CASH: "Efectivo",
    OTHER: "Otro medio",
  };

  return labels[method];
}

function getPaymentDate(formData: FormData) {
  const value = getOptionalString(formData, "paidAt");
  if (!value) return new Date();
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && serviceDay(date) === value ? date : null;
}

function getPaymentAmount(formData: FormData, currentAmount: unknown) {
  const value = getOptionalString(formData, "paidAmount");
  // Accept whole Chilean pesos, including formats such as $69.900.
  if (value && !/^\$?\s*(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(value)) return null;
  const amount = Number(value ? value.replace(/[.$\s]/g, "") : currentAmount);
  return Number.isSafeInteger(amount) && amount > 0 && amount <= 9_999_999_999 ? amount : null;
}

function appendNote(
  currentNotes: string | null,
  newNote: string,
) {
  return [
    currentNotes,
    newNote,
  ]
    .filter(Boolean)
    .join("\n");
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

class DocumentError extends Error {}

function getRequiredFormString(
  formData: FormData,
  field: string,
  label: string,
) {
  const value =
    getOptionalString(
      formData,
      field,
    );

  if (!value) {
    throw new DocumentError(
      `Debes ingresar ${label}.`,
    );
  }

  return value;
}

function getValidEmail(
  value:
    | string
    | null
    | undefined,
) {
  const email =
    value?.trim();

  if (
    !email ||
    !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(
      email,
    )
  ) {
    throw new DocumentError(
      "El correo del destinatario no es válido.",
    );
  }

  return email;
}

function calculateAmountsFromTotal(
  totalAmount: unknown,
) {
  const normalizedTotal =
    Math.round(
      Number(totalAmount),
    );

  if (
    !Number.isFinite(
      normalizedTotal,
    ) ||
    normalizedTotal <= 0
  ) {
    throw new DocumentError(
      "El pago no tiene un monto total válido.",
    );
  }

  const netAmount =
    Math.round(
      normalizedTotal /
        1.19,
    );

  return {
    netAmount,
    taxAmount:
      normalizedTotal -
      netAmount,
    totalAmount:
      normalizedTotal,
  };
}

function getMoneyFromForm(formData: FormData, field: string, fallback: number) {
  const raw = getOptionalString(formData, field);
  const amount = raw ? Number(raw) : fallback;
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 9_999_999_999) {
    throw new DocumentError("Revisa los montos del documento. Usa pesos enteros.");
  }
  return amount;
}

function documentAmounts(formData: FormData, kind: "receipt" | "invoice", amount: unknown) {
  const calculated = calculateAmountsFromTotal(amount);
  const netAmount = getMoneyFromForm(formData, `${kind}NetAmount`, calculated.netAmount);
  const taxAmount = getMoneyFromForm(formData, `${kind}TaxAmount`, calculated.taxAmount);
  const totalAmount = getMoneyFromForm(formData, `${kind}TotalAmount`, calculated.totalAmount);
  if (totalAmount <= 0 || totalAmount !== netAmount + taxAmount) {
    throw new DocumentError("El neto y el IVA deben sumar el total indicado.");
  }
  return { netAmount, taxAmount, totalAmount };
}

function getDocumentIssueDate(formData: FormData) {
  const value = getOptionalString(formData, "invoiceIssueDate") ?? serviceDay(new Date());
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new DocumentError("La fecha de emisión de la factura no es válida.");
  }

  return date;
}

function getInvoiceFile(
  formData: FormData,
) {
  const value =
    formData.get(
      "invoiceFile",
    );

  if (
    !(value instanceof File)
  ) {
    throw new DocumentError(
      "Debes seleccionar la factura en formato PDF.",
    );
  }

  if (value.size <= 0) {
    throw new DocumentError(
      "El archivo PDF está vacío.",
    );
  }

  if (value.size > MAX_INVOICE_BYTES) {
    throw new DocumentError(
      "La factura no puede superar los 4 MB.",
    );
  }

  const normalizedName =
    value.name.toLowerCase();

  if (
    value.type !==
      "application/pdf" &&
    !normalizedName.endsWith(
      ".pdf",
    )
  ) {
    throw new DocumentError(
      "El archivo seleccionado debe ser un PDF.",
    );
  }

  return value;
}

function getPaymentsFromEmail() {
  return (
    process.env
      .PAYMENTS_SMTP_FROM_EMAIL
      ?.trim() ||
    process.env
      .PAYMENTS_SMTP_USER
      ?.trim() ||
    "pagos@vialoop.cl"
  );
}

function getInvoicesFromEmail() {
  return (
    process.env
      .BILLING_SMTP_FROM_EMAIL
      ?.trim() ||
    process.env
      .BILLING_SMTP_USER
      ?.trim() ||
    "facturacion@vialoop.cl"
  );
}

type PaymentDocument = "receipt" | "invoice";
type DocumentVersion = {
  updatedAt: Date;
  emailStatus: string;
  lastAttemptAt: Date | null;
};

function validateVersion(document: DocumentVersion | null, version: string) {
  if ((document?.updatedAt.toISOString() ?? "") !== version) {
    throw new DocumentError("El documento cambió. Consulta el estado actualizado antes de enviarlo.");
  }
  if (document?.emailStatus === "PENDING" && document.lastAttemptAt &&
      Date.now() - document.lastAttemptAt.getTime() < SALE_INVOICE_ATTEMPT_WINDOW) {
    throw new DocumentError("El envío está en curso. Espera la confirmación del servidor.");
  }
}

// Older rows predate the archive. For new sends preserve the exact balance
// and payment terms in the message history without duplicating the PDF.
async function lastMailSettings(tx: Prisma.TransactionClient, entityType: string, entityId: string) {
  const previous = await tx.activityLog.findFirst({
    where: { entityId, entityType },
    orderBy: { createdAt: "desc" },
    select: { metadata: true },
  });
  return previous?.metadata as { balanceAmount?: string; paymentCondition?: string } | null;
}

async function reserveDocument(
  paymentId: string,
  kind: PaymentDocument,
  version: string,
  formData: FormData,
) {
  const file = kind === "invoice" && !version ? getInvoiceFile(formData) : null;
  const bytes = file ? Buffer.from(await file.arrayBuffer()) : null;
  if (bytes && !bytes.subarray(0, 1024).includes("%PDF-")) {
    throw new DocumentError("El contenido del archivo no corresponde a una factura PDF.");
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      select: {
        clientId: true, description: true, paidAt: true, amount: true, method: true,
        status: true, notes: true, reference: true,
      },
    });
    if (!payment || payment.status !== "PAID" || payment.notes?.includes("[PRUEBA]")) {
      throw new DocumentError("El documento requiere un pago confirmado de este módulo.");
    }
    // Una versión existente permite reenviar los documentos históricos de Pagos.
    // validateVersion comprueba el documento original antes de actualizarlo.
    if (!version) {
      const links = await linkedSaleDocuments(tx, { paymentIds: [paymentId] });
      const sale = links.get(paymentId);
      if (sale) throw new DocumentError(`Gestiona los documentos de este abono en la venta N.º ${sale.number}.`);
    }
    const attempt = {
      emailStatus: "PENDING" as const,
      lastAttemptAt: new Date(),
      lastError: null,
      sendAttempts: { increment: 1 },
    };
    const clientId = payment.clientId;
    if (kind === "invoice") {
      const current = await tx.paymentInvoice.findUnique({
        where: { paymentId },
        select: { id: true, updatedAt: true, emailStatus: true, lastAttemptAt: true },
      });
      validateVersion(current, version);
      const recipientEmail = getValidEmail(getOptionalString(formData, "invoiceRecipientEmail"));
      if (current) {
        const settings = await lastMailSettings(tx, "PaymentInvoice", current.id);
        const invoice = await tx.paymentInvoice.update({
          where: { id: current.id },
          data: { ...attempt, recipientEmail },
        });
        return { kind, invoice, clientId, paymentCondition: settings?.paymentCondition || "Contado" };
      }
      if (!file || !bytes) throw new DocumentError("Selecciona la factura PDF.");
      const invoiceNumber = getRequiredFormString(formData, "invoiceNumber", "el número de factura");
      if (invoiceNumber.length > 80 || /[\r\n]/.test(invoiceNumber)) throw new DocumentError("Revisa el número de factura.");
      await checkInvoiceNumber(tx, invoiceNumber);
      const paymentCondition = getRequiredFormString(formData, "invoicePaymentCondition", "la condición de pago");
      const fields = {
        paymentId, invoiceNumber, recipientEmail,
        issueDate: getDocumentIssueDate(formData),
        recipientName: getRequiredFormString(formData, "invoiceRecipientName", "el nombre del destinatario"),
        serviceDescription: getRequiredFormString(formData, "invoiceServiceDescription", "el servicio facturado"),
        ...documentAmounts(formData, kind, payment.amount),
        fileName: file.name,
      };
      const { subject } = buildInvoiceEmail({ ...fields, paymentCondition });
      const invoice = await tx.paymentInvoice.create({
        data: { ...fields, ...attempt, sendAttempts: 1, subject, fileSize: file.size, fileData: bytes },
      });
      return { kind, invoice, clientId, paymentCondition };
    }

    const current = await tx.paymentReceipt.findUnique({ where: { paymentId } });
    validateVersion(current, version);
    if (current && formData.get("unchanged") === "on") {
      const settings = await lastMailSettings(tx, "PaymentReceipt", current.id);
      const receipt = await tx.paymentReceipt.update({ where: { id: current.id }, data: attempt });
      return { kind, receipt, clientId, balanceAmount: Number(settings?.balanceAmount ?? 0) };
    }

    const balanceAmount = getMoneyFromForm(formData, "receiptBalanceAmount", 0);
    const fields = {
      paymentId,
      recipientName: getRequiredFormString(formData, "receiptRecipientName", "el nombre del destinatario"),
      recipientEmail: getValidEmail(getOptionalString(formData, "receiptRecipientEmail")),
      serviceDescription: getRequiredFormString(formData, "receiptServiceDescription", "el servicio pagado"),
      projectReference: getOptionalString(formData, "receiptProjectReference"),
      coveragePeriod: getOptionalString(formData, "receiptCoveragePeriod"),
      paymentReference: getOptionalString(formData, "paymentReference"),
      paidAt: payment.paidAt ?? current?.paidAt ?? new Date(),
      paymentMethod: payment.method ?? current?.paymentMethod ?? "OTHER" as const,
      ...documentAmounts(formData, kind, payment.amount),
    };
    const number = current?.number ?? (await tx.counter.upsert({
      where: { key: "payment-receipt-number" },
      create: { key: "payment-receipt-number", nextValue: 300 },
      update: { nextValue: { increment: 1 } },
    })).nextValue;
    const { subject } = buildPaymentReceiptEmail({ ...fields, number, balanceAmount });
    const data = { ...fields, ...attempt, subject, number };
    const receipt = current
      ? await tx.paymentReceipt.update({ where: { id: current.id }, data })
      : await tx.paymentReceipt.create({ data: { ...data, sendAttempts: 1 } });
    return { kind, receipt, clientId, balanceAmount };
  });
}

export async function sendPaymentDocument(
  paymentId: string,
  kind: PaymentDocument,
  version: string,
  formData: FormData,
) {
  const user = await requireUser();
  if (kind !== "receipt" && kind !== "invoice") return { ok: false, message: "Documento inválido." };
  let reserved;
  try {
    reserved = await reserveDocument(paymentId, kind, version, formData);
  } catch (error) {
    if (error instanceof DocumentError || (error instanceof Error && error.message === "Ese número de factura ya está registrado.")) {
      return { ok: false, message: error.message };
    }
    return { ok: false, message: "No pudimos guardar el documento. Verifica sus datos y vuelve a intentarlo." };
  }

  const { clientId } = reserved;
  const document = reserved.kind === "invoice" ? reserved.invoice : reserved.receipt;
  const amounts = {
    netAmount: Number(document.netAmount),
    taxAmount: Number(document.taxAmount),
    totalAmount: Number(document.totalAmount),
  };
  const invoice = reserved.kind === "invoice" ? reserved.invoice : null;
  const email = reserved.kind === "invoice"
    ? buildInvoiceEmail({ ...reserved.invoice, ...amounts, paymentCondition: reserved.paymentCondition })
    : buildPaymentReceiptEmail({ ...reserved.receipt, ...amounts, balanceAmount: reserved.balanceAmount });
  const fromEmail = invoice ? getInvoicesFromEmail() : getPaymentsFromEmail();
  const delivery = await sendDocumentEmail({
    userId: user.id,
    clientId,
    entityType: invoice ? "PaymentInvoice" : "PaymentReceipt",
    entityId: document.id,
    metadata: reserved.kind === "invoice"
      ? { paymentId, paymentCondition: reserved.paymentCondition }
      : { paymentId, balanceAmount: String(reserved.balanceAmount) },
    mail: {
      mailAccount: invoice ? "billing" : "payments",
      to: document.recipientEmail, subject: email.subject, html: email.html, text: email.text,
      fromEmail, fromName: invoice ? "Facturación Vialoop" : "Pagos Vialoop", replyTo: fromEmail,
      attachments: invoice ? [{
        filename: invoice.fileName, content: invoice.fileData, contentType: invoice.mimeType,
      }] : undefined,
    },
  });
  const where = { id: document.id, updatedAt: document.updatedAt };
  try {
    const result = invoice
      ? await prisma.paymentInvoice.updateMany({ where, data: delivery })
      : await prisma.paymentReceipt.updateMany({ where, data: delivery });
    if (result.count !== 1) throw new Error("El registro cambió durante el envío.");
  } catch {
    return { ok: false, message: "El documento está guardado. Consulta el historial del cliente antes de repetir el envío." };
  } finally {
    revalidatePath("/pagos");
    revalidatePath("/ventas");
    revalidatePath("/hosting/correos");
    revalidatePath(`/clientes/${clientId}`);
  }
  return {
    ok: delivery.emailStatus === "SENT",
    message: delivery.lastError || `El servidor aceptó el correo para ${document.recipientEmail}.`,
  };
}

type PaymentSource = { id: string; clientId: string; subscriptionId: string | null; updatedAt: Date };

function refreshPayment(payment: PaymentSource) {
  for (const path of ["/", "/pagos", "/cotizaciones", "/ventas", "/cobros", "/renovaciones", "/suscripciones",
    `/clientes/${payment.clientId}`, `/clientes/${payment.clientId}/editar`]) {
    revalidatePath(path);
  }
  if (payment.subscriptionId) revalidatePath(`/suscripciones/${payment.subscriptionId}/editar`);
}

async function confirmationQuery(id?: string | null) {
  if (!id) return "";
  const status = await sendQueuedConfirmation(id);
  return `&correo=${status}&confirmacion=${encodeURIComponent(id)}`;
}

// Never wait for the provider with a sale, renewal or payment locked. A check
// from the list is informational; a manual transfer always checks again.
async function checkFlowOrders(payment: PaymentSource) {
  const orders = await prisma.flowOrder.findMany({
    where: { paymentId: payment.id, status: { in: ["PENDING", "ERROR"] } },
    select: { id: true, token: true },
  });
  const pending: string[] = [];
  for (const order of orders) {
    const result = order.token ? await synchronizeFlowPayment(order.token).catch(error => {
      if (error instanceof InvalidQuotationLink) redirect(`/pagos?resultado=vinculo-cotizacion&cobro=${payment.id}`);
      return null;
    }) : null;
    if (!result || result.paymentId !== payment.id) {
      revalidatePath("/pagos");
      redirect(`/pagos?resultado=flow-verificacion-fallida&cobro=${payment.id}`);
    }
    if (result.state === "paid") {
      const confirmation = await confirmationQuery(result.confirmationId);
      refreshPayment(payment);
      redirect(`/pagos?resultado=flow-pagado&cobro=${payment.id}${confirmation}`);
    }
    if (result.state === "pending") pending.push(order.id);
  }
  return pending;
}

export async function verifyPaymentFlow(paymentId: string, version: string) {
  await requireUser();
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.updatedAt.toISOString() !== version || payment.notes?.includes("[PRUEBA]") ||
      (payment.status !== "PENDING" && payment.status !== "OVERDUE")) {
    redirect("/pagos?resultado=cobro-modificado");
  }
  const pending = await checkFlowOrders(payment);
  refreshPayment(payment);
  redirect(`/pagos?resultado=${pending.length ? "flow-pendiente" : "flow-cerrado"}&cobro=${payment.id}`);
}

async function lockOpenPayment(tx: Prisma.TransactionClient, payment: PaymentSource, checked: string[]) {
  // Link creation takes this lock too. Reject any new order issued while
  // calling Flow, even when Payment.updatedAt did not change.
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment.id} FOR UPDATE`;
  return tx.payment.findFirst({
    where: {
      id: payment.id, updatedAt: payment.updatedAt, status: { in: ["PENDING", "OVERDUE"] },
      flowOrders: { none: { OR: [
        { status: { in: ["PAID", "ERROR"] } },
        { status: "PENDING", id: { notIn: checked } },
      ] } },
    },
    select: { id: true },
  });
}

export async function markPaymentAsPaid(
  paymentId: string,
  formData: FormData,
) {
  const user = await requireUser();
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      client: collectionFields.client,
      subscription: collectionFields.subscription,
      _count: collectionFields._count,
    },
  });
  const expectedVersion = getOptionalString(formData, "expectedVersion");
  if (!payment || (expectedVersion && expectedVersion !== payment.updatedAt.toISOString())) {
    redirect("/pagos?resultado=cobro-modificado");
  }

  if (
    payment.status === "PAID"
  ) {
    if (
      payment.reference?.startsWith("quotation:") &&
      !payment.notes?.includes("[PRUEBA]")
    ) {
      await prisma.$transaction((transaction) =>
        synchronizeQuotationPaymentToSale(transaction, {
          quotationId: payment.reference!.replace("quotation:", ""),
          paymentId: payment.id,
          paidAt: payment.paidAt ?? new Date(),
          amount: Number(payment.amount),
          method: (payment.method ?? "OTHER") as PaymentMethodValue,
        }),
      );
      revalidatePath("/cotizaciones");
      revalidatePath("/ventas");
    }

    if (
      payment.reference?.startsWith("renewal:") &&
      !payment.notes?.includes("[PRUEBA]")
    ) {
      await settleRenewal({
        renewalId: payment.reference.replace("renewal:", ""),
        settledAt: payment.paidAt ?? new Date(),
        source: "paid-payment",
        paymentId: payment.id,
        paymentClientId: payment.clientId,
        createNextRenewal: true,
      });
      revalidatePath("/");
      revalidatePath("/renovaciones");
      revalidatePath("/ventas");
      revalidatePath("/suscripciones");
      revalidatePath(`/clientes/${payment.clientId}`);
    }

    redirect(
      "/pagos?resultado=pagado",
    );
  }

  if (payment.status !== "PENDING" && payment.status !== "OVERDUE") {
    redirect("/pagos?resultado=cobro-modificado");
  }
  const paidAt = getPaymentDate(formData);
  if (!paidAt || serviceDay(paidAt) > serviceDay(new Date())) {
    redirect(`/pagos?resultado=fecha-invalida&cobro=${paymentId}`);
  }

  const paymentMethod =
    getPaymentMethod(
      formData,
    );

  const paidAmount = getPaymentAmount(formData, payment.amount);
  if (!paidAmount) redirect(`/pagos?resultado=monto-invalido&cobro=${paymentId}`);

  const externalReference =
    getOptionalString(
      formData,
      "paymentReference",
    );

  const additionalNotes =
    getOptionalString(
      formData,
      "paymentNotes",
    );

  const isTest = getBoolean(formData, "isTest") || Boolean(payment.notes?.includes("[PRUEBA]"));

  const createNextRenewal =
    getBoolean(
      formData,
      "createNextRenewal",
    );

  const paymentNotes =
    appendNote(
      payment.notes,
      [
        isTest
          ? "[PRUEBA] Registro utilizado para verificar el funcionamiento del portal."
          : "Pago real registrado en el portal.",
        `Fecha de pago: ${formatDate(
          paidAt,
        )}.`,
        `Medio de pago: ${getPaymentMethodLabel(
          paymentMethod,
        )}.`,
        externalReference
          ? `Referencia bancaria o número de operación: ${externalReference}.`
          : null,
        additionalNotes
          ? `Observaciones: ${additionalNotes}`
          : null,
      ]
        .filter(Boolean)
        .join("\n"),
    );

  const renewalId = payment.reference?.startsWith("renewal:") ? payment.reference.slice("renewal:".length) : null;
  if (!isTest && (payment.subscriptionId || renewalId || payment.reference?.startsWith("quotation:"))) {
    const review = await reviewOpenCharges([payment]);
    if (review.has(paymentId)) redirect(`/pagos?resultado=revisar-vigencia&cobro=${paymentId}`);
  }
  const wantsConfirmation = !isTest && getBoolean(formData, "sendConfirmation");
  const recipient = getOptionalString(formData, "confirmationRecipient") ?? "";
  const subject = getOptionalString(formData, "confirmationSubject") ?? "";
  const message = getOptionalString(formData, "confirmationMessage") ?? "";
  const custom = wantsConfirmation && formData.has("confirmationRecipient");
  if (custom && (!validConfirmationRecipient(recipient) || !subject || subject.length > 180 ||
      /[\r\n]/.test(subject) || !message || message.length > 3000)) {
    redirect(`/pagos?resultado=correo-invalido&cobro=${payment.id}`);
  }
  const confirmation = custom ? { recipient, subject, message } : wantsConfirmation ? "automatic" : undefined;
  const pendingFlow = isTest ? [] : await checkFlowOrders(payment);
  if (pendingFlow.length && (formData.get("confirmTransfer") !== "yes" || paymentMethod !== "BANK_TRANSFER")) {
    redirect(`/pagos?resultado=flow-pendiente&cobro=${payment.id}`);
  }
  const outcome = await prisma.$transaction(async (transaction) => {
    // A simulation must never consume the live charge, even if it has a Flow order.
    if (isTest && !payment.notes?.includes("[PRUEBA]")) {
      const testPayment = await transaction.payment.create({
        data: {
          clientId: payment.clientId, description: payment.description,
          dueDate: payment.dueDate, reference: `test:${payment.id}`,
          status: "PAID", amount: paidAmount, paidAt, method: paymentMethod, notes: paymentNotes,
        },
      });
      return { result: "pagado-prueba", testPaymentId: testPayment.id };
    }
    const quotation = isTest ? null : await lockQuotationPayment(transaction, payment);
    if (quotation?.balance) {
      const current = quotation.balance;
      const expected = getOptionalString(formData, "expectedBalance");
      if (!current.active || (expected && Number(expected) !== current.remaining) ||
          paidAmount > current.available || externalReference?.startsWith("payment:")) {
        return { result: "saldo-cotizacion" };
      }
      const open = await lockOpenPayment(transaction, payment, pendingFlow);
      if (!open) return { result: "cobro-modificado" };
      if (await duplicateOperation(transaction, current.saleId, paymentMethod, externalReference)) {
        return { result: "operacion-registrada" };
      }
      if (!payment.reference) {
        await transaction.payment.update({ where: { id: payment.id }, data: { reference: `quotation:${quotation.id}` } });
      }
      const posted = await transaction.salePayment.create({
        data: {
          saleId: current.saleId, amount: paidAmount, paidAt: new Date(serviceDay(paidAt)),
          method: paymentMethod, reference: externalReference, notes: additionalNotes,
        },
      });
      await updateQuotationFromSale(transaction, current.saleId);
      await transaction.activityLog.create({
        data: {
          userId: user.id, clientId: payment.clientId, entityType: "SalePayment",
          entityId: posted.id, action: "SALE_PAYMENT_REGISTERED",
          description: "Abono de cotización registrado desde Pagos y hosting.",
          metadata: { paymentId, saleId: current.saleId, amount: paidAmount, method: paymentMethod },
        },
      });
      return { result: paidAmount === current.remaining ? "pagado" : "abonado" };
    }
    // Only a linked sale has a ledger capable of tracking a partial payment.
    if (Number(payment.amount) > 0 && paidAmount !== Number(payment.amount)) {
      return { result: "monto-invalido" };
    }
    if (renewalId) {
      await lockRenewal(transaction, renewalId);
      const cycle = await transaction.renewal.findFirst({
        where: { id: renewalId, clientId: payment.clientId, status: { in: ["UPCOMING", "NOTIFIED", "EXPIRED"] } },
        select: { id: true, clientId: true, subscriptionId: true, dueDate: true, amount: true },
      });
      if (!cycle || (Number(cycle.amount) > 0 && Number(cycle.amount) !== paidAmount) ||
          await findPlanPeriodPayment(transaction, cycle, payment.id)) {
        return { result: "revisar-vigencia" };
      }
      const otherCharge = await transaction.payment.findFirst({
        where: {
          clientId: payment.clientId, reference: payment.reference,
          id: { not: payment.id },
          status: { notIn: ["REFUNDED", "CANCELLED"] },
          OR: [{ notes: null }, { notes: { not: { contains: "[PRUEBA]" } } }],
        },
        select: { id: true },
      });
      if (otherCharge) return { result: "cobro-modificado" };
    } else if (payment.subscriptionId && !isTest && !payment.reference?.startsWith("quotation:")) {
      await transaction.$queryRaw`SELECT id FROM "Subscription" WHERE id = ${payment.subscriptionId} FOR UPDATE`;
      const period = { clientId: payment.clientId, subscriptionId: payment.subscriptionId, dueDate: payment.dueDate };
      if (await findPlanPeriodPayment(transaction, period, payment.id)) return { result: "revisar-vigencia" };
    }

    const servicePayment = !isTest && !quotation && (renewalId || recurringKind(payment));
    const deposit = servicePayment
      ? await resolveSalePayment(transaction, payment.clientId, paidAmount, {
          salePaymentId: getOptionalString(formData, "salePaymentId") ?? undefined,
          salePaymentVersion: getOptionalString(formData, "salePaymentVersion") ?? undefined,
          separatePayment: formData.get("separatePayment") === "yes",
        })
      : null;
    const postedAt = deposit ? salePaymentDate(deposit) : paidAt;
    if (serviceDay(postedAt) > serviceDay(new Date())) return { result: "fecha-invalida" };
    if (pendingFlow.length && deposit && deposit.method !== "BANK_TRANSFER") return { result: "revisar-abono" };
    if (!isTest && !await lockOpenPayment(transaction, payment, pendingFlow)) return { result: "cobro-modificado" };
    const standalone = !isTest && !quotation && directPlanCharge(payment);
    const cycleId = standalone ? await resolvePlanCycle(transaction, payment, user.id) : renewalId;
    if (standalone && !cycleId) return { result: "revisar-vigencia" };
    const changed = await transaction.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: ["PENDING", "OVERDUE"] },
        reference: payment.reference,
        updatedAt: payment.updatedAt,
        flowOrders: { none: { status: "PAID" } },
      },
      data: {
        status: "PAID",
        reference: quotation ? `quotation:${quotation.id}` : cycleId ? `renewal:${cycleId}` : payment.reference,
        amount: paidAmount,
        paidAt: postedAt,
        method: deposit?.method ?? paymentMethod,
        notes: deposit
          ? appendNote(payment.notes, `Abono de Ventas vinculado el ${formatDate(postedAt)}. ${getPaymentMethodLabel(deposit.method)}.`)
          : paymentNotes,
      },
    });
    if (!changed.count) throw new InvalidRenewalPayment();
    if (isTest) return { result: "pagado-prueba" };
    if (pendingFlow.length) {
      await transaction.flowOrder.updateMany({
        where: { paymentId: payment.id, id: { in: pendingFlow }, status: "PENDING" },
        data: { status: "CANCELLED" },
      });
    }

    if (deposit) {
      await linkSalePayment(transaction, deposit, payment.id, payment.clientId, paidAmount);
    }

    if (quotation) {
      const result = await synchronizeQuotationPaymentToSale(transaction, {
        quotationId: quotation.id,
        paymentId: payment.id,
        paidAt,
        amount: paidAmount,
        method: paymentMethod,
      });
      if (!result.synchronized) throw new InvalidQuotationLink();
    }
    if (!cycleId) return { result: "pagado" };

    const settlement = await settleRenewalInTransaction(transaction, {
      renewalId: cycleId,
      source: "paid-payment",
      paymentId: payment.id,
      paymentClientId: payment.clientId,
      userId: user.id,
      paidAmount,
      settledAt: postedAt,
      createNextRenewal,
      confirmation,
    });
    if (settlement.state !== "reconciled") throw new InvalidRenewalPayment();
    return {
      result: !settlement.nextDueDate
        ? "pagado-sin-renovar"
        : settlement.nextRenewalCreated
          ? "pagado-renovacion-creada"
          : "pagado-renovacion-existente",
      confirmationId: settlement.confirmationId,
    };
  }).catch(error => {
    if (error instanceof InvalidQuotationLink) redirect(`/pagos?resultado=vinculo-cotizacion&cobro=${paymentId}`);
    if (error instanceof InvalidRenewalPayment) redirect(`/pagos?resultado=revisar-abono&cobro=${paymentId}`);
    throw error;
  });

  const delivery = await confirmationQuery(outcome.confirmationId);
  refreshPayment(payment);

  redirect(`/pagos?resultado=${outcome.result}&cobro=${outcome.testPaymentId ?? paymentId}${isTest ? "&filtro=pruebas" : ""}${delivery}`);
}

export async function cancelPayment(paymentId: string, version: string) {
  await requireUser();
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.updatedAt.toISOString() !== version ||
      (payment.status !== "PENDING" && payment.status !== "OVERDUE")) {
    redirect("/pagos?resultado=cobro-modificado");
  }

  const cancelled = await prisma.payment.updateMany({
    where: {
      id: payment.id,
      updatedAt: payment.updatedAt,
      flowOrders: { none: { status: "PAID" } },
      status: { in: ["PENDING", "OVERDUE"] },
    },
    data: {
      status:
        "CANCELLED",
      notes: appendNote(
        payment.notes,
        `Cobro cancelado manualmente el ${formatDate(
          new Date(),
        )}.`,
      ),
    },
  });

  if (!cancelled.count) redirect("/pagos?resultado=cobro-modificado");
  revalidatePath("/");
  revalidatePath("/pagos");
  revalidatePath(
    "/renovaciones",
  );
  revalidatePath(
    "/suscripciones",
  );
  revalidatePath(
    `/clientes/${payment.clientId}`,
  );

  if (
    payment.subscriptionId
  ) {
    revalidatePath(
      `/suscripciones/${payment.subscriptionId}/editar`,
    );
  }

  redirect(
    `/pagos?resultado=cancelado&cobro=${paymentId}`,
  );
}
