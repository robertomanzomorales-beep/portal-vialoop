import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { planTypeLabels } from "./PlanTypeField";
import { togglePlanStatus } from "./actions";
import { searchKey } from "@/app/pagos/RecordSearch";
import { requireUser } from "@/lib/auth";
import ServiceFilters, { serviceFilterUrl } from "@/components/ServiceFilters";
import styles from "@/components/ServiceList.module.css";

type PlansPageProps = {
  searchParams: Promise<{
    estado?: string;
    q?: string;
    resultado?: string;
  }>;
};

function formatCurrency(
  value: number,
) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0,
  }).format(value);
}

function getResultMessage(
  result: string | undefined,
) {
  const messages: Record<string, string> = {
    creado:
      "El plan fue creado correctamente.",
    activado:
      "El plan fue activado correctamente.",
    desactivado:
      "El plan fue desactivado correctamente. Las suscripciones existentes no fueron eliminadas.",
  };

  return result && Object.hasOwn(messages, result) ? messages[result] : null;
}

export default async function PlansPage({
  searchParams,
}: PlansPageProps) {
  await requireUser();
  const { estado, q, resultado } = await searchParams;
  const activeStatus = estado === "activos" || estado === "inactivos" ? estado : "todos";
  const query = typeof q === "string" ? q.trim().slice(0, 120) : "";
  const term = searchKey(query);
  const plans = await prisma.plan.findMany({
    orderBy: [{ active: "desc" }, { monthlyPrice: "asc" }],
    include: { _count: { select: { subscriptions: true } } },
  });
  const full = plans.length >= Object.keys(planTypeLabels).length;
  const matching = plans.filter(plan => !term ||
    searchKey([plan.name, planTypeLabels[plan.type], plan.description].join(" ")).includes(term));
  const active = matching.filter(plan => plan.active);
  const filtered = activeStatus === "todos" ? matching : matching.filter(plan => plan.active === (activeStatus === "activos"));
  const average = active.length
    ? Math.round(active.reduce((sum, plan) => sum + Number(plan.monthlyPrice), 0) / active.length)
    : 0;
  const assignments = filtered.reduce((sum, plan) => sum + plan._count.subscriptions, 0);
  const resultMessage = getResultMessage(resultado);
  const filters = [
    { label: "Todos", value: "todos", count: matching.length },
    { label: "Activos", value: "activos", count: active.length },
    { label: "Inactivos", value: "inactivos", count: matching.length - active.length },
  ];

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1>Planes</h1>
        <div className={styles.actions}>
          <Link className={styles.secondary} href="/suscripciones">Suscripciones</Link>
          {!full && <Link className={styles.primary} href="/planes/nuevo">Nuevo plan</Link>}
          {full && plans.some(plan => plan.active) && (
            <Link className={styles.primary} href="/suscripciones/nuevo">Asignar plan</Link>
          )}
        </div>
      </header>
      {full && (
        <p role="status" className={styles.notice}>
          Todos los tipos de plan están en uso. Edita o activa un plan del catálogo para asignarlo a otro cliente.
        </p>
      )}
      {resultMessage && <div role="status" className={styles.success}>{resultMessage}</div>}
      <nav className={styles.summary} aria-label="Filtros de planes">
        {filters.map(filter => (
          <Link key={filter.value} aria-current={filter.value === activeStatus ? "page" : undefined}
            href={serviceFilterUrl("/planes", filter.value, query)}>
            {filter.label}<strong>{filter.count}</strong>
          </Link>
        ))}
        <div>Promedio mensual neto de activos<strong>{formatCurrency(average)}</strong></div>
      </nav>
      <section className={styles.panel}>
        <div className={styles.listHeader}>
          <h2>Catálogo <span>{filtered.length} · {assignments} {assignments === 1 ? "suscripción" : "suscripciones"}</span></h2>
          <ServiceFilters path="/planes" filters={filters} selected={activeStatus} search={query}
            placeholder="Nombre, tipo o descripción" />
        </div>
        {!filtered.length ? (
          <p className={styles.empty}>{plans.length ? "Sin planes para esta búsqueda." : "Crea el primer plan para asignarlo a un cliente."}</p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Plan</th>
                <th className={styles.amount}>Mensual neto</th>
                <th>Soporte</th>
                <th>Suscripciones</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(plan => (
                <tr key={plan.id}>
                  <td className={styles.name}>
                    <strong>{plan.name}</strong>
                    {plan.description ? (
                      <details>
                        <summary>{planTypeLabels[plan.type]}</summary>
                        <small>{plan.description}</small>
                      </details>
                    ) : <small>{planTypeLabels[plan.type]}</small>}
                  </td>
                  <td className={styles.amount} data-label="Mensual neto">
                    <strong>{formatCurrency(Number(plan.monthlyPrice))}</strong>
                  </td>
                  <td data-label="Soporte">
                    {plan.includedRequests > 0
                      ? `${plan.includedRequests} ${plan.includedRequests === 1 ? "solicitud" : "solicitudes"} por período`
                      : "Se cotiza por separado"}
                    <small>{plan.responseHours ? `Respuesta en ${plan.responseHours} h` : "Plazo por definir"}</small>
                  </td>
                  <td data-label="Suscripciones">
                    <Link className={styles.link} href={`/suscripciones?plan=${encodeURIComponent(plan.id)}`}
                      aria-label={`Ver suscripciones de ${plan.name} (${plan._count.subscriptions})`}>
                      Ver ({plan._count.subscriptions})
                    </Link>
                  </td>
                  <td className={styles.stateCell}>
                    <span className={styles.state} data-state={plan.active ? "ACTIVE" : "INACTIVE"}>
                      {plan.active ? "Activo" : "Inactivo"}
                    </span>
                  </td>
                  <td>
                    <div className={styles.actions}>
                      {plan.active && <Link className={styles.primary} href={`/suscripciones/nuevo?plan=${plan.id}`}>Asignar</Link>}
                      <Link className={styles.link} href={`/planes/${plan.id}/editar`}>Editar</Link>
                      <form action={togglePlanStatus.bind(null, plan.id)}>
                        <button type="submit" className={styles.toggle}>{plan.active ? "Desactivar" : "Activar"}</button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className={styles.note}>
        Al desactivar un plan, las suscripciones existentes siguen vigentes y se bloquean las nuevas asignaciones.
      </p>
    </main>
  );
}
