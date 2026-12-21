import Link from "next/link";
import MailReader from "@/app/hosting/correos/MailReader";
import {
  formatDateTime, getStatusClass, getStatusLabel, latestRequestContact, mailSummary, requestNumber,
} from "@/app/solicitudes/request-view";
import support from "@/app/solicitudes/solicitudes.module.css";
import { maskMailCredentials } from "@/lib/mail-archive";
import { pendingMailActions } from "@/lib/mail-history";
import { prisma } from "@/lib/prisma";
import { closedRequests } from "../client-view";
import common from "../clientes.module.css";
import styles from "./client-requests.module.css";

export default async function ClientRequests({ clientId, createHref }: {
  clientId: string;
  createHref: string | null;
}) {
  const requests = await prisma.supportRequest.findMany({
    where: { clientId },
    orderBy: [{ updatedAt: "desc" }, { number: "desc" }],
    select: {
      id: true, number: true, subject: true, status: true, createdAt: true,
      project: { select: { clientId: true, domain: true, name: true } },
      assignedTo: { select: { name: true } },
      activityLogs: latestRequestContact(clientId),
    },
  });
  const open = requests.filter(request => !closedRequests.includes(request.status));
  const closed = requests.filter(request => closedRequests.includes(request.status));

  function row(request: (typeof requests)[number]) {
    const last = request.activityLogs[0];
    const date = last?.createdAt ?? request.createdAt;
    const pending = last && (pendingMailActions.includes(last.action) || last.action === "SUPPORT_REPLY_ACCEPTED");
    const review = pending || last?.action === "SUPPORT_REPLY_FAILED";
    const reply = !closedRequests.includes(request.status);
    const href = `/solicitudes/${request.id}`;
    const code = requestNumber(request.number);
    const subject = maskMailCredentials(request.subject);
    const project = request.project?.clientId === clientId ? request.project : null;

    return (
      <article className={styles.row} key={request.id}>
        <div className={styles.identity}>
          <Link href={href} prefetch={false} title="Ver solicitud"><span>{code}</span> {subject}</Link>
          <small>
            {project && `${project.domain || project.name} · `}
            {request.assignedTo?.name || "Sin asignar"}
          </small>
        </div>
        <span className={`${support.status} ${getStatusClass(request.status)}`}>{getStatusLabel(request.status)}</span>
        <div className={styles.contact}>
          <span className={review ? styles.attention : undefined}>{last ? mailSummary[last.action] : "Solicitud registrada"}</span>
          <time dateTime={date.toISOString()}>{formatDateTime(date)}</time>
        </div>
        {last?.action.startsWith("SUPPORT_REPLY_") && (
          <MailReader
            key={last.id + last.action}
            query={new URLSearchParams({ tipo: "correo", id: last.id, cliente: clientId }).toString()}
            subject={`${code} · ${subject}`}
          />
        )}
        <Link className={`${common.textLink} ${styles.action}`} prefetch={false}
          href={review || reply ? href + "#respuesta" : href}>
          {review ? "Revisar envío" : reply ? "Responder" : "Ver solicitud"}
        </Link>
      </article>
    );
  }

  return (
    <section className={common.detailPanel}>
      <div className={common.sectionHeading}>
        <h2>Solicitudes abiertas</h2>
        {createHref && <Link className={common.textLink} href={createHref}>Crear solicitud</Link>}
      </div>
      {open.length ? open.map(row) : <p className={common.inlineEmpty}>Sin solicitudes abiertas.</p>}
      {closed.length > 0 && (
        <details className={styles.archive} open={!open.length}>
          <summary>Solicitudes cerradas ({closed.length})</summary>
          {closed.map(row)}
        </details>
      )}
    </section>
  );
}
