import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import ClientIcon from "../../ClientIcon";
import { directoryQuery, type DirectoryFilters, openRenewals, serviceLabels } from "../../client-view";
import { parseHostingAccessMetadata } from "@/lib/hosting-access";
import { prisma } from "@/lib/prisma";
import ClientEditor from "../../ClientEditor";
import styles from "../../clientes.module.css";

type EditClientPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<DirectoryFilters & { proyecto?: string; renovacion?: string }>;
};

function formatDateForInput(date: Date | null | undefined) {
  return date?.toISOString().slice(0, 10) ?? "";
}

function formatAmountForInput(value: unknown) {
  if (value === null || value === undefined) {
    return "";
  }

  const amount = Number(value);

  return Number.isFinite(amount) ? String(amount) : "";
}

export default async function EditClientPage({
  params, searchParams,
}: EditClientPageProps) {
  await requireUser();
  const [{ id }, { proyecto, renovacion, ...filters }] = await Promise.all([params, searchParams]);
  const client = await prisma.client.findUnique({
    where: { id },
    include: {
      projects: { orderBy: { createdAt: "desc" } },
      renewals: {
        where: { status: { in: openRenewals }, subscriptionId: null },
        orderBy: { dueDate: "asc" },
      },
    },
  });
  if (!client) notFound();

  const requested = client.renewals.find((item) => item.id === renovacion);
  if (renovacion && renovacion !== "nueva" && !requested) notFound();
  const projectId = requested ? requested.projectId : proyecto ?? client.projects[0]?.id;
  const mainProject = client.projects.find((project) => project.id === projectId);
  if (projectId && projectId !== "nuevo" && !mainProject) notFound();

  const projectRenewals = client.renewals.filter((item) =>
    projectId !== "nuevo" && item.projectId === (mainProject?.id ?? null),
  );
  const hosting = projectRenewals.find((item) => item.type === "HOSTING");
  const mainRenewal = renovacion === "nueva" ? null : requested ?? hosting;
  const defaultHosting = mainRenewal?.type === "HOSTING" || (!mainRenewal && !hosting);
  const hostingAccessLog = mainProject
    ? await prisma.activityLog.findFirst({
        where: {
          clientId: client.id,
          projectId: mainProject.id,
          entityType: "HostingAccess",
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, metadata: true },
      })
    : null;
  const hostingAccess = parseHostingAccessMetadata(hostingAccessLog?.metadata);

  const query = directoryQuery(filters);
  const back = `/clientes/${client.id}${query}`;
  return (
    <main className={`${styles.page} ${styles.editPage}`}>
      <header className={styles.editHeader}>
        <Link className={styles.directoryLink} href={back}>
          <ClientIcon name="back" />Volver a la ficha
        </Link>
        <h1>{client.businessName}</h1>
        <nav aria-label="Edición de cliente" className={styles.editNav}>
          <span>Edición de cliente</span>
          <a href="#empresa">Empresa</a>
          <a href="#contacto">Contacto</a>
          <a href="#servicio">Servicio</a>
          <a href="#acceso">Hosting</a>
          <a href="#renovacion">Renovación</a>
          <a href="#notas">Notas</a>
          <a href="#guardar">Ir al final</a>
        </nav>
      </header>

      <ClientEditor clientId={id} key={[id, projectId, renovacion, client.updatedAt.toISOString()].join("-")}>
        <input type="hidden" name="directoryQuery" value={query} />
        <input type="hidden" name="clientVersion" value={client.updatedAt.toISOString()} />
        <input
          type="hidden"
          name="projectId"
          value={mainProject?.id ?? ""}
        />

        <input
          type="hidden"
          name="renewalId"
          value={mainRenewal?.id ?? ""}
        />

        <input type="hidden" name="renewalVersion" value={mainRenewal?.updatedAt.toISOString() ?? ""} />

        <input
          type="hidden"
          name="hostingAccessRecord"
          value={hostingAccessLog ? "1" : ""}
        />

        <section className={styles.formSection} id="empresa">
          <div className={styles.sectionHeader}>
            <h2>Empresa</h2>

            <p>El estado de la ficha determina si el cliente recibe avisos de renovación.</p>
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Razón social *</span>

              <input
                type="text"
                name="businessName"
                defaultValue={client.businessName}
                required
              />
            </label>

            <label className={styles.field}>
              <span>Nombre de fantasía</span>

              <input
                type="text"
                name="tradeName"
                defaultValue={client.tradeName ?? ""}
              />
            </label>

            <label className={styles.field}>
              <span>RUT</span>

              <input
                type="text"
                name="rut"
                defaultValue={client.rut ?? ""}
                placeholder="76.123.456-7"
              />
            </label>

            <label className={styles.field}>
              <span>Estado del cliente</span>

              <select
                name="clientStatus"
                defaultValue={client.status}
              >
                <option value="ACTIVE">Activo</option>
                <option value="SUSPENDED">Suspendido</option>
                <option value="FINISHED">Finalizado</option>
              </select>
            </label>

            <label className={styles.field}>
              <span>Ciudad</span>

              <input
                type="text"
                name="city"
                defaultValue={client.city ?? ""}
              />
            </label>

            <label className={styles.field}>
              <span>Dirección</span>

              <input
                type="text"
                name="address"
                defaultValue={client.address ?? ""}
              />
            </label>
          </div>
        </section>

        <section className={styles.formSection} id="contacto">
          <div className={styles.sectionHeader}>
            <h2>Contacto principal</h2>

            <p>
              Este correo se propone como destinatario al escribir al cliente.
            </p>
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Nombre del contacto</span>

              <input
                type="text"
                name="mainContactName"
                defaultValue={client.mainContactName ?? ""}
              />
            </label>

            <label className={styles.field}>
              <span>Correo electrónico</span>

              <input
                type="email"
                name="email"
                defaultValue={client.email ?? ""}
              />
            </label>

            <label className={styles.field}>
              <span>Teléfono</span>

              <input
                type="tel"
                name="phone"
                defaultValue={client.phone ?? ""}
              />
            </label>
          </div>
        </section>

        <section className={styles.formSection} id="servicio">
          <div className={styles.sectionHeader}>
            <h2>Servicio, sitio web y hosting</h2>

            <p>
              {mainProject?.name || "Completa estos datos si el servicio incluye sitio web o hosting."}
            </p>
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Nombre del servicio</span>

              <input
                type="text"
                name="projectName"
                defaultValue={mainProject?.name ?? ""}
                placeholder="Ej. Sitio web corporativo"
              />
            </label>

            <label className={styles.field}>
              <span>Dominio</span>

              <input
                type="text"
                name="domain"
                defaultValue={mainProject?.domain ?? ""}
                placeholder="empresa.cl"
              />
            </label>

            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>URL del sitio web</span>

              <input
                type="url"
                name="websiteUrl"
                defaultValue={mainProject?.websiteUrl ?? ""}
                placeholder="https://empresa.cl"
              />
            </label>

            <label className={styles.field}>
              <span>Tipo de sitio</span>

              <input
                type="text"
                name="websiteType"
                defaultValue={mainProject?.websiteType ?? ""}
                placeholder="Landing, corporativo, ecommerce..."
              />
            </label>

            <label className={styles.field}>
              <span>Tecnología</span>

              <input
                type="text"
                name="technology"
                defaultValue={mainProject?.technology ?? ""}
                placeholder="Next.js, WordPress..."
              />
            </label>

            <label className={styles.field}>
              <span>Proveedor de hosting</span>

              <input
                type="text"
                name="hostingProvider"
                defaultValue={mainProject?.hostingProvider ?? ""}
                placeholder="Vialoop / BenzaHosting"
              />
            </label>

            <label className={styles.field}>
              <span>Capacidad de hosting</span>

              <input
                type="text"
                name="hostingCapacity"
                defaultValue={mainProject?.hostingCapacity ?? ""}
                placeholder="8 GB"
              />
            </label>



            {mainRenewal?.type !== "DOMAIN" && !projectRenewals.some((item) => item.type === "DOMAIN") && (
              <label className={styles.field}>
                <span>Fecha de renovación del dominio</span>
                <input
                  type="date"
                  name="domainRenewalDate"
                  defaultValue={formatDateForInput(mainProject?.domainRenewalDate)}
                />
              </label>
            )}

            <label className={styles.field}>
              <span>Correo de formularios</span>

              <input
                type="email"
                name="formRecipientEmail"
                defaultValue={mainProject?.formRecipientEmail ?? ""}
                placeholder="contacto@empresa.cl"
              />
            </label>

            <label className={styles.field}>
              <span>Estado del proyecto</span>

              <select
                name="projectStatus"
                defaultValue={mainProject?.status ?? "ACTIVE"}
              >
                <option value="DEVELOPMENT">En desarrollo</option>
                <option value="ACTIVE">Activo</option>
                <option value="MAINTENANCE">En mantención</option>
                <option value="SUSPENDED">Suspendido</option>
                <option value="FINISHED">Finalizado</option>
              </select>
            </label>

            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>Observaciones del proyecto</span>

              <textarea
                name="projectNotes"
                rows={4}
                defaultValue={mainProject?.notes ?? ""}
                placeholder="Información técnica, accesos pendientes o condiciones del servicio."
              />
            </label>
          </div>

          <div className={styles.accessBlock} id="acceso">
            <div className={styles.accessHeader}>
              <div>
                <h3>Cuenta de hosting</h3>
                <p>
                  Acceso técnico para el equipo de Vialoop.
                </p>
              </div>
              <div className={styles.securityNote}>
                <strong>Referencia de acceso</strong>
                <span>
                  Indica dónde encontrar la clave en la bóveda. Evita escribir la contraseña en la ficha.
                </span>
              </div>
            </div>

            <div className={styles.formGrid}>
              <label className={`${styles.field} ${styles.fullWidth}`}>
                <span>URL del panel de hosting</span>
                <input
                  autoComplete="off"
                  defaultValue={hostingAccess?.panelUrl ?? ""}
                  name="hostingPanelUrl"
                  placeholder="https://panel.proveedor.cl"
                  type="url"
                />
              </label>

              <label className={styles.field}>
                <span>Usuario de acceso</span>
                <input
                  autoComplete="off"
                  defaultValue={hostingAccess?.username ?? ""}
                  name="hostingUsername"
                  placeholder="usuario o correo de acceso"
                  type="text"
                />
              </label>

              <label className={styles.field}>
                <span>N.º de cuenta o referencia</span>
                <input
                  autoComplete="off"
                  defaultValue={hostingAccess?.accountReference ?? ""}
                  name="hostingAccountReference"
                  placeholder="ID del cliente en el proveedor"
                  type="text"
                />
              </label>

              <label className={styles.field}>
                <span>Correo de recuperación</span>
                <input
                  autoComplete="off"
                  defaultValue={hostingAccess?.recoveryEmail ?? ""}
                  name="hostingRecoveryEmail"
                  placeholder="soporte@vialoop.cl"
                  type="email"
                />
              </label>

              <label className={styles.field}>
                <span>Referencia de credencial segura</span>
                <input
                  autoComplete="off"
                  defaultValue={hostingAccess?.credentialReference ?? ""}
                  name="hostingCredentialReference"
                  placeholder="Ej. Bitwarden: Vialoop / empresa.cl"
                  type="text"
                />
              </label>

              <label className={`${styles.field} ${styles.fullWidth}`}>
                <span>Notas de acceso</span>
                <textarea
                  defaultValue={hostingAccess?.notes ?? ""}
                  name="hostingAccessNotes"
                  placeholder="Ruta del panel, verificación en dos pasos, contacto del proveedor u observaciones operativas."
                  rows={3}
                />
              </label>
            </div>
          </div>
        </section>

        <section className={styles.formSection} id="renovacion">
          <div className={styles.sectionHeader}>
            <h2>{mainRenewal ? "Próxima renovación" : "Agregar renovación"}</h2>
            <p>{mainProject?.domain || mainProject?.name || "Sin servicio asociado"}</p>
            <p>{mainRenewal
              ? "El pago y la confirmación se gestionan en la ficha del cliente."
              : "La fecha de vencimiento programa el próximo cobro."}</p>
            {renovacion === "nueva" && client.projects.length > 1 && (
              <div className={styles.rowActions}>
                {client.projects.map((project) => (
                  <Link
                    className={project.id === mainProject?.id ? styles.viewButton : styles.textLink}
                    key={project.id}
                    href={`/clientes/${id}/editar?proyecto=${project.id}&renovacion=nueva${query.replace("?", "&")}#renovacion`}
                  >
                    {project.domain || project.name}
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span>Tipo de renovación</span>
              <select name="renewalType" defaultValue={mainRenewal?.type ?? (defaultHosting ? "HOSTING" : "ADDITIONAL_SERVICE")}>
                {Object.entries(serviceLabels)
                  .filter(([type]) => mainRenewal ? type === mainRenewal.type : (
                    type !== "SUBSCRIPTION" &&
                    !(mainProject && (type === "HOSTING" || type === "DOMAIN") && projectRenewals.some((item) => item.type === type))
                  ))
                  .map(([type, label]) => <option key={type} value={type}>{label}</option>)}
              </select>
            </label>
            {mainRenewal && (
              <label className={styles.field}>
                <span>Estado de la renovación</span>
                <select name="renewalStatus" defaultValue={mainRenewal.status}>
                  <option value="UPCOMING">Próxima</option>
                  {mainRenewal.status === "NOTIFIED" && <option value="NOTIFIED">Notificada</option>}
                  <option value="EXPIRED">Vencida</option>
                  <option value="CANCELLED">Cancelada</option>
                </select>
              </label>
            )}

            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>Descripción</span>

              <input
                type="text"
                name="renewalDescription"
                defaultValue={mainRenewal?.description ?? ""}
                placeholder="Ej. Renovación de hosting 8 GB"
              />
            </label>

            <label className={styles.field}>
              <span>Fecha de vencimiento</span>

              <input
                type="date"
                name="renewalDueDate"
                required={Boolean(mainRenewal) || renovacion === "nueva"}
                defaultValue={formatDateForInput(
                  mainRenewal?.dueDate ?? (defaultHosting && renovacion === "nueva" ? mainProject?.hostingRenewalDate : null),
                )}
              />
            </label>

            <label className={styles.field}>
              <span>Monto total con IVA</span>

              <input
                type="number"
                name="renewalAmount"
                min="0"
                step="1"
                defaultValue={formatAmountForInput(
                  mainRenewal?.amount,
                )}
                placeholder="159000"
              />
            </label>

            <label className={`${styles.field} ${styles.fullWidth}`}>
              <span>Observaciones de la renovación</span>

              <textarea
                name="renewalNotes"
                rows={4}
                defaultValue={mainRenewal?.notes ?? ""}
                placeholder="Información del cobro, condiciones o antecedentes del vencimiento."
              />
            </label>
          </div>
        </section>

        <section className={styles.formSection} id="notas">
          <div className={styles.sectionHeader}>
            <h2>Observaciones internas</h2>

            <p>
              Información visible únicamente para el equipo de Vialoop.
            </p>
          </div>

          <label className={styles.field}>
            <span>Observaciones del cliente</span>

            <textarea
              name="internalNotes"
              rows={6}
              defaultValue={client.internalNotes ?? ""}
              placeholder="Antecedentes comerciales, acuerdos, historial o información relevante."
            />
          </label>
        </section>

        <footer id="guardar" className={styles.formFooter}>
          <Link
            className={styles.secondaryButton}
            href={back}
          >
            Cancelar
          </Link>

          <button className={styles.primaryButton} type="submit">
            Guardar cambios
          </button>
        </footer>
      </ClientEditor>
    </main>
  );
}
