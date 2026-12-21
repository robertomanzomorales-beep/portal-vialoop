import Link from "next/link";
import { searchKey } from "@/app/pagos/RecordSearch";
import ServiceFilters, { serviceFilterUrl } from "@/components/ServiceFilters";
import styles from "@/components/ServiceList.module.css";
import { requireUser } from "@/lib/auth";
import { getPendingRenewalIds, operationalRenewalSelect } from "@/lib/operational-renewals";
import { prisma } from "@/lib/prisma";
import {
  openSubscriptionCycle, pendingPlanPayment, serviceDay, subscriptionViewStatus,
} from "@/lib/subscription-renewals";

type SubscriptionsPageProps = {
  searchParams: Promise<{ estado?: string; q?: string; plan?: string }>;
};

const statusLabels = {
  ACTIVE: "Activa", PENDING: "Pendiente", SUSPENDED: "Suspendida",
  CANCELLED: "Cancelada", EXPIRED: "Vencida", ENDED: "Plazo cumplido",
  SCHEDULED: "Programada", PAUSED: "Cliente inactivo",
};
const cycleLabels = { MONTHLY: "Mensual", SEMIANNUAL: "Semestral", ANNUAL: "Anual" };
const currency = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });
const dates = new Intl.DateTimeFormat("es-CL", {
  day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Santiago",
});

export default async function SubscriptionsPage({ searchParams }: SubscriptionsPageProps) {
  await requireUser();
  const { q, estado, plan } = await searchParams;
  const planId = typeof plan === "string" && plan ? plan : undefined;
  const query = typeof q === "string" ? q.trim().slice(0, 120) : "";
  const term = searchKey(query);
  const live = process.env.AUTO_RENEWAL_MODE?.trim().toLowerCase() === "live";
  const today = serviceDay(new Date());

  const [selectedPlan, records] = await Promise.all([
    planId ? prisma.plan.findUnique({ where: { id: planId }, select: { name: true, active: true } }) : null,
    prisma.subscription.findMany({
      where: { planId },
      orderBy: [{ renewsAt: "asc" }, { createdAt: "desc" }],
      include: {
        client: { select: { businessName: true, tradeName: true, email: true, status: true } },
        project: { select: { name: true, domain: true } },
        plan: { select: { name: true, includedRequests: true } },
        payments: pendingPlanPayment,
        renewals: {
          where: openSubscriptionCycle,
          orderBy: { dueDate: "asc" },
          select: { ...operationalRenewalSelect, amount: true, notifiedAt: true },
        },
      },
    }),
  ]);
  const pending = await getPendingRenewalIds(records.flatMap(row => row.renewals), { includeEndedPlans: true });
  const rows = records.flatMap(row => {
    const status = subscriptionViewStatus(row, row.client.status === "ACTIVE", today);
    const values = [row.client.businessName, row.client.tradeName, row.client.email,
      row.project?.name, row.project?.domain, row.plan.name, cycleLabels[row.billingCycle], statusLabels[status]];
    if (term && !searchKey(values.join(" ")).includes(term)) return [];

    const cycle = row.renewals.find(item => pending.has(item.id));
    const payment = row.payments[0];
    const outstanding = cycle ?? payment;
    const ended = status === "ENDED";
    const review = !outstanding && row.renewals.length > 0;
    const dueDate = outstanding?.dueDate ?? (ended ? row.endsAt : row.renewsAt);
    const days = dueDate ? (Date.parse(serviceDay(dueDate)) - Date.parse(today)) / 86_400_000 : Infinity;
    const upcoming = status === "ACTIVE" && Boolean(outstanding) && days >= 0 && days <= 30;
    return [{ row, status, cycle, payment, outstanding, ended, dueDate, days, upcoming, review } as const];
  });

  type Row = (typeof rows)[number];
  const filters: { value: string; label: string; matches: (item: Row) => boolean }[] = [
    { value: "todas", label: "Todas", matches: () => true },
    { value: "ACTIVE", label: "Activas", matches: item => item.status === "ACTIVE" },
    { value: "PENDING", label: "Por iniciar", matches: item => ["SCHEDULED", "PENDING"].includes(item.status) },
    { value: "proximas", label: "Cuotas en 30 días", matches: item => item.upcoming },
    { value: "SUSPENDED", label: "En pausa", matches: item => ["PAUSED", "SUSPENDED"].includes(item.status) },
    { value: "CANCELLED", label: "Canceladas", matches: item => item.status === "CANCELLED" },
    { value: "EXPIRED", label: "Vencidas", matches: item => ["EXPIRED", "ENDED"].includes(item.status) },
  ];
  const active = filters.find(filter => filter.value === estado) ?? filters[0];
  const counts = filters.map(({ value, label, matches }) => ({ value, label, count: rows.filter(matches).length }));
  const filtered = rows.filter(active.matches);
  if (active.value === "proximas") filtered.sort((a, b) => a.days - b.days);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1>Suscripciones</h1>
          {planId && (
            <div className={styles.context}>
              <strong>{selectedPlan?.name ?? "Plan no encontrado"}</strong>
              <Link className={styles.link} href={serviceFilterUrl("/suscripciones", active.value, query)}>Quitar filtro de plan</Link>
            </div>
          )}
        </div>
        <div className={styles.actions}>
          <Link className={styles.secondary} href="/planes">Ver planes</Link>
          {selectedPlan?.active && planId ? (
            <Link className={styles.primary} href={`/suscripciones/nuevo?plan=${encodeURIComponent(planId)}`}>Asignar a cliente</Link>
          ) : (
            <Link className={styles.primary} href="/suscripciones/nuevo">Nueva suscripción</Link>
          )}
        </div>
      </header>
      {!live && (
        <p className={styles.notice}>
          Los avisos automáticos a clientes están desactivados. Puedes enviar un aviso desde la renovación.
        </p>
      )}
      <nav className={styles.summary} aria-label="Filtros de suscripciones">
        {counts.slice(0, 4).map(filter => (
          <Link key={filter.value} aria-current={filter.value === active.value ? "page" : undefined}
            href={serviceFilterUrl("/suscripciones", filter.value, query, planId)}>
            {filter.label}<strong>{filter.count}</strong>
          </Link>
        ))}
      </nav>
      <section className={styles.panel}>
        <div className={styles.listHeader}>
          <h2>{active.value === "todas" ? "Servicios contratados" : active.label} <span>{filtered.length}</span></h2>
          <ServiceFilters path="/suscripciones" selected={active.value} filters={counts} search={query} planId={planId}
            placeholder="Cliente, dominio, proyecto o plan" />
        </div>
        {!filtered.length ? (
          <p className={styles.empty}>{planId && !records.length ? "Este plan aún no tiene suscripciones." : "Sin suscripciones para este filtro."}</p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Plan y ciclo</th>
                <th className={styles.amount}>Cuota con IVA</th>
                <th>Vencimiento</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ row, status, cycle, payment, outstanding, ended, dueDate, days, review }) => {
                const editPath = `/suscripciones/${row.id}/editar`;
                const activePlan = status === "ACTIVE";
                const net = Number(row.agreedPrice);
                const total = outstanding?.amount != null ? Number(outstanding.amount) : net + Math.round(net * 0.19);
                const paymentPath = cycle ? `/renovaciones?renovacion=${cycle.id}#renewal-${cycle.id}`
                  : payment ? `/pagos?cobro=${payment.id}#pago-${payment.id}` : null;
                const canPay = paymentPath && (activePlan || ended || status === "SCHEDULED");
                let detail = "Avisos en pausa";
                if (review) detail = "Revisar cuota";
                else if (ended) detail = outstanding ? "Cobro pendiente" : "Fin de contrato";
                else if (status === "SCHEDULED") detail = `Inicio el ${dates.format(row.startsAt)}`;
                else if (activePlan) {
                  if (cycle?.notifiedAt) detail = `Aviso enviado el ${dates.format(cycle.notifiedAt)}`;
                  else if (cycle) detail = "Sin avisos enviados";
                  else detail = payment ? "Cobro pendiente" : "Sin cuota programada";
                }
                return (
                  <tr key={row.id}>
                    <td className={styles.name}>
                      <Link href={`/clientes/${row.clientId}`}>
                        <strong>{row.client.tradeName || row.client.businessName}</strong>
                        <small>{row.client.email}</small>
                      </Link>
                    </td>
                    <td className={styles.name} data-label="Plan y ciclo">
                      <strong>{row.plan.name}</strong>
                      <small>{cycleLabels[row.billingCycle]}{row.project && ` · ${row.project.domain || row.project.name}`}</small>
                      {row.plan.includedRequests > 0 && <small>{row.requestsUsed}/{row.plan.includedRequests} solicitudes</small>}
                    </td>
                    <td className={styles.amount} data-label="Cuota con IVA">
                      <strong>{currency.format(total)}</strong>
                      <small>{currency.format(Math.round(total / 1.19))} netos</small>
                    </td>
                    <td data-label="Vencimiento">
                      <strong className={canPay && days < 0 ? styles.overdue : undefined}>
                        {dueDate ? dates.format(dueDate) : "Sin fecha"}
                      </strong>
                      <small>{detail}</small>
                    </td>
                    <td className={styles.stateCell}>
                      <span className={styles.state} data-state={status}>{statusLabels[status]}</span>
                    </td>
                    <td>
                      <div className={styles.actions}>
                        {canPay && paymentPath && <Link className={styles.primary} href={paymentPath}>Registrar pago</Link>}
                        {activePlan && !outstanding && !review && (
                          <Link className={styles.secondary} href={`${editPath}#vencimiento`}>Programar cuota</Link>
                        )}
                        <Link className={styles.link} href={editPath}>{ended || review ? "Revisar plan" : "Editar"}</Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      {live && <p className={styles.note}>
        Los planes mensuales reciben un aviso durante los siete días previos y otro al vencer si siguen pendientes.
        El pago confirmado aparece en Ventas y programa el siguiente ciclo.
      </p>}
    </main>
  );
}
