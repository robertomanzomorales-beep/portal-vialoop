import { requireUser } from "@/lib/auth";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { chargeBalances, unresolvedOrders } from "./balance";
import { quotationFlowBySale } from "./quotation-flow";
import CobrosManager, { type ChargeListItem, type ChargeSaleOption } from "./CobrosManager";
import styles from "./cobros.module.css";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const chileDate = new Intl.DateTimeFormat("es-CL", { timeZone: "America/Santiago" });
const calendarDate = new Intl.DateTimeFormat("es-CL", { timeZone: "UTC" });

export default async function ChargesPage({
  searchParams,
}: {
  searchParams: Promise<{ venta?: string }>;
}) {
  await requireUser();
  const { venta } = await searchParams;
  const salesQuery = prisma.sale.findMany({
    where: venta ? { id: typeof venta === "string" ? venta : "" } : {
      OR: [{ status: "ACTIVE" }, { manualCharges: { some: {} } }],
    },
    orderBy: [{ saleDate: "desc" }, { createdAt: "desc" }],
    select: {
      id: true, saleDate: true, number: true, service: true, status: true, netAmount: true,
      client: { select: { id: true, tradeName: true, businessName: true, mainContactName: true, email: true } },
      payments: { select: { amount: true } },
      manualCharges: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true, number: true, status: true, amount: true, method: true, recipientEmail: true,
          emailStatus: true, lastAttemptAt: true, lastError: true, updatedAt: true, createdAt: true,
          dueDate: true, concept: true,
          payment: { select: { paidAt: true, amount: true, method: true } },
          flowOrders: {
            ...unresolvedOrders,
            select: { status: true, paymentUrl: true },
          },
        },
      },
    },
  });
  const [sales, quotationFlow] = await Promise.all([salesQuery, quotationFlowBySale(prisma)]);

  const saleOptions: ChargeSaleOption[] = [];
  const charges: ChargeListItem[] = [];
  let openAmount = 0;
  let paidAmount = 0;
  let openCount = 0;
  let paidCount = 0;
  for (const sale of sales) {
    const { available, remaining, reserved, openIds } = chargeBalances(sale);
    const clientName = sale.client.tradeName || sale.client.businessName;
    const quotationPaymentId = quotationFlow.get(sale.id);
    if (available > 0 && !quotationPaymentId) {
      saleOptions.push({
        id: sale.id, number: sale.number, clientName, service: sale.service,
        contactName: sale.client.mainContactName ?? "", email: sale.client.email ?? "",
        balance: available, formattedBalance: currency.format(available),
        remaining: currency.format(remaining), reserved: reserved ? currency.format(reserved) : "",
      });
    }
    openAmount += reserved;
    openCount += openIds.size;

    for (const charge of sale.manualCharges) {
      const paid = Boolean(charge.payment) || charge.status === "PAID";
      const open = openIds.has(charge.id);
      const flowOrder = charge.flowOrders[0];
      const reviewFlow = charge.flowOrders.length > 1 ||
        (flowOrder?.status === "PAID" && charge.payment?.method !== "FLOW");
      const rejected = charge.status === "REJECTED" && charge.method === "FLOW";
      const canSend = !quotationPaymentId && !reviewFlow && (open || (rejected && available >= Number(charge.amount)));
      const received = charge.payment ? Number(charge.payment.amount) : null;
      if (paid) {
        paidAmount += received ?? Number(charge.amount);
        paidCount++;
      }
      charges.push({
        id: charge.id, number: charge.number, clientName, clientId: sale.client.id,
        saleNumber: sale.number, saleId: sale.id, period: sale.saleDate.toISOString().slice(0, 7),
        concept: charge.concept, amount: Number(charge.amount), received, quotationPaymentId, reviewFlow,
        recipientEmail: charge.recipientEmail, method: (charge.payment?.method ?? charge.method) === "FLOW" ? "FLOW" : "BANK_TRANSFER",
        status: paid ? "PAID" : charge.status, open, canSend,
        remaining,
        emailStatus: charge.emailStatus,
        unconfirmed: Boolean(charge.lastAttemptAt) && charge.emailStatus === "PENDING",
        dueDate: charge.dueDate ? calendarDate.format(charge.dueDate) : "",
        paidAt: charge.payment ? calendarDate.format(charge.payment.paidAt) : "",
        createdAt: chileDate.format(charge.createdAt), version: charge.updatedAt.toISOString(),
        canVerify: Boolean(flowOrder) && !reviewFlow && !paid && charge.status !== "CANCELLED",
        paymentUrl: canSend && open && flowOrder?.status === "PENDING" ? flowOrder.paymentUrl || "" : "",
        lastError: charge.lastError ?? "",
      });
    }
  }
  charges.sort((a, b) => b.number - a.number);
  const selectedSale = sales.find((sale) => sale.id === venta);
  const saleLink = selectedSale
    ? `/ventas?periodo=${selectedSale.saleDate.toISOString().slice(0, 7)}#venta-${selectedSale.id}`
    : "/ventas";

  return (
    <main className={styles.content}>
      <header className={styles.pageHeader}>
        <h1>Cobros</h1>
        {selectedSale ? (
          <Link className={styles.saleLink} href={saleLink}>
            Venta #{selectedSale.number} · {selectedSale.client.tradeName || selectedSale.client.businessName} · {selectedSale.service}
          </Link>
        ) : <p>Solicitudes de pago por transferencia y Flow vinculadas a ventas.</p>}
      </header>
      {venta && !selectedSale ? (
        <div className={styles.infoBanner}>
          No se encontró la venta indicada. <Link href="/cobros">Ver todos los cobros</Link>
        </div>
      ) : (
        <>
          <section className={styles.metrics} aria-label="Resumen de cobros">
            <article>
              <span>Cobros abiertos</span>
              <strong>{currency.format(openAmount)}</strong>
              <small>{openCount === 1 ? "1 solicitud pendiente" : `${openCount} solicitudes pendientes`}</small>
            </article>
            <article>
              <span>Pagos recibidos</span>
              <strong>{currency.format(paidAmount)}</strong>
              <small>{paidCount === 1 ? "1 cobro confirmado" : `${paidCount} cobros confirmados`}</small>
            </article>
            <article>
              <span>{selectedSale ? "Disponible para cobrar" : "Ventas disponibles"}</span>
              <strong>{selectedSale ? saleOptions[0]?.formattedBalance ?? currency.format(0) : saleOptions.length}</strong>
              <small>{selectedSale ? "Saldo sin solicitar" : "Con saldo por solicitar"}</small>
            </article>
          </section>
          <section className={styles.listPanel}>
            <CobrosManager
              key={selectedSale?.id}
              charges={charges}
              sales={saleOptions}
              saleId={selectedSale?.id}
              saleNumber={selectedSale?.number}
              saleLink={saleLink}
              quotationPaymentId={selectedSale && quotationFlow.get(selectedSale.id)}
            />
          </section>
        </>
      )}
    </main>
  );
}
