import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/lib/auth";
import {
  accessFields, hasHostingAccessData, panelAddress, parseHostingAccessMetadata,
  type HostingDetails,
} from "@/lib/hosting-access";
import { credentialId, sealHostingPassword } from "@/lib/hosting-credentials";

export class HostingInputError extends Error {}

export const latestHostingAccess = {
  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  select: { id: true, metadata: true },
  take: 1,
} satisfies Prisma.ActivityLogFindManyArgs;

export function hostingRecord(clientId: string, projectId: string | null) {
  return {
    ...latestHostingAccess,
    where: { clientId, projectId, entityType: "HostingAccess", ...(projectId ? {} : { entityId: clientId }) },
  };
}

export function accessForDisplay(metadata: unknown, admin: boolean) {
  const details = parseHostingAccessMetadata(metadata);
  if (!details) return null;
  return {
    ...details,
    panelUrl: panelAddress(details.panelUrl),
    ...(admin ? {} : { credentialReference: "", notes: "", recoveryEmail: "" }),
  };
}

export function hostingInput(form: FormData): HostingDetails {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const url = text("hostingPanelUrl");
  const panelUrl = panelAddress(url);
  if (url && !panelUrl) throw new HostingInputError("Ingresa la dirección del panel sin usuario ni contraseña.");
  const recoveryEmail = text("hostingRecoveryEmail");
  if (recoveryEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recoveryEmail)) {
    throw new HostingInputError("Revisa el correo de recuperación.");
  }
  return {
    panelUrl,
    username: text("hostingUsername"),
    server: text("hostingServer"),
    accountReference: text("hostingAccountReference"),
    recoveryEmail,
    credentialReference: text("hostingCredentialReference"),
    notes: text("hostingAccessNotes"),
  };
}

// Both forms lock the client before checking the latest version for this service.
export async function persistHostingAccess(
  tx: Prisma.TransactionClient, user: CurrentUser, clientId: string, projectId: string | null,
  input: HostingDetails, form: FormData,
) {
  const existing = await tx.activityLog.findFirst(hostingRecord(clientId, projectId));
  const previous = parseHostingAccessMetadata(existing?.metadata);
  if ((existing?.id ?? "") !== form.get("hostingAccessVersion")) {
    throw new HostingInputError("El acceso cambió en otra ventana. Abre la ficha actualizada antes de guardar.");
  }

  const password = form.get("hostingPassword");
  const remove = form.get("removeHostingPassword") === "on";
  if (user.role !== "ADMIN") {
    if (password || remove || previous?.hasPassword) {
      throw new HostingInputError("Solo un administrador puede modificar un acceso con contraseña.");
    }
    input.credentialReference = previous?.credentialReference ?? "";
    input.notes = previous?.notes ?? "";
    input.recoveryEmail = previous?.recoveryEmail ?? "";
  }
  if (password && (typeof password !== "string" || password.length > 1024 || remove)) {
    throw new HostingInputError("Para reemplazar la contraseña escribe la nueva y desmarca la opción de eliminar.");
  }
  const hasPassword = !remove && Boolean(password || previous?.hasPassword);
  if (hasPassword && !input.username) {
    throw new HostingInputError("Indica el usuario de cPanel para conservar la contraseña.");
  }

  const changed = accessFields.some(key => input[key] !== (previous?.[key] ?? ""));
  if (!changed && !password && !remove) return;

  // Only the current ciphertext is kept. The access history never contains a password.
  const id = credentialId(clientId, projectId);
  const entityId = projectId ?? clientId;
  if (typeof password === "string" && password) {
    const data = {
      userId: user.id, clientId, projectId, entityId, entityType: "HostingCredential",
      action: "HOSTING_CREDENTIAL_STORED", metadata: { sealed: sealHostingPassword(id, password) },
    };
    await tx.activityLog.upsert({ where: { id }, create: { id, ...data }, update: data });
  } else if (remove) {
    await tx.activityLog.deleteMany({ where: { id, clientId, projectId, entityType: "HostingCredential" } });
  }

  await tx.activityLog.create({
    data: {
      userId: user.id, clientId, projectId, entityId,
      entityType: "HostingAccess", action: "HOSTING_ACCESS_UPDATED",
      description: hasHostingAccessData(input) ? "Acceso a hosting actualizado." : "Datos de acceso a hosting retirados.",
      metadata: { ...input, hasPassword, updatedAt: new Date().toISOString(), updatedBy: user.name },
    },
  });
}
