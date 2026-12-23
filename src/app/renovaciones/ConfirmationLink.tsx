import Link from "next/link";
import { prisma } from "@/lib/prisma";
import styles from "./renovaciones.module.css";

export default async function ConfirmationLink({ id, clientId }: { id?: string; clientId?: string }) {
  if (typeof id !== "string" || !/^renewal-confirmation:[\w-]{1,128}$/.test(id)) return null;
  const entry = await prisma.activityLog.findFirst({
    where: { id, clientId, entityType: "Renewal", action: { startsWith: "RENEWAL_CONFIRMATION_" } },
    select: { clientId: true, createdAt: true },
  });
  if (!entry?.clientId) return null;
  const params = new URLSearchParams({
    vista: "correos", clase: "renovacion", antes: `${entry.createdAt.getTime() + 1}~${id}`,
  });
  return (
    <Link href={`/clientes/${entry.clientId}?${params}#correo-${id}`} className={styles.textLink} prefetch={false}>
      Ver confirmación
    </Link>
  );
}
