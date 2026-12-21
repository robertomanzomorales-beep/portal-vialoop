"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

function finish(result: string): never {
  revalidatePath("/");
  revalidatePath("/equipo");
  revalidatePath("/solicitudes");
  redirect("/equipo?resultado=" + result);
}

export async function createTeamMember(formData: FormData) {
  const administrator = await requireAdmin();
  const name = formData.get("name");
  const address = formData.get("email");
  const role = formData.get("role");
  const email = typeof address === "string" ? address.trim().toLowerCase() : "";
  if (typeof name !== "string" || !name.trim() || name.trim().length > 120) return "Ingresa el nombre del integrante.";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Ingresa un correo válido.";
  if (role !== "ADMIN" && role !== "COLLABORATOR") return "Selecciona un rol válido.";

  const duplicate = "Ya existe un usuario registrado con ese correo electrónico.";
  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true },
  });
  if (existing) return duplicate;

  try {
    await prisma.$transaction(async (tx) => {
      const member = await tx.user.create({
        data: { name: name.trim(), email, role, active: true },
        select: { id: true, name: true },
      });
      await tx.activityLog.create({
        data: {
          userId: administrator.id,
          action: "TEAM_MEMBER_CREATED",
          entityType: "User",
          entityId: member.id,
          description: administrator.name + " registró a " + member.name + " como " +
            (role === "ADMIN" ? "administrador." : "colaborador."),
          metadata: { createdUserId: member.id, name: member.name, email, role, active: true },
        },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return duplicate;
    throw error;
  }
  return finish("creado");
}

export async function setTeamMemberStatus(userId: string, active: boolean) {
  const administrator = await requireAdmin();
  if (typeof active !== "boolean") return "Selecciona un estado válido.";
  if (administrator.id === userId && !active) return "Tu cuenta debe permanecer activa.";
  try {
    const issue = await prisma.$transaction(async (tx) => {
      const member = await tx.user.findFirst({
        where: { id: userId, role: { in: ["ADMIN", "COLLABORATOR"] } },
        select: { id: true, name: true, email: true, role: true, active: true },
      });
      if (!member) return "Este integrante ya no está disponible.";
      if (member.active === active) return null;
      if (!active && member.role === "ADMIN") {
        const admins = await tx.user.count({ where: { role: "ADMIN", active: true } });
        if (admins <= 1) return "Debe quedar al menos un administrador activo.";
      }
      await tx.user.update({ where: { id: member.id }, data: { active } });
      await tx.activityLog.create({
        data: {
          userId: administrator.id,
          action: active ? "TEAM_MEMBER_ACTIVATED" : "TEAM_MEMBER_DEACTIVATED",
          entityType: "User",
          entityId: member.id,
          description: administrator.name + (active ? " activó" : " desactivó") + " la cuenta de " + member.name + ".",
          metadata: { affectedUserId: member.id, email: member.email, role: member.role, active },
        },
      });
      return null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (issue) return issue;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return "Otra persona modificó el equipo. Actualiza la página para ver su cambio.";
    }
    throw error;
  }
  return finish(active ? "activado" : "desactivado");
}
