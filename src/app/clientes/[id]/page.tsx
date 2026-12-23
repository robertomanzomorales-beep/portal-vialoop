import Link from "next/link";
import { notFound } from "next/navigation";
import ClientMailHistory from "@/app/hosting/correos/ClientMailHistory";
import HostingEmailComposer from "@/app/hosting/correos/HostingEmailComposer";
import MailWorkspace from "@/app/hosting/correos/MailWorkspace";
import { mailFilters, recoverHostingDraft, type MailSearch } from "@/lib/mail-history";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseScheduledTaskMetadata } from "@/lib/scheduled-task";
import ClientTasks from "../ClientTasks";
import DeleteClientButton from "../DeleteClientButton";
import WelcomeEmailComposer from "../WelcomeEmailComposer";
import { clientLabels, closedRequests, directoryQuery, formatDate, type DirectoryFilters } from "../client-view";
import styles from "../clientes.module.css";
import ClientIcon from "../ClientIcon";
import ClientActions from "./ClientActions";
import ClientProfile from "./ClientProfile";
import ClientRequests from "./ClientRequests";
import ClientSales from "./ClientSales";

export const maxDuration = 60;

type ClientDetailPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<DirectoryFilters & MailSearch & { bienvenida?: string; resultado?: string; confirmacion?: string; vista?: string }>;
};

function clientView(vista?: string) {
  switch (vista) {
    case "operacion":
    case "tareas":
      return "tareas";
    case "correos":
    case "solicitudes":
      return vista;
    case "comercial":
    case "finanzas":
    case "movimientos":
      return "movimientos";
    default:
      return "ficha";
  }
}

export default async function ClientDetailPage({ params, searchParams }: ClientDetailPageProps) {
  const [user, { id }, { bienvenida, resultado, confirmacion, vista, ...filters }] = await Promise.all([
    requireUser(), params, searchParams,
  ]);
  const view = bienvenida === "preparar" ? "correos" : clientView(vista);
  const client = await prisma.client.findUnique({
    where: { id },
    include: {
      _count: { select: {
        supportRequests: { where: { status: { notIn: closedRequests } } },
      } },
      activityLogs: {
        where: { entityType: "ScheduledTask", metadata: { path: ["workflow", "type"], equals: "CLIENT_ONBOARDING" } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { metadata: true },
      },
    },
  });
  if (!client) notFound();

  const name = client.tradeName || client.businessName;
  const service = parseScheduledTaskMetadata(client.activityLogs[0]?.metadata)?.workflow?.serviceName;
  const ficha = `/clientes/${id}`;
  const tab = (view?: string) => ficha + directoryQuery(filters, view);
  const mail = mailFilters(filters);
  const filteredHistory = Boolean(mail.filter || mail.search || mail.mailClass || mail.before);
  const recipient = { id, name, email: client.email ?? "", contactName: client.mainContactName ?? "" };
  const recovery = view === "correos" && typeof filters.recuperar === "string" ? filters.recuperar : "";
  const draft = recovery ? await recoverHostingDraft(recovery, id) : null;
  const requestCount = client._count.supportRequests;
  const createRequest = client.status === "ACTIVE" ? `/solicitudes/nuevo?cliente=${id}` : null;

  return (
    <main className={styles.page}>
      <header className={styles.clientWorkspaceHeader}>
        <div className={styles.clientIdentity}>
          <Link className={styles.directoryLink} href={`/clientes${directoryQuery(filters)}`}><ClientIcon name="back" />Clientes</Link>
          <div className={styles.clientTitleLine}>
            <h1>{name}</h1>
            <span className={`${styles.status} ${client.status === "ACTIVE" ? styles.statusActive : styles.statusInactive}`}>
              {clientLabels[client.status]}
            </span>
          </div>
        </div>
        <div className={styles.headerActions}>
          {view === "correos" ? (
            <a className={styles.primaryButton} href="#redactar"><ClientIcon name="mail" />Enviar correo</a>
          ) : (
            <Link className={styles.primaryButton} href={`${tab("correos")}#redactar`}>
              <ClientIcon name="mail" />Enviar correo
            </Link>
          )}
          <Link className={styles.secondaryButton} href={`/cotizaciones?cliente=${id}`}>Nueva cotización</Link>
          <ClientActions>
            <Link href={`/ventas?cliente=${id}`}>Registrar venta</Link>
            {createRequest && view !== "solicitudes" && <Link href={createRequest}>Crear solicitud</Link>}
            <Link href={`${tab("tareas")}#task-editor`}>Programar tarea</Link>
            <Link href={`/suscripciones/nuevo?cliente=${id}`}>Asignar plan</Link>
            <Link href={`${tab()}#acceso`}>Acceso a hosting</Link>
            {view !== "ficha" && <Link href={`${ficha}/editar${directoryQuery(filters)}`}>Editar ficha</Link>}
            {user.role === "ADMIN" && (
              <DeleteClientButton clientId={client.id} clientName={client.businessName} />
            )}
          </ClientActions>
        </div>
      </header>
      <nav aria-label="Historial del cliente" className={styles.workspaceNav}>
        <Link aria-current={view === "ficha" ? "page" : undefined} href={tab()}>Ficha</Link>
        {view === "correos" ? <a aria-current="page" href="#historial">Correos</a> : <Link href={tab("correos")}>Correos</Link>}
        <Link aria-current={view === "solicitudes" ? "page" : undefined} href={tab("solicitudes")}>
          Solicitudes{requestCount ? ` (${requestCount})` : ""}
        </Link>
        <Link aria-current={view === "tareas" ? "page" : undefined} href={tab("tareas")}>Tareas</Link>
        <Link aria-label="Ventas y cotizaciones" aria-current={view === "movimientos" ? "page" : undefined} href={tab("movimientos")}>
          Ventas<span className={styles.extraTabLabel}> y cotizaciones</span>
        </Link>
      </nav>

      {view === "ficha" && <ClientProfile admin={user.role === "ADMIN"} directory={directoryQuery(filters)} client={client} service={service} result={resultado} confirmationId={confirmacion} />}
      {view === "correos" && (
        <MailWorkspace
          key={id}
          embedded
          initialHistory={!recovery}
          composer={
            <HostingEmailComposer
              clients={[recipient]}
              initialClient={recipient}
              draft={draft}
              recoveryRequested={Boolean(recovery)}
              embedded
              historyHref={filteredHistory ? tab("correos") + "#historial" : undefined}
            />
          }
          history={
            <ClientMailHistory clientId={id} directory={directoryQuery(filters, "correos")} {...mail}>
              <ClientWelcome
                id={id}
                name={name}
                contact={recipient.contactName}
                email={recipient.email}
                service={service}
                open={bienvenida === "preparar"}
              />
            </ClientMailHistory>
          }
        />
      )}
      {view === "solicitudes" && <ClientRequests clientId={id} createHref={createRequest} />}
      {view === "tareas" && <ClientTasks client={{ id, name, service: service || "Servicio Vialoop" }} />}
      {view === "movimientos" && <ClientSales clientId={id} />}
    </main>
  );
}

async function ClientWelcome({
  id, name, contact, email, service, open,
}: {
  id: string;
  name: string;
  contact: string;
  email: string;
  service?: string;
  open: boolean;
}) {
  const [emails, project] = await Promise.all([
    prisma.activityLog.aggregate({
      where: { clientId: id, entityType: "ClientWelcomeEmail", action: "CLIENT_WELCOME_EMAIL_SENT" },
      _count: true,
      _max: { createdAt: true },
    }),
    service ? null : prisma.project.findFirst({
      where: { clientId: id },
      orderBy: { createdAt: "desc" },
      select: { name: true, websiteType: true },
    }),
  ]);
  return (
    <WelcomeEmailComposer
      clientId={id}
      clientName={name}
      contactName={contact}
      initialOpen={open}
      lastSentAt={emails._max.createdAt ? formatDate(emails._max.createdAt) : null}
      productName={service || project?.websiteType || project?.name || "Sitio web corporativo"}
      recipient={email}
      sentCount={emails._count}
    />
  );
}
