import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { createTeamMember } from "../actions";
import TeamForm from "../TeamForm";
import styles from "../equipo.module.css";

export default async function NewTeamMemberPage() {
  await requireAdmin();
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1>Registrar integrante</h1>
        <Link className={styles.secondaryButton} href="/equipo">Volver al equipo</Link>
      </header>
      <TeamForm action={createTeamMember} label="Guardar integrante">
        <label className={styles.field}>
          <span>Nombre completo *</span>
          <input maxLength={120} name="name" placeholder="Nombre y apellido" required />
        </label>
        <label className={styles.field}>
          <span>Correo electrónico *</span>
          <input maxLength={254} name="email" autoComplete="off" placeholder="correo@vialoop.cl" required type="email" />
        </label>
        <label className={styles.field}>
          <span>Rol interno *</span>
          <select name="role" defaultValue="COLLABORATOR" required>
            <option value="COLLABORATOR">Colaborador</option>
            <option value="ADMIN">Administrador</option>
          </select>
          <small>El administrador también puede gestionar el equipo.</small>
        </label>
        <p>Podrás asignarle solicitudes de inmediato. El acceso al portal requiere configurar una contraseña por separado.</p>
      </TeamForm>
    </main>
  );
}
