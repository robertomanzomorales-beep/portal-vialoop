import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { mailClasses, recoverHostingDraft, type MailClass } from "@/lib/mail-history";
import { prisma } from "@/lib/prisma";
import ClientMailHistory from "./ClientMailHistory";
import MailWorkspace from "./MailWorkspace";
import MailTest from "./MailTest";
import { testSenders } from "@/lib/mail-test";
import MailConnectionCheck from "./MailConnectionCheck";
import HostingEmailComposer from "./HostingEmailComposer";
import styles from "./correos.module.css";

export const maxDuration = 60;
export const metadata: Metadata = { title: "Correos de hosting" };

export default async function HostingEmailsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { cliente, recuperar, estado, antes, buscar, clase, alcance } = await searchParams;
  const clientId = typeof cliente === "string" && cliente ? cliente : undefined;
  const filter = estado === "fallidos" || estado === "pendientes" || estado === "enviados" ? estado : undefined;
  const mailClass = typeof clase === "string" && Object.hasOwn(mailClasses, clase) ? clase as MailClass : undefined;
  const search = typeof buscar === "string" ? buscar.trim().slice(0, 150) : "";
  const before = typeof antes === "string" ? antes : undefined;
  const draftId = typeof recuperar === "string" ? recuperar : undefined;

  const allClients = Boolean(clientId && alcance === "todos");

  const [records, draft] = await Promise.all([
    prisma.client.findMany({
      where: clientId ? { id: clientId } : { status: "ACTIVE" },
      orderBy: { businessName: "asc" },
      select: { id: true, businessName: true, tradeName: true, email: true, mainContactName: true },
    }),
    draftId ? recoverHostingDraft(draftId, clientId ?? null) : null,
  ]);
  const clients = records.map((record) => ({
    id: record.id,
    name: record.tradeName || record.businessName,
    email: record.email ?? "",
    contactName: record.mainContactName ?? "",
  }));
  const selectedClient = clients.find((client) => client.id === clientId);
  if (clientId && !selectedClient) notFound();

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <Link
            className={styles.textLink}
            href={clientId ? `/clientes/${clientId}?vista=correos` : "/clientes"}
          >
            ← {selectedClient?.name ?? "Clientes"}
          </Link>
          <h1>Correos de hosting</h1>
        </div>
        {user.role === "ADMIN" && (
          <div className={styles.mailTools}>
            <MailConnectionCheck />
            <MailTest email={user.email} senders={testSenders} />
          </div>
        )}
      </header>
      <MailWorkspace
        initialHistory={Boolean(!draftId && (filter || mailClass || search || before || allClients))}
        composer={
          <HostingEmailComposer
            key={clientId || "nuevo"}
            clients={clients}
            initialClient={selectedClient}
            draft={draft}
            recoveryRequested={Boolean(draftId)}
          />
        }
        history={
          <ClientMailHistory
            full
            clientId={clientId}
            clientName={selectedClient?.name}
            allClients={allClients}
            filter={filter}
            mailClass={mailClass}
            before={before}
            search={search}
          />
        }
      />
    </main>
  );
}
