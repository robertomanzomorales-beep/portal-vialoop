import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import ClientEditor, { ImplementationFields } from "../ClientEditor";
import { chileDateKey } from "../client-view";
import ClientIcon from "../ClientIcon";
import styles from "../clientes.module.css";

export default async function NewClientPage() {
  const [user, teamMembers] = await Promise.all([
    requireUser(),
    prisma.user.findMany({
      where: {
        active: true,
        role: { in: ["ADMIN", "COLLABORATOR"] },
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  return (
    <main className={`${styles.page} ${styles.editPage}`}>
      <header className={styles.editHeader}>
        <Link className={styles.directoryLink} href="/clientes">
          <ClientIcon name="back" />Clientes
        </Link>
        <h1>Nuevo cliente</h1>
      </header>

      <ClientEditor>
        <section className={styles.formSection}>
          <div className={styles.sectionHeader}>
            <div>
              <h2>Empresa</h2>
              <p>Si el cliente ya tiene una ficha, el RUT permite identificarla.</p>
            </div>
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Razón social *</span>
              <input
                type="text"
                name="businessName"
                placeholder="Ej. Transportes Ejemplo SpA"
                required
              />
            </label>

            <label className={styles.field}>
              <span>Nombre de fantasía</span>
              <input
                type="text"
                name="tradeName"
                placeholder="Ej. Transportes Ejemplo"
              />
            </label>

            <label className={styles.field}>
              <span>RUT</span>
              <input
                type="text"
                name="rut"
                placeholder="76.123.456-7"
              />
            </label>

            <label className={styles.field}>
              <span>Ciudad</span>
              <input
                type="text"
                name="city"
                placeholder="Calama"
              />
            </label>

            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>Dirección</span>
              <input
                type="text"
                name="address"
                placeholder="Dirección comercial"
              />
            </label>
          </div>
        </section>

        <section className={styles.formSection}>
          <div className={styles.sectionHeader}>
            <div>
              <h2>Contacto principal</h2>
              <p>La bienvenida se prepara con este nombre y correo. Puedes editarla antes de enviarla.</p>
            </div>
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Nombre del contacto</span>
              <input
                type="text"
                name="mainContactName"
                placeholder="Nombre y apellido"
              />
            </label>

            <label className={styles.field}>
              <span>Correo electrónico</span>
              <input
                type="email"
                name="email"
                placeholder="contacto@empresa.cl"
              />
            </label>

            <label className={styles.field}>
              <span>Teléfono</span>
              <input
                type="tel"
                name="phone"
                placeholder="+56 9 1234 5678"
              />
            </label>
          </div>
        </section>

        <section className={styles.formSection}>
          <div className={styles.sectionHeader}>
            <div>
              <h2>Nuestra operación</h2>
              <p>Si el cliente está cotizando, desmarca la casilla. Podrás iniciar la implementación después, desde Tareas.</p>
            </div>
          </div>

          <ImplementationFields today={chileDateKey()} currentUserId={user.id} teamMembers={teamMembers} />
        </section>

        <section className={styles.formSection}>
          <div className={styles.sectionHeader}>
            <div>
              <h2>Contexto comercial</h2>
              <p>Estas observaciones solo serán visibles para Vialoop.</p>
            </div>
          </div>

          <label className={styles.field}>
            <span>Observaciones</span>
            <textarea
              name="internalNotes"
              rows={3}
              placeholder="Antecedentes comerciales, servicios contratados o información relevante."
            />
          </label>
        </section>

        <footer className={styles.formFooter}>
          <Link className={styles.secondaryButton} href="/clientes">
            Cancelar
          </Link>

          <div className={styles.formFooterActions}>
            <button
              className={styles.secondaryButton}
              name="nextAction"
              type="submit"
              value="detail"
            >
              Guardar ficha
            </button>

            <button
              className={styles.primaryButton}
              name="nextAction"
              type="submit"
              value="welcome"
            >
              Guardar y preparar bienvenida
            </button>
          </div>
        </footer>
      </ClientEditor>
    </main>
  );
}
