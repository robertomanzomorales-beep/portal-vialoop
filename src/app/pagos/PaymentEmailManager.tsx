"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MAX_INVOICE_BYTES } from "@/app/ventas/invoice-summary";
import { sendPaymentDocument } from "./actions";
import styles from "./pagos.module.css";

type EmailStatus =
  | "PENDING"
  | "SENT"
  | "FAILED";

type ReceiptData = {
  number: number;
  recipientName: string;
  recipientEmail: string;
  serviceDescription: string;
  projectReference:
    | string
    | null;
  coveragePeriod:
    | string
    | null;
  paymentReference:
    | string
    | null;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  version: string;
  emailStatus: EmailStatus;
  lastError:
    | string
    | null;
};

type InvoiceData = {
  invoiceNumber: string;
  version: string;
  recipientEmail: string;
  fileName: string;
  emailStatus: EmailStatus;
  lastError:
    | string
    | null;
};

type Props = {
  paymentId: string;
  existingOnly?: boolean;
  clientName: string;
  clientEmail:
    | string
    | null;
  description: string;
  amount: number;
  paidAt:
    | string
    | null;
  paymentMethod:
    | string
    | null;
  receipt:
    | ReceiptData
    | null;
  invoice:
    | InvoiceData
    | null;
};

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
}

function calculatedAmounts(
  total: number,
) {
  const net =
    Math.round(total / 1.19);

  return {
    net,
    tax: total - net,
  };
}

function Status({
  value,
}: {
  value: EmailStatus;
}) {
  return (
    <span
      className={`${styles.emailStatus} ${
        value === "SENT"
          ? styles.emailSent
          : value === "FAILED"
            ? styles.emailFailed
            : styles.emailPending
      }`}
    >
      {value === "SENT"
        ? "Enviado"
        : value === "FAILED"
          ? "Error de envío"
          : "Por confirmar"}
    </span>
  );
}

export default function PaymentEmailManager({
  paymentId,
  existingOnly = false,
  clientName,
  clientEmail,
  description,
  amount,
  paidAt,
  paymentMethod,
  receipt,
  invoice,
}: Props) {
  const defaults =
    calculatedAmounts(amount);

  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [documentType, setDocumentType] = useState<"invoice" | "receipt" | null>(null);
  const [sending, setSending] = useState<"invoice" | "receipt" | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const showInvoice = !existingOnly || Boolean(invoice);
  const showReceipt = !existingOnly || Boolean(receipt);

  async function submit(kind: "receipt" | "invoice", event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("invoiceFile");
    if (file instanceof File && file.size > MAX_INVOICE_BYTES) {
      setFeedback({ ok: false, message: "El PDF supera los 4 MB. Selecciona un archivo más pequeño." });
      return;
    }
    const document = kind === "invoice" ? invoice : receipt;
    if (document && document.emailStatus !== "FAILED" &&
        !window.confirm("Este documento ya registra un envío o un intento. ¿Quieres enviarlo nuevamente?")) return;
    setSending(kind);
    setFeedback(null);
    try {
      setFeedback(await sendPaymentDocument(paymentId, kind, document?.version ?? "", data));
    } catch {
      setFeedback({ ok: false, message: "Se interrumpió la respuesta. Verifica el estado antes de repetir el envío." });
      router.refresh();
    } finally {
      setSending(null);
    }
  }

  return (
    <>
      <button type="button" className={styles.emailManagerToggle} onClick={() => {
        setDocumentType(!showReceipt || (invoice && invoice.emailStatus !== "SENT") ? "invoice" : "receipt");
        dialog.current?.showModal();
      }}>{showReceipt && showInvoice ? "Comprobante y factura" : showReceipt ? "Ver comprobante" : "Ver factura"}</button>
      <dialog
        ref={dialog}
        aria-label={`Documentos de ${clientName}`}
        className={styles.emailManagerPanel}
        onCancel={(event) => { if (sending) event.preventDefault(); }}
        onClose={() => { setDocumentType(null); setFeedback(null); }}
      >
        {documentType && <>
        <div className={styles.mailHeader}>
          <strong>{clientName}</strong>
          <button className={styles.viewButton} type="button" disabled={Boolean(sending)} onClick={() => dialog.current?.close()}>Cerrar</button>
          {showReceipt && showInvoice && <div className={styles.documentChoices}>
            <button
              type="button"
              aria-pressed={documentType === "receipt"}
              disabled={Boolean(sending)}
              onClick={() => { setDocumentType("receipt"); setFeedback(null); dialog.current?.scrollTo(0, 0); }}
            >Comprobante</button>
            <button
              type="button"
              aria-pressed={documentType === "invoice"}
              disabled={Boolean(sending)}
              onClick={() => { setDocumentType("invoice"); setFeedback(null); dialog.current?.scrollTo(0, 0); }}
            >Factura</button>
          </div>}
          <div role="status">
            {sending && "Enviando correo…"}
            {feedback && <span className={feedback.ok ? styles.emailSent : styles.emailError}>{feedback.message}</span>}
          </div>
        </div>
        {showReceipt && <section hidden={documentType !== "receipt"} className={styles.emailCard}>
          <header
            className={
              styles.emailCardHeader
            }
          >
            <div>
              <span>
                pagos@vialoop.cl
              </span>
              <h3>
                Confirmación de pago
              </h3>
            </div>

            {receipt && (
              <Status
                value={
                  receipt.emailStatus
                }
              />
            )}
          </header>

          <form
            method="post"
            onSubmit={event => submit("receipt", event)}
            className={
              styles.emailForm
            }
          >
            <div
              className={
                styles.emailFormGrid
              }
            >
              <label>
                <span>
                  Nombre del cliente
                </span>
                <input
                  defaultValue={
                    receipt?.recipientName ??
                    clientName
                  }
                  name="receiptRecipientName"
                  required
                  type="text"
                />
              </label>

              <label>
                <span>
                  Correo del cliente
                </span>
                <input
                  defaultValue={
                    receipt?.recipientEmail ??
                    clientEmail ??
                    ""
                  }
                  name="receiptRecipientEmail"
                  required
                  type="email"
                />
              </label>

              <label
                className={
                  styles.emailFullWidth
                }
              >
                <span>
                  Servicio pagado
                </span>
                <input
                  defaultValue={
                    receipt?.serviceDescription ??
                    description
                  }
                  name="receiptServiceDescription"
                  required
                  type="text"
                />
              </label>

              <label>
                <span>
                  Dominio o proyecto
                </span>
                <input
                  defaultValue={
                    receipt?.projectReference ??
                    ""
                  }
                  name="receiptProjectReference"
                  placeholder="Ej. empresa.cl"
                  type="text"
                />
              </label>

              <label>
                <span>
                  Período del servicio
                </span>
                <input
                  defaultValue={
                    receipt?.coveragePeriod ??
                    ""
                  }
                  name="receiptCoveragePeriod"
                  placeholder="Ej. 29-07-2026 al 28-07-2027"
                  type="text"
                />
              </label>

              <label>
                <span>
                  Monto neto
                </span>
                <input
                  defaultValue={
                    receipt?.netAmount ??
                    defaults.net
                  }
                  min="0"
                  name="receiptNetAmount"
                  required
                  step="1"
                  type="number"
                />
              </label>

              <label>
                <span>IVA 19%</span>
                <input
                  defaultValue={
                    receipt?.taxAmount ??
                    defaults.tax
                  }
                  min="0"
                  name="receiptTaxAmount"
                  required
                  step="1"
                  type="number"
                />
              </label>

              <label>
                <span>
                  Total pagado
                </span>
                <input
                  defaultValue={
                    receipt?.totalAmount ??
                    amount
                  }
                  min="1"
                  name="receiptTotalAmount"
                  required
                  step="1"
                  type="number"
                />
              </label>

              <label>
                <span>
                  Saldo pendiente
                </span>
                <input
                  defaultValue={0}
                  min="0"
                  name="receiptBalanceAmount"
                  required
                  step="1"
                  type="number"
                />
              </label>

              <label>
                <span>
                  Fecha del pago
                </span>
                <input
                  defaultValue={
                    paidAt ?? today()
                  }
                  readOnly
                  name="paidAt"
                  required
                  type="date"
                />
              </label>

              <label>
                <span>
                  Medio de pago
                </span>
                <select
                  defaultValue={
                    paymentMethod ?? "OTHER"
                  }
                  disabled
                  name="paymentMethod"
                >
                  <option value="BANK_TRANSFER">
                    Transferencia bancaria
                  </option>
                  <option value="FLOW">
                    Flow
                  </option>
                  <option value="CREDIT_CARD">
                    Tarjeta de crédito
                  </option>
                  <option value="DEBIT_CARD">
                    Tarjeta de débito
                  </option>
                  <option value="CASH">
                    Efectivo
                  </option>
                  <option value="OTHER">
                    Otro
                  </option>
                </select>
              </label>

              <label
                className={
                  styles.emailFullWidth
                }
              >
                <span>
                  N.º de orden u operación
                </span>
                <input
                  defaultValue={
                    receipt?.paymentReference ??
                    ""
                  }
                  name="paymentReference"
                  placeholder="Ej. 175988973"
                  type="text"
                />
              </label>
            </div>

            {receipt?.lastError && (
              <p
                className={
                  styles.emailError
                }
              >
                {receipt.lastError}
              </p>
            )}

            <div
              className={
                styles.emailFormFooter
              }
            >
              <button className={styles.emailSubmitButton} disabled={Boolean(sending)} type="submit">
                {receipt
                  ? "Guardar y enviar nuevamente"
                  : "Crear y enviar recibo"}
              </button>
            </div>
          </form>

          {receipt && (
            <form method="post" onSubmit={event => submit("receipt", event)}>
              <input type="hidden" name="unchanged" value="on" />
              <button className={styles.emailSecondaryButton} disabled={Boolean(sending)} type="submit">
                Reenviar sin modificar
              </button>
            </form>
          )}
        </section>}

        {showInvoice && <section hidden={documentType !== "invoice"} className={styles.emailCard}>
          <header
            className={
              styles.emailCardHeader
            }
          >
            <div>
              <span>
                facturacion@vialoop.cl
              </span>
              <h3>
                Envío de factura
              </h3>
            </div>

            {invoice && (
              <Status
                value={
                  invoice.emailStatus
                }
              />
            )}
          </header>

          {invoice ? (
            <div
              className={
                styles.invoiceExisting
              }
            >
              <strong>
                Factura N.º{" "}
                {
                  invoice.invoiceNumber
                }
              </strong>
              <span>
                {invoice.fileName} ·{" "}
                {
                  invoice.recipientEmail
                }
              </span>

              {invoice.lastError && (
                <p
                  className={
                    styles.emailError
                  }
                >
                  {invoice.lastError}
                </p>
              )}

              <form className={styles.emailForm} method="post" onSubmit={event => submit("invoice", event)}>
                <div className={styles.emailFormGrid}>
                  <label>
                    <span>Correo de destino</span>
                    <input name="invoiceRecipientEmail" type="email" required defaultValue={invoice.recipientEmail} />
                  </label>
                </div>
                <button className={styles.emailSubmitButton} disabled={Boolean(sending)} type="submit">
                  Reenviar factura
                </button>
              </form>
            </div>
          ) : (
            <form
              method="post"
              onSubmit={event => submit("invoice", event)}
              className={
                styles.emailForm
              }
              encType="multipart/form-data"
            >
              <div
                className={
                  styles.emailFormGrid
                }
              >
                <label>
                  <span>
                    Número de factura
                  </span>
                  <input
                    maxLength={80}
                    name="invoiceNumber"
                    placeholder="Ej. 4"
                    required
                    type="text"
                  />
                </label>

                <label>
                  <span>
                    Fecha de emisión
                  </span>
                  <input
                    defaultValue={today()}
                    name="invoiceIssueDate"
                    required
                    type="date"
                  />
                </label>

                <label>
                  <span>
                    Nombre del cliente
                  </span>
                  <input
                    defaultValue={
                      clientName
                    }
                    name="invoiceRecipientName"
                    required
                    type="text"
                  />
                </label>

                <label>
                  <span>
                    Correo del cliente
                  </span>
                  <input
                    defaultValue={
                      clientEmail ??
                      ""
                    }
                    name="invoiceRecipientEmail"
                    required
                    type="email"
                  />
                </label>

                <label
                  className={
                    styles.emailFullWidth
                  }
                >
                  <span>
                    Servicio facturado
                  </span>
                  <input
                    defaultValue={
                      description
                    }
                    name="invoiceServiceDescription"
                    required
                    type="text"
                  />
                </label>

                <label>
                  <span>
                    Monto neto
                  </span>
                  <input
                    defaultValue={
                      defaults.net
                    }
                    min="0"
                    name="invoiceNetAmount"
                    required
                    step="1"
                    type="number"
                  />
                </label>

                <label>
                  <span>IVA 19%</span>
                  <input
                    defaultValue={
                      defaults.tax
                    }
                    min="0"
                    name="invoiceTaxAmount"
                    required
                    step="1"
                    type="number"
                  />
                </label>

                <label>
                  <span>Total</span>
                  <input
                    defaultValue={amount}
                    min="1"
                    name="invoiceTotalAmount"
                    required
                    step="1"
                    type="number"
                  />
                </label>

                <label>
                  <span>
                    Forma de pago
                  </span>
                  <input
                    defaultValue="Contado"
                    name="invoicePaymentCondition"
                    required
                    type="text"
                  />
                </label>

                <label
                  className={
                    styles.emailFullWidth
                  }
                >
                  <span>
                    Factura PDF · hasta 4 MB
                  </span>
                  <input
                    accept="application/pdf,.pdf"
                    className={
                      styles.documentFile
                    }
                    name="invoiceFile"
                    required
                    type="file"
                  />
                </label>
              </div>

              <div
                className={
                  styles.emailFormFooter
                }
              >
                <button className={styles.emailSubmitButton} disabled={Boolean(sending)} type="submit">
                  Adjuntar y enviar factura
                </button>
              </div>
            </form>
          )}
        </section>}
        </>}
      </dialog>
    </>
  );
}
