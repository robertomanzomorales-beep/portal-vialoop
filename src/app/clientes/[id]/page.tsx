import Link from "next/link";
import { notFound } from "next/navigation";
import ClientMailHistory from "@/app/hosting/correos/ClientMailHistory";
import { requireUser } from "@/lib/auth";
import { grossFromNet, netFromGross } from "@/lib/monthly-financials";
import { prisma } from "@/lib/prisma";
import { parseQuotationMetadata } from "@/lib/quotation";
import { parseScheduledTaskMetadata } from "@/lib/scheduled-task";
import ClientTasks from "../ClientTasks";
import DeleteClientButton from "../DeleteClientButton";
import WelcomeEmailComposer from "../WelcomeEmailComposer";
import { chileDateKey, clientLabels, closedRequests, formatDate } from "../client-view";
import styles from "../clientes.module.css";
import ClientProfile from "./ClientProfile";

type ClientDetailPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ bienvenida?: string; resultado?: string; vista?: string }>;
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
  const [user, { id }, { bienvenida, resultado, vista }] = await Promise.all([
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
  const requestCount = client._count.supportRequests;

  return (
    <main className={styles.page}>
      <header className={styles.clientWorkspaceHeader}>
        <div className={styles.clientIdentity}>
          <Link className={styles.textLink} href="/clientes">← Clientes</Link>
          <div className={styles.clientTitleLine}>
            <h1>{name}</h1>
            <span className={`${styles.status} ${client.status === "ACTIVE" ? styles.statusActive : styles.statusInactive}`}>
              {clientLabels[client.status]}
            </span>
          </div>
        </div>
        <div className={styles.headerActions}>
          <Link className={styles.secondaryButton} href={`${ficha}/editar`}>Editar ficha</Link>
          <Link className={styles.primaryButton} href={`/hosting/correos?cliente=${id}`}>Enviar correo</Link>
        </div>
      </header>
      <nav aria-label="Acciones del cliente" className={styles.clientCommandActions}>
        <Link href={`/cotizaciones?cliente=${id}`}>Nueva cotización</Link>
        <Link href={`/ventas?cliente=${id}`}>Registrar venta</Link>
        <Link href={`/solicitudes/nuevo?cliente=${id}`}>Crear solicitud</Link>
        <Link href={`${ficha}?vista=tareas#task-editor`}>Programar tarea</Link>
        <Link href={`/suscripciones/nuevo?cliente=${id}`}>Asignar plan</Link>
      </nav>
      <nav aria-label="Historial del cliente" className={styles.workspaceNav}>
        <Link aria-current={view === "ficha" ? "page" : undefined} href={ficha}>Ficha</Link>
        <Link aria-current={view === "correos" ? "page" : undefined} href={`${ficha}?vista=correos`}>Correos</Link>
        <Link aria-current={view === "solicitudes" ? "page" : undefined} href={`${ficha}?vista=solicitudes`}>
          Solicitudes{requestCount ? ` (${requestCount})` : ""}
        </Link>
        <Link aria-current={view === "tareas" ? "page" : undefined} href={`${ficha}?vista=tareas`}>Tareas</Link>
        <Link aria-current={view === "movimientos" ? "page" : undefined} href={`${ficha}?vista=movimientos`}>
          Ventas y cotizaciones
        </Link>
      </nav>

      {view === "ficha" && (
        <>
          <ClientProfile client={client} service={service} result={resultado} />
          {user.role === "ADMIN" && (
            <div className={styles.deleteClient}>
              <DeleteClientButton clientId={client.id} clientName={client.businessName} />
            </div>
          )}
        </>
      )}
      {view === "correos" && (
        <div className={styles.clientPanels}>
          <ClientWelcome
            id={id}
            name={name}
            contact={client.mainContactName || ""}
            email={client.email || ""}
            service={service}
            open={bienvenida === "preparar"}
          />
          <ClientMailHistory clientId={id} />
        </div>
      )}
      {view === "solicitudes" && <ClientRequests clientId={id} />}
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
    <div className={styles.welcomeBar}>
      <h2>Correos de {name}</h2>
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
    </div>
  );
}

const requestLabels = {
  RECEIVED: "Recibida", UNDER_REVIEW: "En revisión", WAITING_FOR_CLIENT: "Esperando al cliente",
  APPROVED: "Aprobada", IN_PROGRESS: "En proceso", READY_FOR_REVIEW: "Lista para revisión",
  COMPLETED: "Completada", REJECTED: "Rechazada", OUT_OF_SCOPE: "Fuera de alcance",
};

async function ClientRequests({ clientId }: { clientId: string }) {
  const requests = await prisma.supportRequest.findMany({
    where: { clientId },
    orderBy: { updatedAt: "desc" },
    select: { id: true, number: true, subject: true, status: true, updatedAt: true, assignedTo: { select: { name: true } } },
  });

  return (
    <section className={styles.detailPanel}>
      <h2>Solicitudes de soporte</h2>
      {requests.length === 0 && <p className={styles.inlineEmpty}>Sin solicitudes registradas.</p>}
      {requests.map((request) => (
        <Link key={request.id} className={styles.serviceRow} href={`/solicitudes/${request.id}`}>
          <div>
            <strong>#{request.number} · {request.subject}</strong>
            <small>{request.assignedTo?.name || "Sin asignar"} · {formatDate(request.updatedAt)}</small>
          </div>
          <span>{requestLabels[request.status]}</span>
        </Link>
      ))}
    </section>
  );
}

const paymentLabels = {
  PENDING: "Pendiente", PAID: "Pagado", OVERDUE: "Vencido", CANCELLED: "Cancelado", REFUNDED: "Reembolsado",
};

const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP" });

async function ClientSales({ clientId }: { clientId: string }) {
  const [sales, payments, quotations] = await Promise.all([
    prisma.sale.findMany({
      where: { clientId },
      orderBy: [{ saleDate: "desc" }, { createdAt: "desc" }],
      select: {
        id: true, number: true, service: true, saleDate: true, status: true, netAmount: true,
        payments: { select: { amount: true, reference: true } },
      },
    }),
    prisma.payment.findMany({
      where: { clientId },
      orderBy: { createdAt: "desc" },
      select: { id: true, description: true, amount: true, paidAt: true, dueDate: true, status: true, notes: true, reference: true },
    }),
    prisma.activityLog.findMany({
      where: { clientId, entityType: "Quotation" },
      orderBy: { createdAt: "desc" },
      select: { id: true, metadata: true },
    }),
  ]);
  const today = chileDateKey();
  const references = new Set(sales
    .filter((sale) => sale.status === "ACTIVE")
    .flatMap((sale) => sale.payments.map((payment) => payment.reference)),
  );
  const servicePayments = payments.filter((payment) =>
    !references.has(`payment:${payment.id}`) && !payment.notes?.includes("[PRUEBA]"),
  );

  const movements = [
    ...sales.map((sale) => {
      const net = Number(sale.netAmount);
      const total = grossFromNet(net);
      const paid = sale.payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
      const balance = total - paid;
      return {
        id: sale.id,
        date: sale.saleDate,
        name: `Venta ${sale.number} · ${sale.service}`,
        href: `/ventas?periodo=${sale.saleDate.toISOString().slice(0, 7)}#venta-${sale.id}`,
        net, total,
        status: sale.status === "CANCELLED" ? "Anulada" : balance < 0 ? `Excedente ${money.format(-balance)}` :
          balance === 0 ? "Pagada" : `Saldo ${money.format(balance)}`,
      };
    }),
    ...servicePayments.map((payment) => {
      const total = Number(payment.amount);
      return {
        id: payment.id,
        date: payment.paidAt || payment.dueDate,
        name: payment.description,
        href: `/pagos?cobro=${payment.id}#pago-${payment.id}`,
        net: netFromGross(total),
        total,
        status: payment.dueDate && ["PENDING", "OVERDUE"].includes(payment.status)
          ? (payment.dueDate.toISOString().slice(0, 10) < today ? "Vencido" : "Pendiente")
          : paymentLabels[payment.status],
      };
    }),
  ].sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));

  return (
    <div className={styles.detailGrid}>
      <section className={styles.detailPanel}>
        <h2>Ventas y pagos</h2>
        {!movements.length && <p className={styles.inlineEmpty}>Sin movimientos registrados.</p>}
        {movements.map((movement) => (
          <Link className={styles.serviceRow} key={movement.id} href={movement.href}>
            <div>
              <strong>{movement.name}</strong>
              <small>
                {formatDate(movement.date)} · Neto {money.format(movement.net)} · IVA {money.format(movement.total - movement.net)}
              </small>
            </div>
            <div>
              <strong>{money.format(movement.total)}</strong>
              <small>{movement.status}</small>
            </div>
          </Link>
        ))}
      </section>
      <section className={styles.detailPanel}>
        <h2>Cotizaciones</h2>
        {!quotations.length && <p className={styles.inlineEmpty}>Sin cotizaciones registradas.</p>}
        {quotations.map((log) => {
          const quotation = parseQuotationMetadata(log.metadata);
          if (!quotation) return null;
          const paid = quotation.commercialStatus === "PAID" || payments.some((payment) =>
            payment.status === "PAID" && (payment.reference === `quotation:${log.id}` || payment.id === quotation.flowPaymentId),
          );
          const edit = `/cotizaciones?editar=${log.id}#envio`;
          const view = `/cotizaciones?folio=${log.id}#cotizacion-${log.id}`;
          const failed = !paid && quotation.commercialStatus !== "ACCEPTED" && quotation.emailStatus === "FAILED";
          let state = "Por confirmar";
          if (paid) state = "Pagada";
          else if (quotation.commercialStatus === "ACCEPTED") state = "Aceptada · pago pendiente";
          else if (quotation.commercialStatus === "REJECTED") state = "Rechazada";
          else if (failed) state = "Revisar envío";
          else if (quotation.emailStatus === "SENT") {
            state = quotation.validUntil && quotation.validUntil < today ? "Vencida" : "Por aceptar";
          }
          return (
            <div className={styles.serviceRow} key={log.id}>
              <div>
                <strong>
                  <Link className={styles.textLink} href={view}>{quotation.number}</Link>
                  {" · "}
                  <a href={`/api/cotizaciones/${log.id}/pdf`} target="_blank" rel="noreferrer">Ver PDF</a>
                </strong>
                <small>{quotation.referenceName || quotation.projectName}</small>
              </div>
              <div>
                <strong>{money.format(quotation.totalAmount)}</strong>
                <small><Link className={failed ? styles.overdue : styles.textLink} href={failed ? edit : view}>{state}</Link></small>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
