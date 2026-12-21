import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { salePaymentDate } from "@/lib/renewal-lifecycle";
import { subscriptionSales } from "@/lib/subscription-sales";
import { getPendingRenewalIds, operationalRenewalSelect } from "@/lib/operational-renewals";
import { openSubscriptionCycle, possibleManualPayment, serviceDay, subscriptionTermEnded } from "@/lib/subscription-renewals";
import { linkPreviousSales, updateSubscription } from "../../actions";
import CreateRenewalModal from "../../CreateRenewalModal";
import SubscriptionForm from "../../SubscriptionForm";
import styles from "../../suscripciones.module.css";

type EditSubscriptionPageProps = {
  params: Promise<{
    id: string;
  }>;

  searchParams: Promise<{
    resultado?: string;
    error?: string;
    renovacion?: string;
  }>;
};

function formatCurrency(
  value: unknown,
) {
  return new Intl.NumberFormat(
    "es-CL",
    {
      style: "currency",
      currency: "CLP",
      maximumFractionDigits: 0,
    },
  ).format(Number(value));
}

function formatDateInput(
  date: Date | null | undefined,
) {
  if (!date) {
    return "";
  }

  return new Intl.DateTimeFormat(
    "en-CA",
    {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function formatDate(
  date: Date | null | undefined,
) {
  if (!date) {
    return "Sin fecha";
  }

  return new Intl.DateTimeFormat(
    "es-CL",
    {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone:
        "America/Santiago",
    },
  ).format(date);
}

function getStatusLabel(
  status: string,
) {
  const labels: Record<string, string> = {
    ACTIVE: "Activa",
    PENDING: "Pendiente",
    SUSPENDED: "Suspendida",
    CANCELLED: "Cancelada",
    EXPIRED: "Vencida",
  };

  return labels[status] ?? status;
}

function getRenewalStatusLabel(
  status: string,
) {
  const labels: Record<string, string> = {
    UPCOMING: "Próxima",
    NOTIFIED: "Notificada",
    PAID: "Pagada",
    RENEWED: "Renovada",
    EXPIRED: "Vencida",
    CANCELLED: "Cancelada",
  };

  return labels[status] ?? status;
}

function getCycleLabel(
  cycle: string,
) {
  const labels: Record<string, string> = {
    MONTHLY: "Mensual",
    SEMIANNUAL: "Semestral",
    ANNUAL: "Anual",
  };

  return labels[cycle] ?? cycle;
}

export default async function EditSubscriptionPage({
  params,
  searchParams,
}: EditSubscriptionPageProps) {
  const { id } = await params;

  const resolvedSearchParams =
    await searchParams;

  const subscription =
    await prisma.subscription.findUnique({
      where: {
        id,
      },
      include: {
        client: true,
        project: true,
        plan: true,
        renewals: {
          where: openSubscriptionCycle,
          orderBy: { dueDate: "asc" },
          select: { ...operationalRenewalSelect, amount: true, notifiedAt: true },
        },
        _count: {
          select: {
            payments: true,
            renewals: true,
          },
        },
      },
    });

  if (!subscription) {
    notFound();
  }

  const [clients, plans, history, user] =
    await Promise.all([
      prisma.client.findMany({
        where: {
          OR: [
            {
              status: "ACTIVE",
            },
            {
              id: subscription.clientId,
            },
          ],
        },
        orderBy: {
          businessName: "asc",
        },
        include: {
          projects: {
            orderBy: {
              name: "asc",
            },
            select: {
              id: true,
              name: true,
              domain: true,
            },
          },
        },
      }),

      prisma.plan.findMany({
        where: {
          OR: [
            {
              active: true,
            },
            {
              id: subscription.planId,
            },
          ],
        },
        orderBy: {
          monthlyPrice: "asc",
        },
      }),
      subscriptionSales(prisma, subscription),
      requireUser(),
    ]);

  const serializedClients =
    clients.map((client) => ({
      id: client.id,
      businessName:
        client.businessName,
      projects:
        client.projects.map(
          (project) => ({
            id: project.id,
            name: project.name,
            domain: project.domain,
          }),
        ),
    }));

  const serializedPlans =
    plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      monthlyPrice: Number(
        plan.monthlyPrice,
      ),
      active: plan.active,
    }));

  const action =
    updateSubscription.bind(
      null,
      subscription.id,
    );

  const pendingIds = await getPendingRenewalIds(subscription.renewals, { includeEndedPlans: true });
  const openRenewal = subscription.renewals.find(cycle => pendingIds.has(cycle.id));
  const reviewCycle = !openRenewal && subscription.renewals.length ? subscription.renewals[0] : null;
  const ended = subscriptionTermEnded(subscription.endsAt, serviceDay(new Date()));
  const active = subscription.status === "ACTIVE" && subscription.client.status === "ACTIVE" && !ended;
  const canClose = !openRenewal && !reviewCycle && history.canClose;
  const canReconcile = user.role === "ADMIN" && (canClose || history.candidates.length > 0);
  const possiblePayment = openRenewal && active
    ? await possibleManualPayment(prisma, openRenewal)
    : null;
  const cycleErrors: Record<string, string> = {
    "sin-fecha": "Indica la fecha de la próxima cuota antes de activar el plan.",
    "fuera-de-vigencia": "Elige un vencimiento dentro de la vigencia del plan.",
    "desactualizada": "El plan cambió durante la edición. Revisa los datos actuales antes de guardar.",
    "inactiva": "Activa el cliente y la suscripción para programar la renovación.",
    "ciclo-emitido": "La cuota ya está en cobro o tiene avisos enviados. Revisa el vencimiento antes de cambiar las condiciones.",
    "renovacion-duplicada": "El período ya está registrado. Revisa la cuota vigente o selecciona un vencimiento posterior.",
  };
  const cycleError = cycleErrors[resolvedSearchParams.error ?? ""];

  const projectReference =
    subscription.project?.domain ??
    subscription.project?.name ??
    "Suscripción general del cliente";

  return (
    <main className={styles.page}>
      <header
        className={styles.header}
      >
        <div>
          <span
            className={styles.eyebrow}
          >
            Edición de suscripción
          </span>

          <h1>
            {
              subscription.client
                .businessName
            }
          </h1>

          <p>
            Actualiza el plan, proyecto,
            condiciones comerciales, fechas
            y estado de la suscripción.
          </p>
        </div>

        <div
          className={
            styles.headerActions
          }
        >
          <Link
            className={
              styles.secondaryButton
            }
            href="/suscripciones"
          >
            Volver a suscripciones
          </Link>

          <Link
            className={
              styles.secondaryButton
            }
            href={`/clientes/${subscription.clientId}`}
          >
            Ver cliente
          </Link>
        </div>
      </header>

      {resolvedSearchParams.resultado ===
        "creada" && (
        <div
          className={
            styles.successMessage
          }
        >
          La suscripción fue creada
          correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "actualizada" && (
        <div
          className={
            styles.successMessage
          }
        >
          La suscripción fue actualizada
          correctamente.
        </div>
      )}

      {resolvedSearchParams.resultado ===
        "renovacion-creada" && (
        <div
          className={
            styles.successMessage
          }
        >
          La renovación quedó programada.
        </div>
      )}

      {resolvedSearchParams.error ===
        "duplicada" && (
        <div
          className={
            styles.warningMessage
          }
        >
          Ya existe otra suscripción activa,
          pendiente o suspendida para esa
          combinación de cliente, proyecto y
          plan.
        </div>
      )}

      {cycleError && <div className={styles.warningMessage}>{cycleError}</div>}

      <section
        className={
          styles.detailBanner
        }
      >
        <div>
          <span>Plan actual</span>

          <strong>
            {subscription.plan.name}
          </strong>
        </div>

        <div>
          <span>
            Precio acordado
          </span>

          <strong
            className={
              styles.bannerPrice
            }
          >
            {formatCurrency(
              subscription.agreedPrice,
            )}
          </strong>
        </div>

        <div>
          <span>Ciclo actual</span>

          <strong>
            {getCycleLabel(
              subscription.billingCycle,
            )}
          </strong>
        </div>

        <div>
          <span>Estado actual</span>

          <strong>
            {ended && subscription.status === "ACTIVE" ? "Plazo cumplido" : getStatusLabel(subscription.status)}
          </strong>
        </div>
      </section>

      <section className={styles.renewalActionPanel} id="vencimiento">
        <div className={styles.renewalActionInfo}>
          <span className={styles.panelEyebrow}>Próxima cuota</span>
          {reviewCycle ? (
            <>
              <h2>Revisar cuota del {formatDate(reviewCycle.dueDate)}</h2>
              <p>Revisa la vigencia de esta cuota y los pagos asociados antes de generar un cobro.</p>
            </>
          ) : openRenewal ? (
            <>
              <h2>{formatDate(openRenewal.dueDate)} · {formatCurrency(openRenewal.amount)} con IVA</h2>
              <p>{getRenewalStatusLabel(openRenewal.status)}
                {openRenewal.notifiedAt && ` · Último aviso el ${formatDate(openRenewal.notifiedAt)}`}</p>
              {possiblePayment && (
                <p>Hay una venta pagada por el mismo monto (#{possiblePayment.sale.number}).
                  El aviso automático queda en pausa hasta conciliar el pago.</p>
              )}
            </>
          ) : (
            <>
              <h2>{active ? "Programar vencimiento" : ended ? "Plazo cumplido" : "Avisos en pausa"}</h2>
              <p>{active
                ? "Elige la próxima cuota pendiente. Si ya la ingresaste en Ventas, podrás vincular el pago."
                : ended ? `El contrato terminó el ${formatDate(subscription.endsAt)}. Los avisos están detenidos.`
                : "Los avisos requieren un cliente y una suscripción activos."}</p>
            </>
          )}
        </div>
        {reviewCycle ? (
          <Link className={styles.secondaryButton} href={`/renovaciones?renovacion=${reviewCycle.id}#renewal-${reviewCycle.id}`}>
            Ver renovación
          </Link>
        ) : openRenewal ? (
          <Link className={styles.primaryButton} href={`/renovaciones?renovacion=${openRenewal.id}#renewal-${openRenewal.id}`}>
            {possiblePayment ? "Conciliar pago" : "Registrar pago"}
          </Link>
        ) : active && (
        <CreateRenewalModal
          billingCycle={getCycleLabel(
            subscription.billingCycle,
          )}
          clientName={
            subscription.client
              .businessName
          }
          defaultDueDate={formatDateInput(
            subscription.renewsAt,
          )}
          defaultNetAmount={Math.round(
            Number(
              subscription.agreedPrice,
            ),
          )}
          planName={
            subscription.plan.name
          }
          projectName={
            projectReference
          }
          subscriptionId={
            subscription.id
          }
        />
        )}
      </section>

      <section className={styles.planHistory} id="pagos">
        <h2>Pagos del plan</h2>
        {resolvedSearchParams.resultado === "finalizado" && (
          <p role="status" className={styles.successMessage}>Plan finalizado. Los pagos seleccionados quedaron vinculados.</p>
        )}
        {resolvedSearchParams.resultado === "vinculadas" && (
          <p role="status" className={styles.successMessage}>Ventas vinculadas al plan.</p>
        )}
        {resolvedSearchParams.error === "seleccion" && (
          <p role="alert" className={styles.warningMessage}>Selecciona las ventas que corresponden al plan.</p>
        )}
        {resolvedSearchParams.error === "conciliacion" && (
          <p role="alert" className={styles.warningMessage}>No se aplicó la conciliación. Revisa los pagos disponibles y elige una venta por mes.</p>
        )}
        {history.paid.length === 0 && <p>Sin pagos vinculados.</p>}
        {history.paid.map(payment => (
          <div key={payment.id} className={styles.planPaymentRow}>
            <span>{formatDate(payment.paidAt)} · {payment.description}</span>
            <strong>{formatCurrency(payment.amount)}</strong>
            <Link href={`/pagos#pago-${payment.id}`}>Ver pago</Link>
          </div>
        ))}
        {canReconcile && (
          <form action={linkPreviousSales.bind(null, subscription.id)}>
            <input type="hidden" name="version" value={subscription.updatedAt.toISOString()} />
            {history.candidates.length > 0 && (
              <>
                <h3>Ventas pagadas por el mismo importe</h3>
                <p>Selecciona las del plan, una por mes. Se conserva el ingreso original y se omite el envío de correos.</p>
                {history.candidates.map(row => (
                  <label key={row.id} className={styles.planPaymentRow}>
                    <input type="checkbox" name="paidSale" value={row.version} />
                    <span>Venta #{row.sale.number} · {row.sale.service}
                      <small>Venta del {formatDate(salePaymentDate({ paidAt: row.sale.saleDate }))} · Pagada el {formatDate(salePaymentDate(row))}</small>
                      {row.excess > 0 && <small>El excedente de {formatCurrency(row.excess)} queda en la venta original.</small>}
                    </span>
                    <strong>{formatCurrency(row.amount)}</strong>
                  </label>
                ))}
              </>
            )}
            {canClose && (
              <label className={styles.planPaymentRow}>
                <input type="checkbox" name="closeContract" value="yes" />
                <span>Finalizar el plan al {formatDate(subscription.endsAt)} y quitar el vencimiento pendiente.</span>
              </label>
            )}
            <button type="submit" className={styles.secondaryButton}>Guardar conciliación</button>
          </form>
        )}
      </section>

      <form
        key={subscription.updatedAt.toISOString()}
        action={action}
        className={styles.formPanel}
      >
        <input type="hidden" name="version" value={subscription.updatedAt.toISOString()} />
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
              Información de la suscripción
            </h2>

            <p>
              Modifica el cliente, proyecto,
              plan, precio, ciclo y fechas.
            </p>
          </div>

          <SubscriptionForm
            clients={
              serializedClients
            }
            initialValues={{
              clientId:
                subscription.clientId,
              projectId:
                subscription.projectId ??
                "",
              planId:
                subscription.planId,
              status:
                subscription.status,
              billingCycle:
                subscription.billingCycle,
              agreedPrice: String(
                Math.round(
                  Number(
                    subscription.agreedPrice,
                  ),
                ),
              ),
              requestsUsed: String(
                subscription.requestsUsed,
              ),
              startsAt:
                formatDateInput(
                  subscription.startsAt,
                ),
              renewsAt:
                formatDateInput(
                  subscription.renewsAt,
                ),
              endsAt:
                formatDateInput(
                  subscription.endsAt,
                ),
              notes:
                subscription.notes ?? "",
            }}
            mode="edit"
            plans={serializedPlans}
          />
        </section>

        <section
          className={
            styles.safetyNotice
          }
        >
          <strong>
            Registros relacionados
          </strong>

          <p>
            {subscription._count.renewals} {subscription._count.renewals === 1 ? "renovación" : "renovaciones"} y{" "}
            {subscription._count.payments} {subscription._count.payments === 1 ? "pago" : "pagos"}.
            Los cambios de precio y fecha se aplican a la próxima cuota pendiente de emisión.
          </p>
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
            href="/suscripciones"
          >
            Cancelar
          </Link>

          <button
            className={
              styles.primaryButton
            }
            type="submit"
          >
            Guardar cambios
          </button>
        </footer>
      </form>
    </main>
  );
}