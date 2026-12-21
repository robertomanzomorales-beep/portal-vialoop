import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { setTeamMemberStatus } from "./actions";
import TeamForm from "./TeamForm";
import styles from "./equipo.module.css";

const resultMessages = new Map([
  ["creado", "Integrante registrado. Ya puedes asignarle solicitudes."],
  ["activado", "Integrante activado."],
  ["desactivado", "Integrante desactivado. Sus solicitudes conservan el responsable hasta que las reasignes."],
]);
const dateFormat = new Intl.DateTimeFormat("es-CL", { dateStyle: "short", timeZone: "America/Santiago" });

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string; error?: string }>;
}) {
  const administrator = await requireAdmin();
  const { resultado, error } = await searchParams;
  const users = await prisma.user.findMany({
    where: { role: { in: ["ADMIN", "COLLABORATOR"] } },
    orderBy: [{ active: "desc" }, { name: "asc" }],
    select: {
      id: true, name: true, email: true, role: true, active: true, createdAt: true,
      _count: { select: { assignedRequests: true, createdRequests: true } },
    },
  });
  const active = users.filter((user) => user.active);
  const admins = active.filter((user) => user.role === "ADMIN").length;
  const assigned = users.reduce((sum, user) => sum + user._count.assignedRequests, 0);
  const message = resultMessages.get(resultado ?? "");

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1>Equipo</h1>
          <p>{active.length} de {users.length} integrantes activos · {admins} con rol de administrador</p>
        </div>
        <div className={styles.headerActions}>
          <Link className={styles.secondaryButton} href="/">Volver al dashboard</Link>
          <Link className={styles.primaryButton} href="/equipo/nuevo">Nuevo integrante</Link>
        </div>
      </header>
      {message && <p role="status" className={styles.successMessage}>{message}</p>}
      {error === "cuenta-propia" && <p role="alert" className={styles.warningMessage}>Tu cuenta debe permanecer activa.</p>}
      {error === "ultimo-administrador" && <p role="alert" className={styles.warningMessage}>Debe quedar al menos un administrador activo.</p>}
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <h2>Integrantes del equipo</h2>
          <Link href="/solicitudes">{assigned} solicitudes asignadas</Link>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Integrante</th>
              <th>Rol</th>
              <th>Estado</th>
              <th>Asignadas</th>
              <th>Creadas</th>
              <th>Registro</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td className={styles.memberCell}>
                  <strong>{user.name}</strong>
                  <span>{user.email}</span>
                </td>
                <td>{user.role === "ADMIN" ? "Administrador" : "Colaborador"}</td>
                <td className={user.active ? styles.statusActive : styles.statusInactive}>{user.active ? "Activo" : "Inactivo"}</td>
                <td data-label="Asignadas">{user._count.assignedRequests}</td>
                <td data-label="Creadas">{user._count.createdRequests}</td>
                <td data-label="Registro">{dateFormat.format(user.createdAt)}</td>
                <td>
                  {user.id === administrator.id ? <span>Tu cuenta</span> : (
                    <TeamForm
                      key={String(user.active)}
                      action={setTeamMemberStatus.bind(null, user.id, !user.active)}
                      label={user.active ? "Desactivar" : "Activar"}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
