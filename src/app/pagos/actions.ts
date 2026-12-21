"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/mail";
import {
  buildInvoiceEmail,
  buildPaymentReceiptEmail,
} from "@/lib/payment-email-templates";
import { synchronizeQuotationPaymentToSale } from "@/lib/quotation-sales";
import { requireUser } from "@/lib/auth";
import { lockRenewal, settleRenewal, settleRenewalInTransaction } from "@/lib/renewal-lifecycle";
import { sendQueuedConfirmation } from "@/lib/renewal-confirmation-email";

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

function getPaymentDate(
  formData: FormData,
) {
  const value =
    getOptionalString(
      formData,
      "paidAt",
    );

  if (!value) {
    return new Date();
  }

  const date = new Date(
    `${value}T12:00:00`,
  );

  if (
    Number.isNaN(
      date.getTime(),
    )
  ) {
    throw new Error(
      "La fecha de pago ingresada no es válida.",
    );
  }

  return date;
}

function getPaymentAmount(
  formData: FormData,
  currentAmount: unknown,
) {
  const value =
    getOptionalString(
      formData,
      "paidAmount",
    );

  if (!value) {
    const currentValue =
      Number(currentAmount);

    if (
      !Number.isFinite(
        currentValue,
      ) ||
      currentValue <= 0
    ) {
      throw new Error(
        "El cobro no tiene un monto válido.",
      );
    }

    return Math.round(
      currentValue,
    );
  }

  /*
   * Los montos del portal se administran
   * como pesos chilenos sin decimales.
   *
   * Ejemplos válidos:
   * 69900
   * 69.900
   * $69.900
   */
  const normalizedValue =
    value.replace(
      /[^\d]/g,
      "",
    );

  const amount = Number(
    normalizedValue,
  );

  if (
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    throw new Error(
      "El monto recibido debe ser mayor que cero.",
    );
  }

  return Math.round(amount);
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

function getOptionalFormString(
  formData:
    | FormData
    | undefined,
  field: string,
) {
  if (!formData) {
    return null;
  }

  return getOptionalString(
    formData,
    field,
  );
}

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
    throw new Error(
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
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
      email,
    )
  ) {
    throw new Error(
      "El correo del destinatario no es válido.",
    );
  }

  return email;
}

function getErrorMessage(
  error: unknown,
) {
  const message =
    error instanceof Error
      ? error.message
      : "Ocurrió un error desconocido.";

  return message.slice(
    0,
    4000,
  );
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
    throw new Error(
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

function getMoneyFromForm(
  formData: FormData | undefined,
  field: string,
  fallback: number,
) {
  const value =
    getOptionalFormString(
      formData,
      field,
    );

  if (!value) {
    return fallback;
  }

  const amount = Number(
    value.replace(
      /[^\d]/g,
      "",
    ),
  );

  if (
    !Number.isFinite(amount) ||
    amount < 0
  ) {
    throw new Error(
      "Uno de los montos ingresados no es válido.",
    );
  }

  return Math.round(amount);
}

function getDocumentIssueDate(
  formData: FormData,
) {
  const value =
    getOptionalString(
      formData,
      "invoiceIssueDate",
    );

  if (!value) {
    return new Date();
  }

  const date = new Date(
    `${value}T12:00:00`,
  );

  if (
    Number.isNaN(
      date.getTime(),
    )
  ) {
    throw new Error(
      "La fecha de emisión de la factura no es válida.",
    );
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
    throw new Error(
      "Debes seleccionar la factura en formato PDF.",
    );
  }

  if (value.size <= 0) {
    throw new Error(
      "El archivo PDF está vacío.",
    );
  }

  const maximumFileSize =
    5 * 1024 * 1024;

  if (
    value.size >
    maximumFileSize
  ) {
    throw new Error(
      "La factura no puede superar los 5 MB.",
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
    throw new Error(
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

async function createOrGetPaymentReceipt(
  paymentId: string,
  formData?: FormData,
) {
  const payment =
    await prisma.payment.findUnique({
      where: {
        id: paymentId,
      },
      include: {
        client: true,
        subscription: {
          include: {
            project: true,
          },
        },
        receipt: true,
      },
    });

  if (!payment) {
    throw new Error(
      "El pago seleccionado no existe.",
    );
  }

  if (
    payment.status !== "PAID"
  ) {
    throw new Error(
      "El comprobante solo puede emitirse para un pago confirmado.",
    );
  }

  if (
    payment.receipt &&
    !formData
  ) {
    return payment.receipt;
  }

  const recipientName =
    getOptionalFormString(
      formData,
      "receiptRecipientName",
    ) ??
    payment.receipt
      ?.recipientName ??
    payment.client
      .mainContactName ??
    payment.client
      .businessName;

  const recipientEmail =
    getValidEmail(
      getOptionalFormString(
        formData,
        "receiptRecipientEmail",
      ) ??
        payment.receipt
          ?.recipientEmail ??
        payment.client.email,
    );

  const serviceDescription =
    getOptionalFormString(
      formData,
      "receiptServiceDescription",
    ) ??
    payment.receipt
      ?.serviceDescription ??
    payment.description;

  const projectReference =
    getOptionalFormString(
      formData,
      "receiptProjectReference",
    ) ??
    payment.receipt
      ?.projectReference ??
    payment.subscription
      ?.project?.domain ??
    payment.subscription
      ?.project?.name ??
    null;

  const coveragePeriod =
    getOptionalFormString(
      formData,
      "receiptCoveragePeriod",
    ) ??
    payment.receipt
      ?.coveragePeriod ??
    null;

  const paymentReference =
    getOptionalFormString(
      formData,
      "paymentReference",
    ) ??
    payment.receipt
      ?.paymentReference ??
    null;

  const paidAt =
    payment.paidAt ??
    new Date();

  const paymentMethod =
    (payment.method ??
      "OTHER") as PaymentMethodValue;

  const calculatedAmounts =
    calculateAmountsFromTotal(
      payment.amount,
    );

  const netAmount =
    getMoneyFromForm(
      formData,
      "receiptNetAmount",
      Number(
        payment.receipt
          ?.netAmount ??
          calculatedAmounts.netAmount,
      ),
    );

  const taxAmount =
    getMoneyFromForm(
      formData,
      "receiptTaxAmount",
      Number(
        payment.receipt
          ?.taxAmount ??
          calculatedAmounts.taxAmount,
      ),
    );

  const totalAmount =
    getMoneyFromForm(
      formData,
      "receiptTotalAmount",
      Number(
        payment.receipt
          ?.totalAmount ??
          calculatedAmounts.totalAmount,
      ),
    );

  const balanceAmount =
    getMoneyFromForm(
      formData,
      "receiptBalanceAmount",
      0,
    );

  if (payment.receipt) {
    const email =
      buildPaymentReceiptEmail({
        number:
          payment.receipt.number,
        recipientName,
        serviceDescription,
        projectReference,
        coveragePeriod,
        paidAt,
        paymentMethod,
        paymentReference,
        netAmount,
        taxAmount,
        totalAmount,
        balanceAmount,
      });

    return prisma.paymentReceipt.update(
      {
        where: {
          id:
            payment.receipt.id,
        },
        data: {
          recipientName,
          recipientEmail,
          serviceDescription,
          projectReference,
          coveragePeriod,
          paidAt,
          paymentMethod,
          paymentReference,
          netAmount,
          taxAmount,
          totalAmount,
          subject:
            email.subject,
        },
      },
    );
  }

  try {
    return await prisma.$transaction(
      async (
        transaction,
      ) => {
        const existingReceipt =
          await transaction.paymentReceipt.findUnique(
            {
              where: {
                paymentId:
                  payment.id,
              },
            },
          );

        if (
          existingReceipt
        ) {
          return existingReceipt;
        }

        /*
         * nextValue representa el número que
         * acaba de reservarse. El primer upsert
         * crea el contador directamente en 300;
         * los siguientes envíos lo incrementan.
         */
        const counter =
          await transaction.counter.upsert(
            {
              where: {
                key:
                  "payment-receipt-number",
              },
              create: {
                key:
                  "payment-receipt-number",
                nextValue: 300,
              },
              update: {
                nextValue: {
                  increment: 1,
                },
              },
            },
          );

        const email =
          buildPaymentReceiptEmail(
            {
              number:
                counter.nextValue,
              recipientName,
              serviceDescription,
              projectReference,
              coveragePeriod,
              paidAt,
              paymentMethod,
              paymentReference,
              netAmount,
              taxAmount,
              totalAmount,
              balanceAmount,
            },
          );

        return transaction.paymentReceipt.create(
          {
            data: {
              paymentId:
                payment.id,
              number:
                counter.nextValue,
              recipientName,
              recipientEmail,
              serviceDescription,
              projectReference,
              coveragePeriod,
              paidAt,
              paymentMethod,
              paymentReference,
              netAmount,
              taxAmount,
              totalAmount,
              subject:
                email.subject,
            },
          },
        );
      },
    );
  } catch (error) {
    /*
     * Si dos solicitudes intentan emitir el
     * mismo comprobante simultáneamente, la
     * restricción única evita duplicados. Se
     * recupera el comprobante ya creado y se
     * conserva su mismo correlativo.
     */
    const existingReceipt =
      await prisma.paymentReceipt.findUnique(
        {
          where: {
            paymentId:
              payment.id,
          },
        },
      );

    if (existingReceipt) {
      return existingReceipt;
    }

    throw error;
  }
}

async function deliverPaymentReceipt(
  receiptId: string,
  balanceAmount = 0,
) {
  const receipt =
    await prisma.paymentReceipt.findUnique(
      {
        where: {
          id: receiptId,
        },
      },
    );

  if (!receipt) {
    throw new Error(
      "El comprobante seleccionado no existe.",
    );
  }

  const attemptDate =
    new Date();

  await prisma.paymentReceipt.update(
    {
      where: {
        id: receipt.id,
      },
      data: {
        emailStatus:
          "PENDING",
        sendAttempts: {
          increment: 1,
        },
        lastAttemptAt:
          attemptDate,
        lastError: null,
      },
    },
  );

  const email =
    buildPaymentReceiptEmail({
      number: receipt.number,
      recipientName:
        receipt.recipientName,
      serviceDescription:
        receipt.serviceDescription,
      projectReference:
        receipt.projectReference,
      coveragePeriod:
        receipt.coveragePeriod,
      paidAt: receipt.paidAt,
      paymentMethod:
        receipt.paymentMethod as PaymentMethodValue,
      paymentReference:
        receipt.paymentReference,
      netAmount: Number(
        receipt.netAmount,
      ),
      taxAmount: Number(
        receipt.taxAmount,
      ),
      totalAmount: Number(
        receipt.totalAmount,
      ),
      balanceAmount,
    });

  try {
    const result =
      await sendEmail({
        mailAccount:
          "payments",
        to:
          receipt.recipientEmail,
        subject:
          receipt.subject,
        text: email.text,
        html: email.html,
        fromEmail:
          getPaymentsFromEmail(),
        fromName:
          "Pagos Vialoop",
        replyTo:
          getPaymentsFromEmail(),
      });

    await prisma.paymentReceipt.update(
      {
        where: {
          id: receipt.id,
        },
        data: {
          emailStatus:
            "SENT",
          sentAt: new Date(),
          messageId:
            result.messageId,
          lastError: null,
        },
      },
    );

    return {
      sent: true as const,
    };
  } catch (error) {
    await prisma.paymentReceipt.update(
      {
        where: {
          id: receipt.id,
        },
        data: {
          emailStatus:
            "FAILED",
          lastError:
            getErrorMessage(
              error,
            ),
        },
      },
    );

    throw error;
  }
}

async function createPaymentInvoice(
  paymentId: string,
  formData: FormData,
) {
  const payment =
    await prisma.payment.findUnique({
      where: {
        id: paymentId,
      },
      include: {
        client: true,
        invoice: true,
      },
    });

  if (!payment) {
    throw new Error(
      "El pago seleccionado no existe.",
    );
  }

  if (
    payment.status !== "PAID"
  ) {
    throw new Error(
      "La factura solo puede vincularse a un pago confirmado.",
    );
  }

  if (payment.invoice) {
    throw new Error(
      "Este pago ya tiene una factura vinculada. Utiliza la opción Reenviar factura.",
    );
  }

  const invoiceNumber =
    getRequiredFormString(
      formData,
      "invoiceNumber",
      "el número de la factura",
    );

  const issueDate =
    getDocumentIssueDate(
      formData,
    );

  const recipientName =
    getOptionalString(
      formData,
      "invoiceRecipientName",
    ) ??
    payment.client
      .mainContactName ??
    payment.client
      .businessName;

  const recipientEmail =
    getValidEmail(
      getOptionalString(
        formData,
        "invoiceRecipientEmail",
      ) ??
        payment.client.email,
    );

  const serviceDescription =
    getOptionalString(
      formData,
      "invoiceServiceDescription",
    ) ??
    payment.description;

  const paymentCondition =
    getOptionalString(
      formData,
      "invoicePaymentCondition",
    ) ??
    "Contado";

  const file =
    getInvoiceFile(
      formData,
    );

  const fileData =
    Buffer.from(
      await file.arrayBuffer(),
    );

  const calculatedAmounts =
    calculateAmountsFromTotal(
      payment.amount,
    );

  const netAmount =
    getMoneyFromForm(
      formData,
      "invoiceNetAmount",
      calculatedAmounts.netAmount,
    );

  const taxAmount =
    getMoneyFromForm(
      formData,
      "invoiceTaxAmount",
      calculatedAmounts.taxAmount,
    );

  const totalAmount =
    getMoneyFromForm(
      formData,
      "invoiceTotalAmount",
      calculatedAmounts.totalAmount,
    );

  const email =
    buildInvoiceEmail({
      invoiceNumber,
      recipientName,
      issueDate,
      serviceDescription,
      netAmount,
      taxAmount,
      totalAmount,
      paymentCondition,
      fileName:
        file.name,
    });

  return prisma.paymentInvoice.create(
    {
      data: {
        paymentId:
          payment.id,
        invoiceNumber,
        issueDate,
        recipientName,
        recipientEmail,
        serviceDescription,
        netAmount,
        taxAmount,
        totalAmount,
        fileName:
          file.name,
        mimeType:
          "application/pdf",
        fileSize:
          file.size,
        fileData,
        subject:
          email.subject,
      },
    },
  );
}

async function deliverPaymentInvoice(
  invoiceId: string,
  paymentCondition = "Contado",
) {
  const invoice =
    await prisma.paymentInvoice.findUnique(
      {
        where: {
          id: invoiceId,
        },
      },
    );

  if (!invoice) {
    throw new Error(
      "La factura seleccionada no existe.",
    );
  }

  const attemptDate =
    new Date();

  await prisma.paymentInvoice.update(
    {
      where: {
        id: invoice.id,
      },
      data: {
        emailStatus:
          "PENDING",
        sendAttempts: {
          increment: 1,
        },
        lastAttemptAt:
          attemptDate,
        lastError: null,
      },
    },
  );

  const email =
    buildInvoiceEmail({
      invoiceNumber:
        invoice.invoiceNumber,
      recipientName:
        invoice.recipientName,
      issueDate:
        invoice.issueDate,
      serviceDescription:
        invoice.serviceDescription,
      netAmount: Number(
        invoice.netAmount,
      ),
      taxAmount: Number(
        invoice.taxAmount,
      ),
      totalAmount: Number(
        invoice.totalAmount,
      ),
      paymentCondition,
      fileName:
        invoice.fileName,
    });

  try {
    const result =
      await sendEmail({
        mailAccount:
          "billing",
        to:
          invoice.recipientEmail,
        subject:
          invoice.subject,
        text: email.text,
        html: email.html,
        fromEmail:
          getInvoicesFromEmail(),
        fromName:
          "Facturación Vialoop",
        replyTo:
          getInvoicesFromEmail(),
        attachments: [
          {
            filename:
              invoice.fileName,
            content:
              invoice.fileData,
            contentType:
              invoice.mimeType,
          },
        ],
      });

    await prisma.paymentInvoice.update(
      {
        where: {
          id: invoice.id,
        },
        data: {
          emailStatus:
            "SENT",
          sentAt: new Date(),
          messageId:
            result.messageId,
          lastError: null,
        },
      },
    );

    return {
      sent: true as const,
    };
  } catch (error) {
    await prisma.paymentInvoice.update(
      {
        where: {
          id: invoice.id,
        },
        data: {
          emailStatus:
            "FAILED",
          lastError:
            getErrorMessage(
              error,
            ),
        },
      },
    );

    throw error;
  }
}

export async function markPaymentAsPaid(
  paymentId: string,
  formData: FormData,
) {
  const user = await requireUser();
  const payment =
    await prisma.payment.findUnique({
      where: {
        id: paymentId,
      },
    });

  if (!payment) {
    throw new Error(
      "El pago seleccionado no existe.",
    );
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

  if (
    payment.status ===
      "CANCELLED" ||
    payment.status ===
      "REFUNDED"
  ) {
    throw new Error(
      "No se puede registrar como pagado un cobro cancelado o reembolsado.",
    );
  }

  const paidAt =
    getPaymentDate(formData);

  const paymentMethod =
    getPaymentMethod(
      formData,
    );

  const paidAmount =
    getPaymentAmount(
      formData,
      payment.amount,
    );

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

  const isTest =
    getBoolean(
      formData,
      "isTest",
    );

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
  const outcome = await prisma.$transaction(async (transaction) => {
    if (renewalId) await lockRenewal(transaction, renewalId);
    const changed = await transaction.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: ["PENDING", "OVERDUE"] },
        reference: payment.reference,
        updatedAt: payment.updatedAt,
      },
      data: {
        status: "PAID",
        amount: paidAmount,
        paidAt,
        method: paymentMethod,
        notes: paymentNotes,
      },
    });
    if (!changed.count) return { result: "cobro-modificado" };
    if (isTest) return { result: "pagado-prueba" };

    if (payment.reference?.startsWith("quotation:")) {
      await synchronizeQuotationPaymentToSale(transaction, {
        quotationId: payment.reference.slice("quotation:".length),
        paymentId: payment.id,
        paidAt,
        amount: paidAmount,
        method: paymentMethod,
      });
    }
    if (!renewalId) return { result: "pagado" };

    const settlement = await settleRenewalInTransaction(transaction, {
      renewalId,
      source: "paid-payment",
      paymentId: payment.id,
      paymentClientId: payment.clientId,
      userId: user.id,
      paidAmount,
      settledAt: paidAt,
      createNextRenewal,
      confirmation: getBoolean(formData, "sendConfirmation") ? "automatic" : undefined,
    });
    if (settlement.state !== "reconciled") return { result: "pagado" };
    return {
      result: !settlement.nextDueDate
        ? "pagado-sin-renovar"
        : settlement.nextRenewalCreated
          ? "pagado-renovacion-creada"
          : "pagado-renovacion-existente",
      confirmationId: settlement.confirmationId,
    };
  });

  const delivery = outcome.confirmationId ? await sendQueuedConfirmation(outcome.confirmationId) : null;
  revalidatePath("/");
  revalidatePath("/pagos");
  revalidatePath("/cotizaciones");
  revalidatePath("/ventas");
  revalidatePath("/renovaciones");
  revalidatePath("/suscripciones");
  revalidatePath(`/clientes/${payment.clientId}`);
  revalidatePath(`/clientes/${payment.clientId}/editar`);
  if (payment.subscriptionId) {
    revalidatePath(`/suscripciones/${payment.subscriptionId}/editar`);
  }

  redirect(`/pagos?resultado=${outcome.result}${delivery ? "&correo=" + delivery : ""}`);
}

export async function cancelPayment(
  paymentId: string,
) {
  await requireUser();
  const payment =
    await prisma.payment.findUnique({
      where: {
        id: paymentId,
      },
    });

  if (!payment) {
    throw new Error(
      "El cobro seleccionado no existe.",
    );
  }

  if (
    payment.status !==
      "PENDING" &&
    payment.status !==
      "OVERDUE"
  ) {
    throw new Error(
      "Solo se pueden cancelar cobros pendientes o vencidos.",
    );
  }

  const cancelled = await prisma.payment.updateMany({
    where: {
      id: payment.id,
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
    "/pagos?resultado=cancelado",
  );
}

export async function sendPaymentReceipt(
  paymentId: string,
  formData: FormData,
) {
  await requireUser();
  let result:
    | "comprobante-enviado"
    | "comprobante-error";

  try {
    const receipt =
      await createOrGetPaymentReceipt(
        paymentId,
        formData,
      );

    await deliverPaymentReceipt(
      receipt.id,
      getMoneyFromForm(
        formData,
        "receiptBalanceAmount",
        0,
      ),
    );

    result =
      "comprobante-enviado";
  } catch {
    result =
      "comprobante-error";
  }

  revalidatePath("/pagos");

  redirect(
    `/pagos?resultado=${result}`,
  );
}

export async function resendPaymentReceipt(
  paymentId: string,
) {
  await requireUser();
  let result:
    | "comprobante-reenviado"
    | "comprobante-error";

  try {
    const receipt =
      await prisma.paymentReceipt.findUnique(
        {
          where: {
            paymentId,
          },
        },
      );

    if (!receipt) {
      throw new Error(
        "Este pago todavía no tiene un comprobante emitido.",
      );
    }

    await deliverPaymentReceipt(
      receipt.id,
    );

    result =
      "comprobante-reenviado";
  } catch {
    result =
      "comprobante-error";
  }

  revalidatePath("/pagos");

  redirect(
    `/pagos?resultado=${result}`,
  );
}

export async function uploadAndSendPaymentInvoice(
  paymentId: string,
  formData: FormData,
) {
  await requireUser();
  let result:
    | "factura-enviada"
    | "factura-guardada-envio-fallido"
    | "factura-error" =
    "factura-error";

  try {
    const invoice =
      await createPaymentInvoice(
        paymentId,
        formData,
      );

    try {
      await deliverPaymentInvoice(
        invoice.id,
        getOptionalString(
          formData,
          "invoicePaymentCondition",
        ) ?? "Contado",
      );

      result =
        "factura-enviada";
    } catch {
      /*
       * El PDF permanece guardado y el error
       * queda registrado para poder reenviar
       * sin cargar otra factura.
       */
      result =
        "factura-guardada-envio-fallido";
    }
  } catch {
    result =
      "factura-error";
  }

  revalidatePath("/pagos");

  redirect(
    `/pagos?resultado=${result}`,
  );
}

export async function resendPaymentInvoice(
  paymentId: string,
) {
  await requireUser();
  let result:
    | "factura-reenviada"
    | "factura-error";

  try {
    const invoice =
      await prisma.paymentInvoice.findUnique(
        {
          where: {
            paymentId,
          },
        },
      );

    if (!invoice) {
      throw new Error(
        "Este pago todavía no tiene una factura vinculada.",
      );
    }

    await deliverPaymentInvoice(
      invoice.id,
    );

    result =
      "factura-reenviada";
  } catch {
    result =
      "factura-error";
  }

  revalidatePath("/pagos");

  redirect(
    `/pagos?resultado=${result}`,
  );
}
