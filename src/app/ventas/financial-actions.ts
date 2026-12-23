"use server";

import { preventOverlappingFlow, updateQuotationFromSale } from "@/lib/quotation-sales";
import { serviceDay } from "@/lib/renewal-calendar";
import { salePaymentDate } from "@/lib/renewal-lifecycle";
import { duplicateOperation } from "@/lib/sale-payments";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { Prisma, type SalePaymentInvoice } from "@/generated/prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { refreshClientMail } from "@/lib/client-mail";
import { prisma } from "@/lib/prisma";
import { grossFromNet } from "@/lib/monthly-financials";
import { linkedSaleDocuments } from "@/app/pagos/linked-sales";
import { chargeBalances, balanceFields } from "../cobros/balance";
import { sendDocumentEmail } from "./document-email";
import { checkInvoiceNumber } from "./check-invoice-number";
import {
  buildInvoiceEmail,
  buildPaymentReceiptEmail,
} from "@/lib/payment-email-templates";
import {
  SALE_INVOICE_ATTEMPT_WINDOW,
  MAX_INVOICE_BYTES,
  saleInvoiceSummary,
  saleInvoiceSummarySelect,
  type SaleInvoiceSummary,
} from "./invoice-summary";

export type FinancialActionState = {
  ok: boolean;
  message: string;
};

export type SaleInvoiceActionState = FinancialActionState & {
  invoice?: SaleInvoiceSummary;
};

type PaymentMethodValue =
  | "BANK_TRANSFER"
  | "FLOW"
  | "CREDIT_CARD"
  | "DEBIT_CARD"
  | "CASH"
  | "OTHER";

const EMPTY_STATE: FinancialActionState = {
  ok: false,
  message: "",
};

function text(formData: FormData, field: string) {
  const value = formData.get(field);
  return typeof value === "string" ? value.trim() : "";
}

function optionalText(formData: FormData, field: string) {
  return text(formData, field) || null;
}

function validEmail(value: string) {
  if (value.length > 254 || !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(value)) {
    throw new Error("Ingresa un correo válido.");
  }

  return value;
}

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("La fecha ingresada no es válida.");
  }

  const date = new Date(`${value}T12:00:00.000Z`);

  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("La fecha ingresada no es válida.");
  }

  return date;
}

function parseMoney(value: string, allowZero = false) {
  const amount = Number(value.replace(/^\$\s*/, "").replace(/\.(?=\d{3}(\.|$))/g, ""));

  if (
    !Number.isSafeInteger(amount) || amount > 9_999_999_999 ||
    (allowZero ? amount < 0 : amount <= 0)
  ) {
    throw new Error("Ingresa un monto válido.");
  }

  return Math.round(amount);
}

function paymentMethod(value: string): PaymentMethodValue {
  const methods: PaymentMethodValue[] = [
    "BANK_TRANSFER",
    "FLOW",
    "CREDIT_CARD",
    "DEBIT_CARD",
    "CASH",
    "OTHER",
  ];

  return methods.includes(value as PaymentMethodValue)
    ? (value as PaymentMethodValue)
    : "BANK_TRANSFER";
}

function amountsFromTotal(totalAmount: number) {
  const netAmount = Math.round(totalAmount / 1.19);

  return {
    netAmount,
    taxAmount: totalAmount - netAmount,
    totalAmount,
  };
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.name.startsWith("PrismaClient")) {
    return "No se pudo confirmar la operación. Actualiza el historial antes de repetirla.";
  }
  return error instanceof Error
    ? error.message
    : "No fue posible completar la operación.";
}

function paymentsEmail() {
  return (
    process.env.PAYMENTS_SMTP_FROM_EMAIL?.trim() ||
    process.env.PAYMENTS_SMTP_USER?.trim() ||
    "pagos@vialoop.cl"
  );
}

function billingEmail() {
  return (
    process.env.BILLING_SMTP_FROM_EMAIL?.trim() ||
    process.env.BILLING_SMTP_USER?.trim() ||
    "facturacion@vialoop.cl"
  );
}

function invoiceFile(formData: FormData) {
  const value = formData.get("invoiceFile");

  if (!(value instanceof File) || value.size <= 0) {
    throw new Error("Selecciona la factura en formato PDF.");
  }

  if (
    value.type !== "application/pdf" &&
    !value.name.toLowerCase().endsWith(".pdf")
  ) {
    throw new Error("El archivo seleccionado debe ser un PDF.");
  }

  if (value.size > MAX_INVOICE_BYTES) {
    throw new Error("La factura no puede superar los 4 MB.");
  }

  return value;
}

async function saleBalance(tx: Prisma.TransactionClient, saleId: string) {
  await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} FOR UPDATE`;
  const sale = await tx.sale.findUnique({
    where: { id: saleId },
    select: {
      id: true,
      clientId: true,
      ...balanceFields,
    },
  });

  if (!sale) {
    throw new Error("La venta seleccionada ya no existe.");
  }

  const { remaining, available } = chargeBalances(sale);
  return { sale, balance: remaining, available };
}

export async function registerSalePayment(
  saleId: string,
  _previousState: FinancialActionState = EMPTY_STATE,
  formData: FormData,
): Promise<FinancialActionState> {
  void _previousState;

  try {
    const amount = parseMoney(text(formData, "amount"));
    const paidAt = parseDate(text(formData, "paidAt"));
    if (serviceDay(paidAt) > serviceDay(new Date())) {
      throw new Error("La fecha del pago debe ser hoy o anterior.");
    }
    const method = paymentMethod(text(formData, "method"));
    const reference = optionalText(formData, "reference");
    const notes = optionalText(formData, "notes");
    if (reference?.startsWith("payment:")) {
      throw new Error("La referencia payment: está reservada para pagos vinculados por el sistema.");
    }
    const user = await getCurrentUser();
    if (!user) throw new Error("Vuelve a iniciar sesión para registrar el pago.");

    const clientId = await prisma.$transaction(async (tx) => {
      const { sale, balance, available } = await saleBalance(tx, saleId);
      if (sale.status !== "ACTIVE") {
        throw new Error("No se pueden registrar pagos en una venta anulada.");
      }
      if (balance <= 0) throw new Error("La venta ya se encuentra pagada.");
      const expectedBalance = text(formData, "expectedBalance");
      if (expectedBalance && Number(expectedBalance) !== balance) {
        throw new Error("El saldo cambió. Actualiza los pagos de esta venta antes de registrar otro abono.");
      }
      if (amount > balance) {
        throw new Error(`El abono supera el saldo pendiente de $${balance.toLocaleString("es-CL")}.`);
      }
      if (amount > available) {
        throw new Error("Parte del saldo tiene cobros abiertos. Confirma el abono en Cobros para evitar duplicarlo.");
      }

      await preventOverlappingFlow(tx, saleId);
      if (await duplicateOperation(tx, saleId, method, reference)) {
        throw new Error("Esta operación ya figura en los pagos de la venta. Revisa el número de operación.");
      }
      const payment = await tx.salePayment.create({
        data: { saleId, amount, paidAt, method, reference, notes },
      });
      await tx.activityLog.create({
        data: {
          userId: user.id,
          clientId: sale.clientId,
          action: "SALE_PAYMENT_REGISTERED",
          entityType: "SalePayment",
          entityId: payment.id,
          description: "Se registró un abono manual asociado a una venta.",
          metadata: { saleId, amount, method, reference },
        },
      });
      await updateQuotationFromSale(tx, saleId);
      return sale.clientId;
    });
    revalidatePath("/pagos");
    revalidatePath("/cotizaciones");
    revalidatePath(`/clientes/${clientId}`);

    revalidatePath("/");
    revalidatePath("/ventas");
    revalidatePath("/cobros");

    return {
      ok: true,
      message: "Pago registrado correctamente.",
    };
  } catch (error) {
    return {
      ok: false,
      message: errorMessage(error),
    };
  }
}

async function claimReceipt(
  tx: Prisma.TransactionClient,
  salePaymentId: string,
  formData: FormData,
) {
  await tx.$queryRaw`SELECT id FROM "SalePayment" WHERE id = ${salePaymentId} FOR UPDATE`;
  const payment = await tx.salePayment.findUnique({
    where: { id: salePaymentId },
    include: {
      receipt: true,
      sale: {
        include: {
          client: true,
          payments: {
            select: { amount: true },
          },
        },
      },
    },
  });

  if (!payment) {
    throw new Error("El pago seleccionado ya no existe.");
  }

  if (payment.sale.status !== "ACTIVE") throw new Error("No se puede enviar un recibo de una venta anulada.");
  const receipt = payment.receipt;
  if (!receipt && payment.reference?.startsWith("payment:")) {
    const links = await linkedSaleDocuments(tx, { salePaymentIds: [salePaymentId] });
    if (links.get(salePaymentId)?.paymentReceipt != null) {
      throw new Error("El comprobante ya está guardado en Pagos. Abre el pago vinculado para reenviarlo.");
    }
  }
  if (receipt?.emailStatus === "PENDING" && receipt.lastAttemptAt &&
    Date.now() - receipt.lastAttemptAt.getTime() < SALE_INVOICE_ATTEMPT_WINDOW) {
    throw new Error("El recibo ya se está enviando.");
  }
  if ((receipt?.sendAttempts ?? 0) !== Number(text(formData, "sendAttempts"))) {
    throw new Error("El estado del recibo cambió. Revisa su último envío antes de repetirlo.");
  }

  const recipientName =
    text(formData, "recipientName") ||
    payment.sale.client.mainContactName ||
    payment.sale.client.businessName;
  const recipientEmail = validEmail(
    text(formData, "recipientEmail") ||
      payment.sale.client.email ||
      "",
  );
  const serviceDescription =
    text(formData, "serviceDescription") || payment.sale.service;
  const projectReference = optionalText(formData, "projectReference");
  const reference = optionalText(formData, "paymentReference") || payment.reference;
  const paymentReference = reference?.startsWith("payment:") ? null : reference;
  const totals = amountsFromTotal(Number(payment.amount));
  const netAmount = text(formData, "netAmount")
    ? parseMoney(text(formData, "netAmount"), true)
    : totals.netAmount;
  const taxAmount = text(formData, "taxAmount")
    ? parseMoney(text(formData, "taxAmount"), true)
    : totals.taxAmount;
  const totalAmount = text(formData, "totalAmount")
    ? parseMoney(text(formData, "totalAmount"))
    : totals.totalAmount;
  const totalSale = grossFromNet(Number(payment.sale.netAmount));
  const totalPaid = payment.sale.payments.reduce(
    (sum, item) => sum + Number(item.amount),
    0,
  );
  const balanceAmount = Math.max(totalSale - totalPaid, 0);

  if (totalAmount !== Number(payment.amount) || netAmount + taxAmount !== totalAmount) {
    throw new Error("El neto más el IVA deben coincidir con el total pagado y con el abono registrado.");
  }

  const number = receipt?.number ?? (await tx.counter.upsert({
    where: { key: "payment-receipt-number" },
    create: { key: "payment-receipt-number", nextValue: 300 },
    update: { nextValue: { increment: 1 } },
  })).nextValue;
  const details = {
    recipientName, recipientEmail, serviceDescription, projectReference,
    paidAt: salePaymentDate(payment), paymentMethod: payment.method, paymentReference,
    netAmount, taxAmount, totalAmount, balanceAmount,
  };
  const email = buildPaymentReceiptEmail({ ...details, number, coveragePeriod: null });
  const data = {
    ...details,
    subject: email.subject,
    emailStatus: "PENDING" as const,
    sendAttempts: (receipt?.sendAttempts ?? 0) + 1,
    lastAttemptAt: new Date(),
    lastError: null,
  };
  const document = receipt
    ? await tx.salePaymentReceipt.update({ where: { id: receipt.id }, data })
    : await tx.salePaymentReceipt.create({ data: { ...data, salePaymentId, number } });
  return { document, email, clientId: payment.sale.clientId, saleId: payment.saleId };
}

export async function sendSalePaymentReceipt(
  salePaymentId: string,
  _previousState: FinancialActionState = EMPTY_STATE,
  formData: FormData,
): Promise<FinancialActionState> {
  void _previousState;
  try {
    const user = await getCurrentUser();
    if (!user) throw new Error("Vuelve a iniciar sesión para enviar un recibo.");
    const { document, email, clientId, saleId } = await prisma.$transaction(
      (tx) => claimReceipt(tx, salePaymentId, formData),
    );
    const delivery = await sendDocumentEmail({
      userId: user.id, clientId, entityType: "SalePaymentReceipt", entityId: document.id,
      metadata: { saleId, salePaymentId },
      mail: {
        ...email,
        mailAccount: "payments",
        to: document.recipientEmail,
        fromEmail: paymentsEmail(),
        fromName: "Pagos Vialoop",
        replyTo: paymentsEmail(),
      },
    });
    refreshClientMail(clientId);
    await prisma.salePaymentReceipt.update({
      where: { id: document.id, sendAttempts: document.sendAttempts },
      data: delivery,
    });
    return {
      ok: delivery.emailStatus === "SENT",
      message: delivery.lastError ?? `Recibo N.º ${String(document.number).padStart(4, "0")} enviado a ${document.recipientEmail}.`,
    };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  } finally {
    revalidatePath("/ventas");
    revalidatePath("/pagos");
  }
}

async function verifyInvoiceAccess() {
  const user = await getCurrentUser();
  if (!user) {
    throw new Error("Vuelve a iniciar sesión para gestionar la factura.");
  }
  return user;
}

function invoiceErrorMessage(error: unknown) {
  if (error instanceof Error && error.name.startsWith("PrismaClient")) {
    console.error("Consulta de factura interrumpida", {
      code: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : error.name,
    });
    return "La base de datos no respondió. Consulta el estado de la factura antes de volver a enviarla.";
  }

  return errorMessage(error);
}

function findInvoiceSummary(salePaymentId: string) {
  return prisma.salePaymentInvoice.findUnique({
    where: { salePaymentId },
    select: saleInvoiceSummarySelect,
  });
}

async function createInvoice(salePaymentId: string, formData: FormData) {
  const invoiceNumber = text(formData, "invoiceNumber");
  if (!invoiceNumber || invoiceNumber.length > 80 || /[\r\n]/.test(invoiceNumber)) {
    throw new Error("Ingresa el número de la factura.");
  }

  const payment = await prisma.salePayment.findUnique({
    where: { id: salePaymentId },
    include: {
      invoice: { select: saleInvoiceSummarySelect },
      sale: {
        include: {
          client: true,
        },
      },
    },
  });

  if (!payment) {
    throw new Error("El pago seleccionado ya no existe.");
  }

  if (payment.sale.status !== "ACTIVE") throw new Error("No se puede facturar una venta anulada.");
  if (payment.invoice) {
    return {
      ok: false,
      message: "Este pago ya tiene una factura. Revisa el documento guardado antes de enviarlo.",
      invoice: saleInvoiceSummary(payment.invoice),
    };
  }

  const file = invoiceFile(formData);
  const fileData = Buffer.from(await file.arrayBuffer());
  if (!fileData.subarray(0, 1024).includes("%PDF-")) {
    throw new Error("El archivo adjunto no contiene una factura en formato PDF.");
  }
  const issueDate = parseDate(text(formData, "issueDate"));
  const recipientName =
    text(formData, "recipientName") ||
    payment.sale.client.mainContactName ||
    payment.sale.client.businessName;
  const recipientEmail = validEmail(
    text(formData, "recipientEmail") ||
      payment.sale.client.email ||
      "",
  );
  const serviceDescription =
    text(formData, "serviceDescription") || payment.sale.service;
  const paymentCondition =
    text(formData, "paymentCondition") || "Contado";
  const defaults = amountsFromTotal(Number(payment.amount));
  const netAmount = text(formData, "netAmount")
    ? parseMoney(text(formData, "netAmount"), true)
    : defaults.netAmount;
  const taxAmount = text(formData, "taxAmount")
    ? parseMoney(text(formData, "taxAmount"), true)
    : defaults.taxAmount;
  const totalAmount = text(formData, "totalAmount")
    ? parseMoney(text(formData, "totalAmount"))
    : defaults.totalAmount;
  if (netAmount + taxAmount !== totalAmount) {
    throw new Error("El neto más el IVA deben coincidir con el total de la factura.");
  }
  const email = buildInvoiceEmail({
    invoiceNumber,
    recipientName,
    issueDate,
    serviceDescription,
    netAmount,
    taxAmount,
    totalAmount,
    paymentCondition,
    fileName: file.name,
  });

  const invoice = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "SalePayment" WHERE id = ${salePaymentId} FOR UPDATE`;
    const links = await linkedSaleDocuments(tx, { salePaymentIds: [salePaymentId] });
    if (links.get(salePaymentId)?.paymentInvoice) {
      throw new Error("La factura ya está guardada en Pagos. Abre el pago vinculado para reenviarla.");
    }
    await checkInvoiceNumber(tx, invoiceNumber);
    return tx.salePaymentInvoice.create({
      select: saleInvoiceSummarySelect,
      data: {
        salePaymentId, invoiceNumber, issueDate, recipientName, recipientEmail,
        serviceDescription, netAmount, taxAmount, totalAmount, paymentCondition,
        fileName: file.name,
        mimeType: "application/pdf",
        fileSize: file.size,
        fileData,
        subject: email.subject,
      },
    });
  });
  return { ok: true, message: `Factura ${invoice.invoiceNumber} guardada.`, invoice: saleInvoiceSummary(invoice) };
}

export async function saveSalePaymentInvoice(
  salePaymentId: string,
  formData: FormData,
): Promise<SaleInvoiceActionState> {
  try {
    await verifyInvoiceAccess();
    return await createInvoice(salePaymentId, formData);
  } catch (error) {
    return { ok: false, message: invoiceErrorMessage(error) };
  }
}

export async function getSalePaymentInvoiceStatus(salePaymentId: string): Promise<SaleInvoiceActionState> {
  try {
    await verifyInvoiceAccess();
    const invoice = await findInvoiceSummary(salePaymentId);
    if (!invoice) return { ok: false, message: "Este pago aún no registra una factura." };
    const sent = invoice.emailStatus === "SENT";
    return {
      ok: sent,
      message: sent ? `Factura ${invoice.invoiceNumber} enviada a ${invoice.recipientEmail}.` : invoice.lastError ?? "",
      invoice: saleInvoiceSummary(invoice),
    };
  } catch (error) {
    return { ok: false, message: invoiceErrorMessage(error) };
  }
}

async function deliverInvoice(
  invoice: SalePaymentInvoice,
  userId: string,
  saleId: string,
  clientId: string,
) {
  const email = buildInvoiceEmail({
    invoiceNumber: invoice.invoiceNumber,
    recipientName: invoice.recipientName,
    issueDate: invoice.issueDate,
    serviceDescription: invoice.serviceDescription,
    netAmount: Number(invoice.netAmount),
    taxAmount: Number(invoice.taxAmount),
    totalAmount: Number(invoice.totalAmount),
    paymentCondition: invoice.paymentCondition || "Contado",
    fileName: invoice.fileName,
  });
  const delivery = await sendDocumentEmail({
    userId, clientId, entityType: "SalePaymentInvoice", entityId: invoice.id,
    metadata: { saleId, salePaymentId: invoice.salePaymentId },
    mail: {
      ...email,
      mailAccount: "billing",
      to: invoice.recipientEmail,
      subject: invoice.subject,
      fromEmail: billingEmail(),
      fromName: "Facturación Vialoop",
      replyTo: billingEmail(),
      attachments: [{ filename: invoice.fileName, content: invoice.fileData, contentType: invoice.mimeType }],
    },
  });
  try {
    await prisma.salePaymentInvoice.update({
      where: { id: invoice.id, sendAttempts: invoice.sendAttempts },
      select: { id: true },
      data: delivery,
    });
  } catch (error) {
    invoiceErrorMessage(error);
  } finally {
    refreshClientMail(clientId);
    revalidatePath("/pagos");
  }
}

export async function sendSalePaymentInvoice(
  salePaymentId: string,
  confirmRepeat = false,
  recipient?: string,
  expectedAttempts?: number,
): Promise<SaleInvoiceActionState> {
  try {
    const user = await verifyInvoiceAccess();
    const invoice = await prisma.salePaymentInvoice.findUnique({
      where: { salePaymentId },
      select: {
        ...saleInvoiceSummarySelect,
        salePayment: { select: { saleId: true, sale: { select: { clientId: true, status: true } } } },
      },
    });
    if (!invoice) return { ok: false, message: "Este pago todavía no tiene una factura vinculada." };
    const { salePayment, ...summary } = invoice;
    if (salePayment.sale.status !== "ACTIVE") throw new Error("No se puede enviar una factura de una venta anulada.");
    const pendingAttempt = invoice.emailStatus === "PENDING" && invoice.lastAttemptAt;
    if (pendingAttempt && Date.now() - pendingAttempt.getTime() < SALE_INVOICE_ATTEMPT_WINDOW) {
      return { ok: false, message: "Esta factura ya se está enviando.", invoice: saleInvoiceSummary(summary) };
    }
    if ((expectedAttempts !== undefined && expectedAttempts !== invoice.sendAttempts) ||
      (confirmRepeat !== true && (invoice.emailStatus === "SENT" || pendingAttempt))) {
      return {
        ok: false, message: "Revisa el último envío antes de repetirlo.", invoice: saleInvoiceSummary(summary),
      };
    }
    const recipientEmail = validEmail(recipient?.trim() ?? invoice.recipientEmail);
    const claimed = await prisma.salePaymentInvoice.update({
      where: { salePaymentId, sendAttempts: invoice.sendAttempts, emailStatus: invoice.emailStatus },
      data: {
        recipientEmail, emailStatus: "PENDING", sendAttempts: { increment: 1 },
        lastAttemptAt: new Date(), lastError: null,
      },
    });
    after(() => deliverInvoice(claimed, user.id, salePayment.saleId, salePayment.sale.clientId));
    return { ok: true, message: "", invoice: saleInvoiceSummary(claimed) };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return getSalePaymentInvoiceStatus(salePaymentId);
    }
    return { ok: false, message: invoiceErrorMessage(error) };
  }
}
