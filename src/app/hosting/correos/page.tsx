import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { mailFilters, recoverHostingDraft } from "@/lib/mail-history";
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
  const { cliente, recuperar, alcance, ...params } = await searchParams;
  const clientId = typeof cliente === "string" && cliente ? cliente : undefined;
  const { filter, mailClass, search, before } = mailFilters(params);
  const draftId = typeof recuperar === "string" ? recuperar : undefined;

  const allClients = Boolean(clientId && alcance === "todos");
  const filteredHistory = Boolean(filter || mailClass || search || before || allClients);
  const history = clientId ? `/hosting/correos?cliente=${clientId}#historial` : "/hosting/correos#historial";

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
        initialHistory={!draftId && filteredHistory}
        composer={
          <HostingEmailComposer
            key={clientId || "nuevo"}
            clients={clients}
            initialClient={selectedClient}
            draft={draft}
            recoveryRequested={Boolean(draftId)}
            historyHref={filteredHistory ? history : undefined}
          />
        }
        history={
          <ClientMailHistory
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
