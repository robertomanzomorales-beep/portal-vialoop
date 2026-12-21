"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, requireUser } from "@/lib/auth";
import type { Prisma } from "@/generated/prisma/client";
import { hasHostingAccessData } from "@/lib/hosting-access";
import { credentialId, readHostingPassword } from "@/lib/hosting-credentials";
import { prisma } from "@/lib/prisma";
import { HostingInputError, hostingInput, hostingRecord, persistHostingAccess } from "./hosting-store";

async function lockAccount(tx: Prisma.TransactionClient, clientId: string, projectId: string | null) {
  if (typeof clientId !== "string" || !clientId ||
      (projectId !== null && (typeof projectId !== "string" || !projectId))) {
    throw new HostingInputError("Selecciona el cliente y su servicio.");
  }
  const clients = await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId} FOR UPDATE`;
  if (!Array.isArray(clients) || !clients.length) throw new HostingInputError("Esta ficha ya no está disponible.");
  if (projectId) {
    const project = await tx.project.findFirst({ where: { id: projectId, clientId }, select: { id: true } });
    if (!project) throw new HostingInputError("El servicio ya no pertenece a este cliente.");
  }
}

export async function saveHostingAccess(clientId: string, projectId: string | null, data: FormData) {
  const user = await requireUser();
  try {
    const input = hostingInput(data);
    if (!data.get("hostingAccessVersion") && !hasHostingAccessData(input)) {
      return "Ingresa el enlace de cPanel, el usuario o un dato de la cuenta.";
    }
    await prisma.$transaction(async tx => {
      await lockAccount(tx, clientId, projectId);
      await persistHostingAccess(tx, user, clientId, projectId, input, data);
    });
  } catch (error) {
    return error instanceof HostingInputError ? error.message : "No se pudo guardar el acceso. Inténtalo nuevamente.";
  }
  revalidatePath(`/clientes/${clientId}`, "layout");
  return null;
}

export async function showHostingPassword(clientId: string, projectId: string | null, version: string) {
  const user = await requireAdmin();
  return prisma.$transaction(async tx => {
    await lockAccount(tx, clientId, projectId);
    const latest = await tx.activityLog.findFirst(hostingRecord(clientId, projectId));
    if (!latest || latest.id !== version) return null;

    const id = credentialId(clientId, projectId);
    const stored = await tx.activityLog.findFirst({
      where: { id, clientId, projectId, entityType: "HostingCredential" },
      select: { metadata: true },
    });
    const metadata = stored?.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || typeof metadata.sealed !== "string") return null;
    const password = readHostingPassword(id, metadata.sealed);
    if (!password) return null;

    await tx.activityLog.create({
      data: {
        userId: user.id, clientId, projectId, entityType: "HostingCredentialView", entityId: projectId ?? clientId,
        action: "HOSTING_CREDENTIAL_VIEWED", description: "Consulta de contraseña de hosting.",
      },
    });
    return password;
  });
}
