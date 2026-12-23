"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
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
  savedPeriod?: string;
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
  closingBalance: number;
  fromQuotation: boolean;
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

type ArchiveItem = Pick<SaleListItem,
  | "id" | "number" | "status" | "linkedKind" | "clientId" | "clientName" | "service"
  | "saleDate" | "displayDate" | "netAmount" | "grossAmount" | "formattedAmount"
  | "formattedVatAmount" | "formattedGrossAmount" | "paidAmount" | "balanceAmount"
  | "formattedBalanceAmount" | "closingBalance" | "financialStatus"
> & { archived: true };

type SalesManagerProps = {
  archive?: ArchiveItem[];
  period: string;
  initialFilter: string;
  initialSearch: string;
  monthLabel: string;
  recurringSales: RecurringSale[];
  clients: SaleClientOption[];
  defaultClientId?: string;
  sales: SaleListItem[];
  today: string;
};

function hasDocuments(sale: SaleListItem) {
  return sale.fromQuotation || sale.hasCharges || sale.payments.some((payment) =>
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
  onSaved,
  onClose,
}: {
  clients: SaleClientOption[];
  defaultClientId?: string;
  sale: SaleListItem | null;
  today: string;
  onSaved: (period: string) => void;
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
    if (state.ok && state.savedPeriod) onSaved(state.savedPeriod);
    else if (deleteState.ok) onClose();
  }, [deleteState.ok, state.ok, state.savedPeriod, onSaved, onClose]);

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
            {sale && (sale.fromQuotation || sale.hasCharges || sale.payments.length > 0) ? (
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
                min="2020-01-01"
                max="2100-12-31"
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
                readOnly={linked || sale?.fromQuotation}
                required
                step="1"
                type="number"
              />
            </label>
          </div>

          {linked && <small>El pago vinculado conserva el cliente, la fecha y el monto de la venta.</small>}
          {!linked && sale?.fromQuotation && <small>El cliente y el monto provienen de la cotización aceptada.</small>}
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
  archive,
  period,
  initialFilter,
  initialSearch,
  defaultClientId,
  monthLabel,
  recurringSales,
  sales,
  today,
}: SalesManagerProps) {
  const router = useRouter();
  const [editorOpen, setEditorOpen] = useState(Boolean(defaultClientId));
  const [selectedSale, setSelectedSale] =
    useState<SaleListItem | null>(null);
  const [financialSaleId, setFinancialSaleId] = useState<string | null>(null);
  const financialSale = sales.find((sale) => sale.id === financialSaleId);
  const historicalMonth = !archive && period < today.slice(0, 7);
  const filters = [
    ["all", "Todas las ventas"],
    ["pending", "Con saldo pendiente"],
    ...(historicalMonth ? [["closing", "Con saldo al cierre"]] : []),
    ["paid", "Pagadas"],
    ["excess", "Con excedente"],
    ["recurring", "Hosting y planes"],
    ["hosting", "Solo hosting"],
    ["plans", "Solo planes"],
    ["otherServices", "Otras renovaciones"],
    ["cancelled", "Anuladas"],
  ];
  const [search, setSearch] = useState(initialSearch);
  const [filter, setFilter] = useState(filters.some(([id]) => id === initialFilter) ? initialFilter : "all");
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

  const historyParams = new URLSearchParams({ vista: "historial", periodo: period });
  if (search.trim()) historyParams.set("buscar", search.trim());
  if (filter !== "all" && filter !== "closing") historyParams.set("filtro", filter);

  const rows = [...sales, ...(archive ?? []), ...recurringSales]
    .filter((sale) => {
      const recurring = "source" in sale;
      if (filter === "pending" && (recurring || sale.status !== "ACTIVE" || !sale.balanceAmount)) return false;
      if (filter === "closing" && (recurring || sale.status !== "ACTIVE" || !sale.closingBalance)) return false;
      if (filter === "excess" && (recurring || sale.status !== "ACTIVE" || sale.paidAmount <= sale.grossAmount)) return false;
      if (filter === "paid" && !recurring && (sale.status !== "ACTIVE" || sale.balanceAmount)) return false;
      if (filter === "cancelled" && (recurring || sale.status !== "CANCELLED")) return false;
      const kind = recurring ? sale.source : sale.linkedKind;
      const primaryService = kind === "HOSTING" || kind === "SUBSCRIPTION";
      if (filter === "recurring" && !primaryService) return false;
      if (filter === "otherServices" && (!kind || primaryService)) return false;
      if (filter === "hosting" && kind !== "HOSTING") return false;
      if (filter === "plans" && kind !== "SUBSCRIPTION") return false;
      if (/^#\d+$/.test(query)) return !recurring && sale.number === Number(query.slice(1));
      const reference = [recurring ? "" : `Venta #${sale.number}`, kind && serviceLabels[kind], sale.displayDate].join(" ");
      return searchText(`${sale.clientName} ${sale.service} ${reference}`).includes(query);
    })
    .sort((a, b) => b.saleDate.localeCompare(a.saleDate));

  const subtotal = rows.reduce((sum, row) => {
    if ("status" in row && row.status === "CANCELLED") return sum;
    sum.net += row.netAmount;
    sum.gross += row.grossAmount;
    if ("paidAmount" in row) {
      sum.pending += row.balanceAmount;
      sum.closing += row.closingBalance;
      sum.excess += Math.max(0, row.paidAmount - row.grossAmount);
    }
    return sum;
  }, { net: 0, gross: 0, pending: 0, closing: 0, excess: 0 });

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

  function showSavedSale(savedPeriod: string) {
    closeEditor();
    if (savedPeriod !== period || defaultClientId || initialSearch || initialFilter !== "all") {
      router.replace(`/ventas?periodo=${savedPeriod}#historial`);
    }
    setSearch("");
    setFilter("all");
    setLimit(20);
  }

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
          <h2>Historial de ventas · {archive ? "Todos los meses" : monthLabel}</h2>
        </div>
        {!archive && (
          <div className={styles.historyActions}>
            <Link className={styles.textButton} href={`/ventas?${historyParams}`} prefetch={false}>
              Todos los meses
            </Link>
            <button className={styles.primaryButton} disabled={clients.length === 0} onClick={createSale} type="button">
              Registrar venta
            </button>
          </div>
        )}
      </div>

      <div className={styles.historyTools}>
        <input
          aria-label={archive ? "Buscar en todos los meses" : "Buscar en el mes"}
          maxLength={160}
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
          {filters.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <span aria-live="polite">{rows.length} {rows.length === 1 ? "resultado" : "resultados"}</span>
        {(query || filter !== "all") && (
          <button type="button" className={styles.textButton} onClick={() => {
            setSearch("");
            setFilter("all");
            setLimit(20);
          }}>Limpiar filtros</button>
        )}
        {!archive && <a href="#cierre" className={styles.closeLink}>Ir al cierre</a>}
      </div>

      {(archive || query || filter !== "all") && filter !== "cancelled" && rows.length > 0 && (
        <div className={styles.filteredTotals} aria-label="Ventas vigentes del filtro" role="status">
          <span>Neto <strong>{pesos.format(subtotal.net)}</strong></span>
          <span>IVA <strong>{pesos.format(subtotal.gross - subtotal.net)}</strong></span>
          <span>Total <strong>{pesos.format(subtotal.gross)}</strong></span>
          {filter === "closing" && <span>Saldo al cierre <strong>{pesos.format(subtotal.closing)}</strong></span>}
          {(subtotal.pending > 0 || filter === "closing") && (
            <span>Por cobrar hoy <strong>{pesos.format(subtotal.pending)}</strong></span>
          )}
          {subtotal.excess > 0 && <span>Excedente <strong>{pesos.format(subtotal.excess)}</strong></span>}
        </div>
      )}

      {rows.length === 0 ? (
        <div className={styles.emptyState}>
          <strong>{query || filter !== "all" ? "Sin coincidencias" : "Sin ventas"}{!archive && " este mes"}</strong>
          {!archive && query && (
            <Link className={styles.textButton} href={`/ventas?${historyParams}`} prefetch={false}>Buscar en todos los meses</Link>
          )}
          {!archive && clients.length === 0 && <p>Registra un cliente para ingresar una nueva venta.</p>}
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
                        <small>Excedente {pesos.format(sale.paidAmount - sale.grossAmount)}</small>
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
                      <small className={styles.balanceLabel}>
                        {historicalMonth && sale.closingBalance !== sale.balanceAmount ? "Saldo hoy" : "Saldo"} {sale.formattedBalanceAmount}
                      </small>
                    )}
                    {"closingBalance" in sale && historicalMonth && sale.status === "ACTIVE" &&
                      sale.closingBalance !== sale.balanceAmount && (
                        <small>Saldo al cierre {pesos.format(sale.closingBalance)}</small>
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
                    ) : "archived" in sale ? (
                      <Link className={styles.manageButton} prefetch={false}
                        href={`/ventas?periodo=${sale.saleDate.slice(0, 7)}#venta-${sale.id}`}>
                        {sale.balanceAmount && sale.status === "ACTIVE" ? "Gestionar pagos" : "Ver pagos"}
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

                        {sale.flowPaymentId ? (
                          <Link className={styles.textButton} href={`/pagos?cobro=${sale.flowPaymentId}#pago-${sale.flowPaymentId}`} prefetch={false}>
                            Revisar Flow
                          </Link>
                        ) : sale.openCharges.length ? (
                          <Link href={`/cobros?venta=${sale.id}#cobro-${sale.openCharges[0].id}`} className={styles.textButton} prefetch={false}>
                            Ver cobro
                          </Link>
                        ) : <button
                          className={styles.textButton}
                          onClick={() => editSale(sale)}
                          type="button"
                        >
                          Editar
                        </button>}

                        {sale.payments.length === 0 && !sale.openCharges.length && !sale.flowPaymentId ? (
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
          onSaved={showSavedSale}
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
