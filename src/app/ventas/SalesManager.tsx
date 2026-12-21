"use client";

import Link from "next/link";
import { serviceLabels } from "@/app/clientes/client-view";
import type { RenewalType } from "@/generated/prisma/client";
import { useActionState, useEffect, useState } from "react";
import { cancelSale, deleteSale, saveSale } from "./actions";
import SalesDialog from "./SalesDialog";
import SalePaymentManager, {
  type SaleFinancialItem,
  type SalePaymentItem,
} from "./SalePaymentManager";
import styles from "./ventas.module.css";

type SaleActionState = {
  ok: boolean;
  message: string;
};

const initialSaleActionState: SaleActionState = {
  ok: false,
  message: "",
};

export type SaleClientOption = {
  id: string;
  name: string;
};

export type SaleListItem = SaleFinancialItem & {
  id: string;
  number: number;
  linkedKind?: RenewalType;
  clientId: string;
  clientName: string;
  service: string;
  saleDate: string;
  displayDate: string;
  netAmount: number;
  formattedAmount: string;
  formattedVatAmount: string;
  closingBalance?: string;
  notes: string;
  status: "ACTIVE" | "CANCELLED";
  payments: SalePaymentItem[];
};

type RecurringSale = Pick<SaleListItem,
  | "id" | "clientId" | "clientName" | "service" | "saleDate" | "displayDate"
  | "netAmount" | "grossAmount" | "formattedAmount" | "formattedVatAmount" | "formattedGrossAmount"
> & {
  source: RenewalType;
  method: string;
};

type SalesManagerProps = {
  monthLabel: string;
  recurringSales: RecurringSale[];
  clients: SaleClientOption[];
  defaultClientId?: string;
  sales: SaleListItem[];
  today: string;
};

function hasDocuments(sale: SaleListItem) {
  return sale.hasCharges || sale.payments.some((payment) =>
    payment.reference.startsWith("payment:") || payment.invoice || payment.receipt,
  );
}

const pesos = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

function searchText(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function SaleEditor({
  clients,
  defaultClientId,
  sale,
  today,
  onClose,
}: {
  clients: SaleClientOption[];
  defaultClientId?: string;
  sale: SaleListItem | null;
  today: string;
  onClose: () => void;
}) {
  const [state, formAction, pending] = useActionState(
    saveSale,
    initialSaleActionState,
  );
  const [deleteState, deleteAction, deletePending] = useActionState(
    deleteSale,
    initialSaleActionState,
  );
  const linked = sale?.payments.some(payment => payment.linkedPayment);

  useEffect(() => {
    if (state.ok || deleteState.ok) {
      onClose();
    }
  }, [deleteState.ok, state.ok, onClose]);

  return (
    <SalesDialog titleId="sale-editor-title" onClose={() => {
      if (!pending && !deletePending) onClose();
    }}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <div>
            {sale && <span className={styles.eyebrow}>Venta N.º {sale.number}</span>}
            <h2 id="sale-editor-title">{sale ? "Editar venta" : "Registrar venta"}</h2>
          </div>

          <button
            aria-label="Cerrar"
            className={styles.closeButton}
            disabled={pending || deletePending}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>

        <form action={formAction} className={styles.form} onReset={(event) => event.preventDefault()}>
          <input name="saleId" type="hidden" value={sale?.id ?? ""} />

          <label className={styles.field}>
            <span>Cliente</span>
            {sale && (sale.hasCharges || sale.payments.length > 0) ? (
              <>
                <input name="clientId" type="hidden" value={sale.clientId} />
                <strong>{sale.clientName}</strong>
              </>
            ) : (
              <select
                defaultValue={sale?.clientId ?? defaultClientId ?? ""}
                name="clientId"
                required
              >
                <option disabled value="">
                  Selecciona un cliente
                </option>
                {clients.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </select>
            )}
          </label>

          <label className={styles.field}>
            <span>Servicio vendido</span>
            <input
              defaultValue={sale?.service ?? ""}
              maxLength={160}
              name="service"
              placeholder="Ej.: Sitio web Plan Empresa"
              required
              type="text"
            />
          </label>

          <div className={styles.formRow}>
            <label className={styles.field}>
              <span>Fecha de venta</span>
              <input
                defaultValue={sale?.saleDate ?? today}
                name="saleDate"
                readOnly={linked}
                required
                type="date"
              />
            </label>

            <label className={styles.field}>
              <span>Monto neto sin IVA</span>
              <input
                defaultValue={sale?.netAmount ?? ""}
                inputMode="numeric"
                min="1"
                max="9999999999"
                name="netAmount"
                placeholder="350000"
                readOnly={linked}
                required
                step="1"
                type="number"
              />
            </label>
          </div>

          {linked && <small>El pago vinculado conserva el cliente, la fecha y el monto de la venta.</small>}
          <label className={styles.field}>
            <span>Observaciones</span>
            <textarea
              defaultValue={sale?.notes ?? ""}
              maxLength={600}
              name="notes"
              placeholder="Opcional"
              rows={4}
            />
          </label>

          {state.message && !state.ok ? (
            <p role="alert" className={styles.formError}>{state.message}</p>
          ) : null}

          {deleteState.message && !deleteState.ok ? (
            <p role="alert" className={styles.formError}>{deleteState.message}</p>
          ) : null}

          <div className={styles.formActions}>
            <div className={styles.formActionGroup}>
              <button
                className={styles.secondaryButton}
                disabled={pending || deletePending}
                onClick={onClose}
                type="button"
              >
                Cancelar
              </button>

              <button
                className={styles.primaryButton}
                disabled={pending || deletePending}
                type="submit"
              >
                {pending
                  ? "Guardando..."
                  : sale
                    ? "Guardar cambios"
                    : "Registrar venta"}
              </button>
            </div>

            {sale && !hasDocuments(sale) ? (
              <button
                className={styles.deleteButton}
                disabled={pending || deletePending}
                formAction={deleteAction}
                formNoValidate
                onClick={(event) => {
                  const confirmed = window.confirm(
                    `¿Eliminar definitivamente la venta N.º ${sale.number} y sus abonos manuales? Esta acción no se puede deshacer.`,
                  );

                  if (!confirmed) {
                    event.preventDefault();
                  }
                }}
                type="submit"
              >
                {deletePending ? "Eliminando..." : "Eliminar venta"}
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </SalesDialog>
  );
}

function CancelSaleButton({ saleId }: { saleId: string }) {
  const [result, submit, pending] = useActionState(
    async (_: SaleActionState, data: FormData) => {
      try {
        return await cancelSale(data);
      } catch {
        return { ok: false, message: "No se pudo confirmar la anulación. Actualiza el historial para verificar el estado." };
      }
    },
    initialSaleActionState,
  );

  return (
    <form
      action={submit}
      onSubmit={(event) => {
        if (pending || !window.confirm("¿Anular la venta y su cobro pendiente de cotización, si corresponde? Dejará de sumar en los indicadores.")) {
          event.preventDefault();
        }
      }}
    >
      <input name="saleId" type="hidden" value={saleId} />
      <button className={styles.dangerButton} disabled={pending} type="submit">
        {pending ? "Anulando…" : "Anular"}
      </button>
      {!result.ok && result.message && <span role="alert" className={styles.formError}>{result.message}</span>}
    </form>
  );
}

export default function SalesManager({
  clients,
  defaultClientId,
  monthLabel,
  recurringSales,
  sales,
  today,
}: SalesManagerProps) {
  const [editorOpen, setEditorOpen] = useState(Boolean(defaultClientId));
  const [selectedSale, setSelectedSale] =
    useState<SaleListItem | null>(null);
  const [financialSaleId, setFinancialSaleId] = useState<string | null>(null);
  const financialSale = sales.find((sale) => sale.id === financialSaleId);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(20);
  const query = searchText(search.trim());

  useEffect(() => {
    function revealSale() {
      const id = window.location.hash.match(/^#venta-(.+)$/)?.[1];
      if (!id || !sales.some((sale) => sale.id === id)) return;
      setSearch("");
      setFilter("all");
      setEditorOpen(false);
      setFinancialSaleId(id);
    }
    const frame = requestAnimationFrame(revealSale);
    window.addEventListener("hashchange", revealSale);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", revealSale);
    };
  }, [sales]);

  const rows = [...sales, ...recurringSales]
    .filter((sale) => {
      const recurring = "source" in sale;
      if (filter === "pending" && (recurring || sale.status !== "ACTIVE" || !sale.balanceAmount)) return false;
      if (filter === "paid" && !recurring && (sale.status !== "ACTIVE" || sale.balanceAmount)) return false;
      if (filter === "cancelled" && (recurring || sale.status !== "CANCELLED")) return false;
      const kind = recurring ? sale.source : sale.linkedKind;
      const primaryService = kind === "HOSTING" || kind === "SUBSCRIPTION";
      if (filter === "recurring" && !primaryService) return false;
      if (filter === "otherServices" && (!kind || primaryService)) return false;
      if (filter === "hosting" && kind !== "HOSTING") return false;
      if (filter === "plans" && kind !== "SUBSCRIPTION") return false;
      const reference = [recurring ? "" : `#${sale.number}`, kind && serviceLabels[kind]].join(" ");
      return searchText(`${sale.clientName} ${sale.service} ${reference}`).includes(query);
    })
    .sort((a, b) => b.saleDate.localeCompare(a.saleDate));

  const subtotal = rows.reduce((sum, row) => {
    if ("status" in row && row.status === "CANCELLED") return sum;
    sum.net += row.netAmount;
    sum.gross += row.grossAmount;
    return sum;
  }, { net: 0, gross: 0 });

  const visibleCount = Math.max(limit, rows.findIndex((sale) => sale.id === financialSaleId) + 1);

  function closePayments() {
    if (window.location.hash === `#venta-${financialSaleId}`) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      setLimit(visibleCount);
      document.getElementById(`venta-${financialSaleId}`)?.scrollIntoView({ block: "center" });
    }
    setFinancialSaleId(null);
  }

  const closeEditor = () => {
    setEditorOpen(false);
    setSelectedSale(null);
  };

  const createSale = () => {
    setSelectedSale(null);
    setEditorOpen(true);
  };

  const editSale = (sale: SaleListItem) => {
    setSelectedSale(sale);
    setEditorOpen(true);
  };

  return (
    <>
      <div className={styles.listHeader}>
        <div>
          <h2>Historial de ventas · {monthLabel}</h2>
        </div>
        <button
          className={styles.primaryButton}
          disabled={clients.length === 0}
          onClick={createSale}
          type="button"
        >
          Registrar venta
        </button>
      </div>

      <div className={styles.historyTools}>
        <input
          aria-label="Buscar en el mes"
          onChange={(event) => {
            setSearch(event.target.value);
            setLimit(20);
          }}
          placeholder="Cliente, servicio o número de venta"
          type="search"
          value={search}
        />
        <select
          aria-label="Filtrar ventas"
          onChange={(event) => {
            setFilter(event.target.value);
            setLimit(20);
          }}
          value={filter}
        >
          <option value="all">Todas las ventas</option>
          <option value="recurring">Hosting y planes</option>
          <option value="hosting">Solo hosting</option>
          <option value="plans">Solo planes</option>
          <option value="otherServices">Otras renovaciones</option>
          <option value="pending">Con saldo pendiente</option>
          <option value="paid">Pagadas</option>
          <option value="cancelled">Anuladas</option>
        </select>
        <span aria-live="polite">{rows.length} {rows.length === 1 ? "resultado" : "resultados"}</span>
        {(query || filter !== "all") && (
          <button type="button" className={styles.textButton} onClick={() => {
            setSearch("");
            setFilter("all");
            setLimit(20);
          }}>Limpiar filtros</button>
        )}
        <a href="#cierre" className={styles.closeLink}>Ir al cierre</a>
      </div>

      {(query || filter !== "all") && filter !== "cancelled" && rows.length > 0 && (
        <div className={styles.filteredTotals} aria-label="Ventas vigentes del filtro" role="status">
          <span>Neto <strong>{pesos.format(subtotal.net)}</strong></span>
          <span>IVA <strong>{pesos.format(subtotal.gross - subtotal.net)}</strong></span>
          <span>Total <strong>{pesos.format(subtotal.gross)}</strong></span>
        </div>
      )}

      {rows.length === 0 ? (
        <div className={styles.emptyState}>
          <strong>{query || filter !== "all" ? "Sin coincidencias este mes" : "Sin ventas este mes"}</strong>
          {clients.length === 0 && <p>Registra un cliente para ingresar una nueva venta.</p>}
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Venta</th>
                <th>Cliente y servicio</th>
                <th className={styles.amountCell}>Neto</th>
                <th className={styles.amountCell}>IVA</th>
                <th className={styles.amountCell}>Total</th>
                <th>Estado actual</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, visibleCount).map((sale) => (
                <tr
                  className={"status" in sale && sale.status === "CANCELLED" ? styles.cancelledRow : undefined}
                  key={sale.id}
                  id={`venta-${sale.id}`}
                >
                  <td>
                    <strong>{"source" in sale ? serviceLabels[sale.source] : `Venta #${sale.number}`}</strong>
                    <small>{sale.displayDate}</small>
                    {"linkedKind" in sale && sale.linkedKind && (
                      <small>{serviceLabels[sale.linkedKind]}</small>
                    )}
                  </td>
                  <td>
                    <Link href={`/clientes/${sale.clientId}`} prefetch={false}>
                      <strong>{sale.clientName}</strong>
                    </Link>
                    <div className={styles.service}>{sale.service}</div>
                    {"notes" in sale && sale.notes && (
                      <details className={styles.saleNotes}>
                        <summary>Observaciones</summary>
                        <small>{sale.notes}</small>
                      </details>
                    )}
                  </td>
                  <td className={styles.amountCell} data-label="Neto">{sale.formattedAmount}</td>
                  <td className={styles.amountCell} data-label="IVA">{sale.formattedVatAmount}</td>
                  <td className={styles.amountCell} data-label="Total"><strong>{sale.formattedGrossAmount}</strong></td>
                  <td>
                    {"status" in sale && sale.status === "CANCELLED" ? (
                      <span className={`${styles.statusBadge} ${styles.statusCancelled}`}>Anulada</span>
                    ) : "paidAmount" in sale && sale.paidAmount > sale.grossAmount ? (
                      <>
                        <span className={`${styles.statusBadge} ${styles.statusPartial}`}>Pagada con excedente</span>
                        <small>Excedente ${(sale.paidAmount - sale.grossAmount).toLocaleString("es-CL")}</small>
                      </>
                    ) : "source" in sale || sale.financialStatus === "PAID" ? (
                      <span className={`${styles.statusBadge} ${styles.statusPaid}`}>Pagada</span>
                    ) : sale.financialStatus === "PARTIAL" ? (
                      <span className={`${styles.statusBadge} ${styles.statusPartial}`}>Pago parcial</span>
                    ) : (
                      <span className={`${styles.statusBadge} ${styles.statusUnpaid}`}>Sin pagos</span>
                    )}
                    {"method" in sale && sale.method && <small>{sale.method}</small>}
                    {"balanceAmount" in sale && sale.status === "ACTIVE" && sale.balanceAmount > 0 && (
                      <small className={styles.balanceLabel}>Saldo {sale.formattedBalanceAmount}</small>
                    )}
                    {"closingBalance" in sale && sale.status === "ACTIVE" && sale.closingBalance && (
                      <small>Saldo al fin de mes {sale.closingBalance}</small>
                    )}
                  </td>
                  <td>
                    {"source" in sale ? (
                      <Link
                        className={styles.manageButton}
                        href={`/pagos?filtro=pagados&cobro=${sale.id}#pago-${sale.id}`}
                        prefetch={false}
                      >
                        Ver pago
                      </Link>
                    ) : sale.status === "ACTIVE" ? (
                      <div className={styles.rowActions}>
                        <button
                          className={styles.manageButton}
                          onClick={() => setFinancialSaleId(sale.id)}
                          type="button"
                        >
                          Gestionar pagos
                        </button>

                        {sale.openCharges.length ? (
                          <Link href={`/cobros#cobro-${sale.openCharges[0].id}`} className={styles.textButton} prefetch={false}>
                            Ver cobro
                          </Link>
                        ) : <button
                          className={styles.textButton}
                          onClick={() => editSale(sale)}
                          type="button"
                        >
                          Editar
                        </button>}

                        {sale.payments.length === 0 && !sale.openCharges.length ? (
                          <CancelSaleButton saleId={sale.id} />
                        ) : null}
                      </div>
                    ) : (
                      <button
                        className={styles.textButton}
                        onClick={() => setFinancialSaleId(sale.id)}
                        type="button"
                      >
                        Ver pagos
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > visibleCount && (
        <button className={styles.showMore} onClick={() => setLimit(visibleCount + 20)} type="button">
          Ver más ventas ({rows.length - visibleCount} restantes)
        </button>
      )}

      {editorOpen ? (
        <SaleEditor
          clients={clients}
          defaultClientId={defaultClientId}
          onClose={closeEditor}
          sale={selectedSale}
          today={today}
        />
      ) : null}

      {financialSale ? (
        <SalePaymentManager
          onClose={closePayments}
          sale={financialSale}
        />
      ) : null}
    </>
  );
}
