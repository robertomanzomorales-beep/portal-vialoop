import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import ClientTasks from "./ClientTasks";
import {
  chileDateKey, clientLabels, closedRequests, formatDate, openRenewals, serviceLabels,
} from "./client-view";
import styles from "./clientes.module.css";

type ClientsPageProps = {
  searchParams: Promise<{
    q?: string;
    resultado?: string;
    cliente?: string;
    vista?: string;
  }>;
};

export default async function ClientsPage({ searchParams }: ClientsPageProps) {
  await requireUser();
  const { q, resultado, cliente, vista } = await searchParams;
  const showTasks = vista === "tareas";
  return (
    <main className={styles.page}>
      {resultado === "eliminado" && (
        <p className={styles.successMessage} role="status">
          {cliente || "El cliente"} fue eliminado correctamente.
        </p>
      )}
      <header className={styles.clientWorkspaceHeader}>
        <h1>Clientes</h1>
        <div className={styles.headerActions}>
          <Link className={styles.secondaryButton} href="/hosting/correos">Enviar correo</Link>
          <Link className={styles.primaryButton} href="/clientes/nuevo">Nuevo cliente</Link>
        </div>
      </header>
      <nav aria-label="Clientes" className={styles.workspaceNav}>
        <Link aria-current={!showTasks ? "page" : undefined} href="/clientes">Directorio</Link>
        <Link href="/hosting/correos#historial">Correos de hosting</Link>
        <Link href="/solicitudes">Solicitudes</Link>
        <Link aria-current={showTasks ? "page" : undefined} href="/clientes?vista=tareas">Tareas</Link>
      </nav>
      {showTasks ? <ClientTasks /> : <ClientDirectory query={q?.trim() ?? ""} />}
    </main>
  );
}

async function ClientDirectory({ query }: { query: string }) {
  const contains = { contains: query, mode: "insensitive" as const };
  const clients = await prisma.client.findMany({
    where: query ? {
      OR: [
        { businessName: contains },
        { tradeName: contains },
        { rut: contains },
        { mainContactName: contains },
        { email: contains },
        { projects: { some: { domain: contains } } },
      ],
    } : undefined,
    orderBy: { businessName: "asc" },
    select: {
      id: true,
      businessName: true,
      tradeName: true,
      rut: true,
      mainContactName: true,
      email: true,
      status: true,
      renewals: {
        where: { status: { in: openRenewals } },
        orderBy: { dueDate: "asc" },
        take: 1,
        select: { dueDate: true, type: true },
      },
      _count: {
        select: {
          supportRequests: { where: { status: { notIn: closedRequests } } },
        },
      },
    },
  });
  const today = chileDateKey();
  const activeCount = clients.filter(({ status }) => status === "ACTIVE").length;

  return (
    <section className={styles.panel}>
      <div className={styles.panelHeader}>
        <div>
          <h2>{query ? "Resultados de búsqueda" : "Directorio"}</h2>
          <p>{clients.length} en total · {activeCount} activos</p>
        </div>
        <form className={styles.searchForm} method="get">
          <label>
            <span className={styles.srOnly}>Buscar cliente</span>
            <input
              defaultValue={query}
              key={query}
              name="q"
              placeholder="Empresa, dominio, RUT, contacto o correo"
              type="search"
            />
          </label>
          <button type="submit">Buscar</button>
          {query && <Link className={styles.clearSearch} href="/clientes">Limpiar</Link>}
        </form>
      </div>
      {clients.length === 0 ? (
        <div className={styles.emptyState}>
          <h3>{query ? "Sin resultados para esta búsqueda" : "Todavía no hay clientes registrados"}</h3>
          <Link className={styles.secondaryButton} href={query ? "/clientes" : "/clientes/nuevo"}>
            {query ? "Ver todos" : "Crear primer cliente"}
          </Link>
        </div>
      ) : (
        <div className={styles.tableWrapper}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Empresa</th>
                <th>Contacto</th>
                <th>Próximo vencimiento</th>
                <th>Solicitudes abiertas</th>
                <th>Estado</th>
                <th aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {clients.map((client) => {
                const ficha = `/clientes/${client.id}`;
                const renewal = client.renewals[0];
                const overdue = renewal && renewal.dueDate.toISOString().slice(0, 10) < today;
                return (
                  <tr key={client.id}>
                    <td>
                      <Link className={styles.companyLink} href={ficha}>
                        <div className={styles.companyCell}>
                          <div>
                            <strong>{client.tradeName || client.businessName}</strong>
                            <span>{client.tradeName ? client.businessName : client.rut}</span>
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td>
                      <strong className={styles.contactName}>{client.mainContactName ?? "Sin contacto"}</strong>
                      <span className={styles.secondaryText}>{client.email ?? "Sin correo"}</span>
                    </td>
                    <td>
                      {renewal ? (
                        <Link href={`${ficha}#renovaciones`} className={overdue ? styles.overdue : styles.textLink}>
                          {overdue ? "Vencido · " : ""}{formatDate(renewal.dueDate)}
                          <span className={styles.secondaryText}>{serviceLabels[renewal.type]}</span>
                        </Link>
                      ) : "—"}
                    </td>
                    <td>
                      <Link className={styles.textLink} href={`${ficha}?vista=solicitudes`}>
                        {client._count.supportRequests}
                      </Link>
                    </td>
                    <td>
                      <span className={`${styles.status} ${client.status === "ACTIVE" ? styles.statusActive : styles.statusInactive}`}>
                        {clientLabels[client.status]}
                      </span>
                    </td>
                    <td>
                      <div className={styles.rowActions}>
                        <Link className={styles.textLink} href={`/hosting/correos?cliente=${client.id}`}>Enviar correo</Link>
                        <Link className={styles.viewButton} href={ficha}>Ver ficha</Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
