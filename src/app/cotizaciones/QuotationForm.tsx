"use client";

import Image from "next/image";
import Link from "next/link";
import {
  useActionState,
  useMemo,
  useState,
} from "react";
import {
  createAndSendQuotation,
  type QuotationActionState,
} from "./actions";
import type { QuotationMetadata } from "@/lib/quotation";
import styles from "./cotizaciones.module.css";

type ClientOption = {
  id: string;
  name: string;
  contactName: string;
  email: string;
};

type EditableItem = {
  id: number;
  description: string;
  detail: string;
  quantity: string;
  unitPrice: string;
};

export type QuotationFormInitialValue = {
  id: string;
  mode: "EDIT" | "DUPLICATE";
  metadata: QuotationMetadata;
};

const initialState: QuotationActionState = {
  ok: false,
  message: "",
};

function currency(value: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(value);
}

export default function QuotationForm({
  clients,
  defaultClientId,
  initialValue,
}: {
  clients: ClientOption[];
  defaultClientId?: string;
  initialValue?: QuotationFormInitialValue;
}) {
  const initialQuotation = initialValue?.metadata;
  const defaultClient = clients.find(
    (client) => client.id === defaultClientId,
  );
  const [
    state,
    formAction,
    pending,
  ] = useActionState(
    createAndSendQuotation,
    initialState,
  );

  const editQuotationId =
    !state.ok && state.quotationId
      ? state.quotationId
      : initialValue?.mode === "EDIT"
        ? initialValue.id
        : "";
  const deliveryUnconfirmed = state.deliveryUnconfirmed ??
    (initialQuotation?.emailStatus === "PENDING" && Boolean(initialQuotation.lastError));

  const [clientId, setClientId] =
    useState(initialQuotation?.clientId ?? defaultClient?.id ?? "");
  const [contactName, setContactName] =
    useState(initialQuotation?.contactName ?? defaultClient?.contactName ?? "");
  const [recipientEmail, setRecipientEmail] =
    useState(initialQuotation?.recipientEmail ?? defaultClient?.email ?? "");
  const [referenceName, setReferenceName] =
    useState(initialQuotation?.referenceName ?? initialQuotation?.projectName ?? "");
  const [projectName, setProjectName] =
    useState(initialQuotation?.projectName ?? "");
  const [sender, setSender] =
    useState(initialQuotation?.senderEmail === "rmanzo@vialoop.cl" ? "roberto" : "doris");
  const [validDays, setValidDays] = useState(() => {
    if (!initialQuotation?.issuedAt || !initialQuotation.validUntil) return "15";
    const issuedAt = Date.parse(`${initialQuotation.issuedAt}T12:00:00Z`);
    const validUntil = Date.parse(`${initialQuotation.validUntil}T12:00:00Z`);
    const duration = (validUntil - issuedAt) / 86_400_000;
    return Number.isFinite(duration) ? String(Math.max(1, Math.round(duration))) : "15";
  });
  const [paymentOption, setPaymentOption] =
    useState<string>(initialQuotation?.paymentOption ?? "TRANSFER");
  const [notes, setNotes] = useState(initialQuotation?.notes ?? "");
  const [nextItemId, setNextItemId] =
    useState((initialQuotation?.items.length ?? 1) + 1);
  const [items, setItems] =
    useState<EditableItem[]>(() =>
      initialQuotation?.items.length
        ? initialQuotation.items.map((item, index) => ({
            id: index + 1,
            description: item.description,
            detail: item.detail,
            quantity: String(item.quantity),
            unitPrice: String(item.unitPrice),
          }))
        : [
            {
              id: 1,
              description: "",
              detail: "",
              quantity: "1",
              unitPrice: "",
            },
          ],
    );

  const totals = useMemo(() => {
    const net = items.reduce(
      (sum, item) =>
        sum +
        Math.max(
          0,
          Number(item.quantity) || 0,
        ) *
          Math.max(
            0,
            Number(item.unitPrice) || 0,
          ),
      0,
    );

    const tax = Math.round(net * 0.19);

    return {
      net,
      tax,
      total: net + tax,
    };
  }, [items]);

  const serializedItems = useMemo(
    () =>
      JSON.stringify(
        items.map((item) => ({
          description: item.description,
          detail: item.detail,
          quantity: Number(item.quantity),
          unitPrice: Number(item.unitPrice),
        })),
      ),
    [items],
  );

  const updateItem = (
    id: number,
    field:
      | "description"
      | "detail"
      | "quantity"
      | "unitPrice",
    value: string,
  ) => {
    setItems((current) =>
      current.map((item) =>
        item.id === id
          ? {
              ...item,
              [field]: value,
            }
          : item,
      ),
    );
  };

  const addItem = () => {
    setItems((current) => [
      ...current,
      {
        id: nextItemId,
        description: "",
        detail: "",
        quantity: "1",
        unitPrice: "",
      },
    ]);
    setNextItemId(
      (current) => current + 1,
    );
  };

  const selectClient = (
    value: string,
  ) => {
    setClientId(value);

    const client = clients.find(
      (item) => item.id === value,
    );

    if (client) {
      setContactName(client.contactName);
      setRecipientEmail(client.email);
    }
  };

  const selectedClient = clients.find(
    (client) => client.id === clientId,
  );

  return (
    <form
      action={formAction}
      className={styles.quotationForm}
      onSubmit={(event) => {
        if (deliveryUnconfirmed && !window.confirm(
          "El intento anterior quedó por confirmar. ¿Quieres reenviar esta cotización?",
        )) {
          event.preventDefault();
        }
      }}
    >
      <input
        name="editQuotationId"
        type="hidden"
        value={editQuotationId}
      />
      <input
        name="items"
        type="hidden"
        value={serializedItems}
      />

      <div className={styles.quotationWorkspace}>
        <div className={styles.quotationEditor}>
          <div className={styles.formSection}>
        {initialValue && (
          <div className={styles.editingBanner}>
            <div>
              <strong>
                {initialValue.mode === "EDIT"
                  ? `Editando ${initialQuotation?.number}`
                  : `Duplicando ${initialQuotation?.number}`}
              </strong>
              <span>
                {initialValue.mode === "EDIT"
                  ? "Se conservará el número y se enviará una nueva versión."
                  : "Se generará una cotización nueva con estos datos como base."}
              </span>
            </div>
            <Link href="/cotizaciones">Cancelar</Link>
          </div>
        )}
        <div className={styles.sectionHeading}>
          <div>
            <h2>Cliente y envío</h2>
            <p>
              La cotización se enviará por correo con el PDF adjunto.
            </p>
          </div>
        </div>

        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span>Cliente *</span>
            <select
              name="clientId"
              onChange={(event) =>
                selectClient(
                  event.target.value,
                )
              }
              required
              value={clientId}
            >
              <option disabled value="">
                Selecciona un cliente
              </option>

              {clients.map((client) => (
                <option
                  key={client.id}
                  value={client.id}
                >
                  {client.name}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.field}>
            <span>Nombre de contacto</span>
            <input
              maxLength={120}
              name="contactName"
              onChange={(event) =>
                setContactName(
                  event.target.value,
                )
              }
              value={contactName}
            />
          </label>

          <label className={styles.field}>
            <span>Correo de destino *</span>
            <input
              maxLength={254}
              name="recipientEmail"
              onChange={(event) =>
                setRecipientEmail(
                  event.target.value,
                )
              }
              required
              type="email"
              value={recipientEmail}
            />
          </label>

          <label className={styles.field}>
            <span>Enviar de parte de *</span>
            <select
              name="sender"
              onChange={(event) => setSender(event.target.value)}
              required
              value={sender}
            >
              <option value="doris">
                Doris Loayza · Ventas
              </option>
              <option value="roberto">
                Roberto Manzo · Proyectos
              </option>
            </select>
          </label>

          <label
            className={`${styles.field} ${styles.fullWidth}`}
          >
            <span>Nombre de referencia *</span>
            <input
              name="referenceName"
              onChange={(event) => setReferenceName(event.target.value)}
              placeholder="Ej.: Landing y logo corporativo"
              required
              value={referenceName}
            />
          </label>

          <label
            className={`${styles.field} ${styles.fullWidth}`}
          >
            <span>Proyecto o propuesta</span>
            <input
              maxLength={160}
              name="projectName"
              onChange={(event) =>
                setProjectName(event.target.value)
              }
              placeholder="Ej.: Desarrollo sitio web corporativo"
              value={projectName}
            />
          </label>
        </div>
          </div>

          <div className={styles.formSection}>
        <div className={styles.sectionHeading}>
          <div>
            <h2>Servicios y valores</h2>
            <p>
              Ingresa valores netos. El IVA se calcula automáticamente.
            </p>
          </div>
        </div>

        <div className={styles.itemsTable}>
          <div aria-hidden="true" className={styles.itemsHeader}>
            <span>Ítem</span>
            <span>Servicio y detalle</span>
            <span>Cant.</span>
            <span>Valor unitario</span>
            <span>Subtotal</span>
            <span />
          </div>

          <div className={styles.itemsList}>
          {items.map((item, index) => (
            <div
              className={styles.itemRow}
              key={item.id}
            >
              <span className={styles.itemNumber}>
                {String(index + 1).padStart(2, "0")}
              </span>

              <div className={styles.itemDescription}>
                <label>
                  <span>Nombre del servicio *</span>
                  <input
                    onChange={(event) =>
                      updateItem(
                        item.id,
                        "description",
                        event.target.value,
                      )
                    }
                    placeholder="Ej.: Desarrollo de sitio web corporativo"
                    required
                    value={item.description}
                  />
                </label>

                <label className={styles.itemDetail}>
                  <span>Detalle del ítem</span>
                  <textarea
                    onChange={(event) =>
                      updateItem(
                        item.id,
                        "detail",
                        event.target.value,
                      )
                    }
                    placeholder="Describe alcance, entregables, características o lo que incluye este ítem."
                    rows={3}
                    value={item.detail}
                  />
                </label>
              </div>

              <label className={styles.compactField}>
                <span>Cantidad</span>
                <input
                  min="1"
                  onChange={(event) =>
                    updateItem(
                      item.id,
                      "quantity",
                      event.target.value,
                    )
                  }
                  required
                  step="1"
                  type="number"
                  value={item.quantity}
                />
              </label>

              <label className={styles.compactField}>
                <span>Valor neto</span>
                <input
                  min="1"
                  onChange={(event) =>
                    updateItem(
                      item.id,
                      "unitPrice",
                      event.target.value,
                    )
                  }
                  placeholder="0"
                  required
                  step="1"
                  type="number"
                  value={item.unitPrice}
                />
              </label>

              <div className={styles.itemSubtotal}>
                <span>Subtotal</span>
                <strong>
                  {currency(
                    Math.max(0, Number(item.quantity) || 0) *
                      Math.max(0, Number(item.unitPrice) || 0),
                  )}
                </strong>
              </div>

              <button
                aria-label={`Eliminar servicio ${index + 1}`}
                disabled={items.length === 1}
                onClick={() =>
                  setItems((current) =>
                    current.filter(
                      (currentItem) =>
                        currentItem.id !== item.id,
                    ),
                  )
                }
                type="button"
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
          ))}
          </div>
        </div>

        <button
          className={styles.addItemButton}
          disabled={items.length >= 50}
          onClick={addItem}
          type="button"
        >
          + Agregar servicio
        </button>

        <div className={styles.totalPanel}>
          <div>
            <span>Neto</span>
            <strong>{currency(totals.net)}</strong>
          </div>
          <div>
            <span>IVA 19%</span>
            <strong>{currency(totals.tax)}</strong>
          </div>
          <div className={styles.grandTotal}>
            <span>Total</span>
            <strong>{currency(totals.total)}</strong>
          </div>
        </div>
          </div>

          <div className={styles.formSection}>
        <div className={styles.sectionHeading}>
          <div>
            <h2>Condiciones</h2>
            <p>
              Define la vigencia y cualquier antecedente comercial relevante.
            </p>
          </div>
        </div>

        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span>Vigencia en días</span>
            <input
              max="90"
              min="1"
              name="validDays"
              onChange={(event) => setValidDays(event.target.value)}
              type="number"
              value={validDays}
            />
          </label>

          <label className={styles.field}>
            <span>Forma de pago</span>
            <select
              name="paymentOption"
              onChange={(event) => setPaymentOption(event.target.value)}
              value={paymentOption}
            >
              <option value="TRANSFER">Transferencia bancaria</option>
              <option value="TRANSFER_FLOW">
                Transferencia + Flow al aceptar
              </option>
            </select>
            <small>
              El cobro se crea sólo cuando Roberto o Doris registran la aceptación.
            </small>
          </label>

          <label
            className={`${styles.field} ${styles.fullWidth}`}
          >
            <span>Condiciones y observaciones</span>
            <textarea
              name="notes"
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Forma de pago, plazos, alcance o información adicional."
              rows={5}
              value={notes}
            />
          </label>
        </div>
          </div>
        </div>

        <aside className={styles.documentPreview}>
          <div className={styles.previewBrand}>
            <Image
              alt="Vialoop"
              className={styles.previewLogo}
              height={52}
              src="/logo-negro-vialoop-transparente.webp"
              width={52}
            />
            <div>
              <strong>Vialoop</strong>
              <span>Propuesta comercial</span>
            </div>
          </div>

          <div className={styles.previewReference}>
            <span>Cotización</span>
            <strong>Borrador</strong>
          </div>

          <div className={styles.previewClient}>
            <span>Preparada para</span>
            <strong>{selectedClient?.name || "Selecciona un cliente"}</strong>
            <small>{referenceName || projectName || "Referencia por definir"}</small>
          </div>

          <div className={styles.previewSummary}>
            <div>
              <span>Ítems</span>
              <strong>{items.length}</strong>
            </div>
            <div>
              <span>Neto</span>
              <strong>{currency(totals.net)}</strong>
            </div>
            <div className={styles.previewTotal}>
              <span>Total con IVA</span>
              <strong>{currency(totals.total)}</strong>
            </div>
          </div>

          <p>
            El correo resume la decisión comercial y el PDF presenta el alcance,
            la inversión, las condiciones y el siguiente paso con esta misma
            dirección editorial.
          </p>
        </aside>
      </div>

      {state.message && (
        <div
          role="status"
          className={
            state.ok
              ? styles.successMessage
              : styles.errorMessage
          }
        >
          <span>{state.message}</span>

          {state.quotationId && (
            <Link
              href={`/api/cotizaciones/${state.quotationId}/pdf`}
              target="_blank"
            >
              Abrir PDF
            </Link>
          )}
        </div>
      )}

      <footer className={styles.formFooter}>
        <span>
          Se generará un PDF con identidad Vialoop y se enviará al correo indicado.
        </span>

        <button
          disabled={
            pending ||
            clients.length === 0 ||
            totals.net <= 0
          }
          type="submit"
        >
          {pending
            ? "Generando y enviando..."
            : editQuotationId
              ? "Actualizar y reenviar cotización"
              : initialValue?.mode === "DUPLICATE"
                ? "Crear y enviar duplicado"
                : "Generar y enviar cotización"}
        </button>
      </footer>
    </form>
  );
}
