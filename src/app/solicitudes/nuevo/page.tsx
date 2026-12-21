import { randomUUID } from "node:crypto";
import RequestForm from "../RequestForm";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { createSupportRequest } from "../actions";
import ClientProjectSelector from "./ClientProjectSelector";
import styles from "../solicitudes.module.css";

type NewSupportRequestPageProps = {
  searchParams: Promise<{ cliente?: string }>;
};

export default async function NewSupportRequestPage({
  searchParams,
}: NewSupportRequestPageProps) {
  const [{ cliente }, clients, projects] = await Promise.all([
    searchParams,
    prisma.client.findMany({
        where: {
          status: "ACTIVE",
        },
        orderBy: {
          businessName: "asc",
        },
        select: {
          id: true,
          businessName: true,
          tradeName: true,
        },
    }),

    prisma.project.findMany({
        where: {
          status: {
            in: [
              "DEVELOPMENT",
              "ACTIVE",
              "MAINTENANCE",
            ],
          },
        },
        orderBy: [
          {
            client: {
              businessName: "asc",
            },
          },
          {
            name: "asc",
          },
        ],
        select: {
          id: true,
          name: true,
          domain: true,
          clientId: true,
        },
    }),
  ]);

  const selectedClient = clients.find((client) => client.id === cliente);
  const back = selectedClient ? "/clientes/" + selectedClient.id + "?vista=solicitudes" : "/solicitudes";

  return (
    <main
      className={styles.page}
    >
      <header
        className={styles.header}
      >
        <div>
          <span
            className={
              styles.eyebrow
            }
          >
            Nuevo registro
          </span>

          <h1>
            Crear solicitud
          </h1>

          <p>
            Al guardar podrás responder al cliente por correo desde la solicitud.
          </p>
        </div>

        <Link
          className={
            styles.secondaryButton
          }
          href={back}
        >
          {selectedClient ? "Volver al cliente" : "Volver a solicitudes"}
        </Link>
      </header>

      {clients.length === 0 ? (
        <section
          className={styles.panel}
        >
          <div
            className={
              styles.emptyState
            }
          >
            <div
              className={
                styles.emptyIcon
              }
            >
              !
            </div>

            <h3>
              No existen clientes
              activos
            </h3>

            <p>
              Debes registrar al menos
              un cliente antes de
              crear una solicitud.
            </p>

            <Link
              className={
                styles.primaryButton
              }
              href="/clientes/nuevo"
            >
              Crear cliente
            </Link>
          </div>
        </section>
      ) : (
        <RequestForm
          action={createSupportRequest.bind(null, randomUUID())}
          className={
            styles.formPanel
          }
        >
          <section
            className={
              styles.formSection
            }
          >
            <div
              className={
                styles.sectionHeader
              }
            >
              <h2>
                Cliente y proyecto
              </h2>
            </div>

            <div
              className={
                styles.formGrid
              }
            >
              <ClientProjectSelector
                clients={clients.map((client) => ({
                  id: client.id,
                  name: client.tradeName || client.businessName,
                }))}
                initialClientId={
                  selectedClient?.id ?? ""
                }
                projects={projects.map((project) => ({
                  id: project.id,
                  clientId: project.clientId,
                  name: project.domain || project.name,
                }))}
              />
            </div>
          </section>

          <section
            className={
              styles.formSection
            }
          >
            <div
              className={
                styles.sectionHeader
              }
            >
              <h2>
                Detalle de la solicitud
              </h2>
            </div>

            <div
              className={
                styles.formGrid
              }
            >
              <label
                className={`${styles.field} ${styles.fullWidth}`}
              >
                <span>
                  Asunto *
                </span>

                <input
                  maxLength={160}
                  name="subject"
                  placeholder="Ej. Actualizar información de servicios"
                  required
                  type="text"
                />
              </label>

              <label
                className={`${styles.field} ${styles.fullWidth}`}
              >
                <span>
                  Descripción *
                </span>

                <textarea
                  name="description"
                  placeholder="Explica qué necesita el cliente, qué debe modificarse y cualquier antecedente relevante."
                  required
                  rows={4}
                />
              </label>
            </div>
          </section>

          <section
            className={
              styles.formSection
            }
          >
            <div
              className={
                styles.sectionHeader
              }
            >
              <h2>
                Prioridad y plazo
              </h2>
            </div>

            <div
              className={
                styles.formGrid
              }
            >
              <label
                className={
                  styles.field
                }
              >
                <span>
                  Prioridad *
                </span>

                <select
                  defaultValue="NORMAL"
                  name="priority"
                  required
                >
                  <option value="LOW">
                    Baja
                  </option>

                  <option value="NORMAL">
                    Normal
                  </option>

                  <option value="HIGH">
                    Alta
                  </option>

                  <option value="URGENT">
                    Urgente
                  </option>
                </select>
              </label>

              <label
                className={
                  styles.field
                }
              >
                <span>
                  Entrega estimada
                </span>

                <input
                  name="estimatedDelivery"
                  type="date"
                />
              </label>
            </div>
          </section>

          <section
            className={
              styles.formSection
            }
          >
            <div
              className={
                styles.sectionHeader
              }
            >
              <h2>
                Información interna
              </h2>
            </div>

            <label
              className={
                styles.field
              }
            >
              <span>
                Notas internas
              </span>

              <textarea
                name="internalNotes"
                placeholder="Acuerdos comerciales, antecedentes técnicos, restricciones o instrucciones para el equipo."
                rows={3}
              />
            </label>
          </section>

          <footer
            className={
              styles.formFooter
            }
          >
            <Link
              className={
                styles.secondaryButton
              }
              href={back}
            >
              Cancelar
            </Link>

            <button
              className={
                styles.primaryButton
              }
              type="submit"
            >
              Guardar solicitud
            </button>
          </footer>
        </RequestForm>
      )}
    </main>
  );
}
