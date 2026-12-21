import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import ClientTasks from "./ClientTasks";
import { getPendingRenewalIds, operationalRenewalSelect, operationalRenewalWhere } from "@/lib/operational-renewals";
import { chileDateKey, closedRequests } from "./client-view";
import ClientDirectory from "./ClientDirectory";
import ClientIcon from "./ClientIcon";
import { serviceDay } from "@/lib/subscription-renewals";
import styles from "./clientes.module.css";

type ClientsPageProps = {
  searchParams: Promise<{
    resultado?: string;
    cliente?: string;
    vista?: string;
  }>;
};

export default async function ClientsPage({ searchParams }: ClientsPageProps) {
  await requireUser();
  const { resultado, cliente, vista } = await searchParams;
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
          <Link className={styles.secondaryButton} href="/hosting/correos"><ClientIcon name="mail" />Enviar correo</Link>
          <Link className={styles.primaryButton} href="/clientes/nuevo"><ClientIcon name="plus" />Nuevo cliente</Link>
        </div>
      </header>
      <nav aria-label="Clientes" className={styles.workspaceNav}>
        <Link aria-current={!showTasks ? "page" : undefined} href="/clientes">Directorio</Link>
        <Link href="/hosting/correos#historial">Correos de hosting</Link>
        <Link href="/solicitudes">Solicitudes</Link>
        <Link aria-current={showTasks ? "page" : undefined} href="/clientes?vista=tareas">Tareas</Link>
      </nav>
      {showTasks ? <ClientTasks /> : <Directory />}
    </main>
  );
}

async function Directory() {
  const clients = await prisma.client.findMany({
    orderBy: [{ businessName: "asc" }, { id: "asc" }],
    select: {
      id: true,
      businessName: true,
      tradeName: true,
      rut: true,
      mainContactName: true,
      email: true,
      phone: true,
      status: true,
      projects: { select: { domain: true } },
      renewals: {
        where: operationalRenewalWhere,
        orderBy: { dueDate: "asc" },
        select: operationalRenewalSelect,
      },
      _count: {
        select: { supportRequests: { where: { status: { notIn: closedRequests } } } },
      },
    },
  });
  const pending = await getPendingRenewalIds(clients.flatMap((client) => client.renewals));
  const directory = clients.map(({ renewals, projects, _count, ...client }) => {
    return {
      ...client,
      domains: projects.flatMap(({ domain }) => domain ? [domain] : []),
      openRequests: _count.supportRequests,
      renewals: renewals.filter(row => pending.has(row.id)).map(row => ({
        id: row.id,
        date: serviceDay(row.dueDate),
        type: row.type,
      })),
    };
  });
  return <ClientDirectory clients={directory} today={chileDateKey()} />;
}
