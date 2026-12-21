import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { mailClasses, recoverHostingDraft, type MailClass } from "@/lib/mail-history";
import { prisma } from "@/lib/prisma";
import ClientMailHistory from "./ClientMailHistory";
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
  const { cliente, recuperar, estado, antes, buscar, clase } = await searchParams;
  const clientId = typeof cliente === "string" && cliente ? cliente : undefined;
  const filter = estado === "fallidos" || estado === "pendientes" || estado === "enviados" ? estado : undefined;
  const mailClass = typeof clase === "string" && Object.hasOwn(mailClasses, clase) ? clase as MailClass : undefined;
  const search = typeof buscar === "string" ? buscar.trim().slice(0, 150) : "";
  const before = typeof antes === "string" ? antes : undefined;
  const draftId = typeof recuperar === "string" ? recuperar : undefined;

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
        <div className={styles.headerActions}>
          {user.role === "ADMIN" && <MailConnectionCheck />}
          <a className={styles.textLink} href="#historial">Ver historial</a>
        </div>
      </header>
      <HostingEmailComposer
        key={`${clientId ?? "nuevo"}-${draftId ?? ""}`}
        clients={clients}
        initialClient={selectedClient}
        draft={draft}
        recoveryRequested={Boolean(draftId)}
      />
      <ClientMailHistory clientId={clientId} full filter={filter} mailClass={mailClass} before={before} search={search} />
    </main>
  );
}
