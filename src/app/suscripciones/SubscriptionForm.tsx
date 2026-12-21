"use client";

import {
  useMemo,
  useState,
} from "react";
import styles from "./suscripciones.module.css";

type ProjectOption = {
  id: string;
  name: string;
  domain: string | null;
};

type ClientOption = {
  id: string;
  businessName: string;
  projects: ProjectOption[];
};

type PlanOption = {
  id: string;
  name: string;
  monthlyPrice: number;
  active: boolean;
};

type InitialValues = {
  clientId: string;
  projectId: string;
  planId: string;
  status: string;
  billingCycle: string;
  agreedPrice: string;
  requestsUsed: string;
  startsAt: string;
  renewsAt: string;
  endsAt: string;
  notes: string;
};

type SubscriptionFormProps = {
  clients: ClientOption[];
  plans: PlanOption[];
  initialValues: InitialValues;
  mode: "create" | "edit";
};

function getCycleFactor(
  billingCycle: string,
) {
  if (billingCycle === "SEMIANNUAL") {
    return 6;
  }

  if (billingCycle === "ANNUAL") {
    return 12;
  }

  return 1;
}

export default function SubscriptionForm({
  clients,
  plans,
  initialValues,
  mode,
}: SubscriptionFormProps) {
  const [
    selectedClientId,
    setSelectedClientId,
  ] = useState(
    initialValues.clientId,
  );

  const [
    selectedProjectId,
    setSelectedProjectId,
  ] = useState(
    initialValues.projectId,
  );

  const [
    selectedPlanId,
    setSelectedPlanId,
  ] = useState(
    initialValues.planId,
  );

  const [
    billingCycle,
    setBillingCycle,
  ] = useState(
    initialValues.billingCycle,
  );

  const [
    agreedPrice,
    setAgreedPrice,
  ] = useState(
    initialValues.agreedPrice,
  );

  const [startDate, setStartDate] = useState(initialValues.startsAt);
  const [dueDate, setDueDate] = useState(initialValues.renewsAt);
  const [endDate, setEndDate] = useState(initialValues.endsAt);

  const selectedClient = useMemo(
    () =>
      clients.find(
        (client) =>
          client.id ===
          selectedClientId,
      ) ?? null,
    [clients, selectedClientId],
  );

  const availableProjects =
    selectedClient?.projects ?? [];

  function getSuggestedPrice(
    planId: string,
    cycle: string,
  ) {
    const plan = plans.find(
      (candidate) =>
        candidate.id === planId,
    );

    if (!plan) {
      return "";
    }

    return String(
      Math.round(
        plan.monthlyPrice *
          getCycleFactor(cycle),
      ),
    );
  }

  return (
    <div className={styles.formGrid}>
      <label className={styles.field}>
        <span>Cliente *</span>

        <select
          name="clientId"
          onChange={(event) => {
            const nextClientId =
              event.target.value;

            setSelectedClientId(nextClientId);

            const nextClient =
              clients.find(
                (client) =>
                  client.id ===
                  nextClientId,
              );

            if (
              selectedProjectId &&
              !nextClient?.projects.some(
                (project) =>
                  project.id ===
                  selectedProjectId,
              )
            ) {
              setSelectedProjectId("");
            }
          }}
          required
          value={selectedClientId}
        >
          <option disabled value="">
            Seleccionar cliente
          </option>

          {clients.map((client) => (
            <option
              key={client.id}
              value={client.id}
            >
              {client.businessName}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.field}>
        <span>Proyecto asociado</span>

        <select
          disabled={!selectedClientId}
          name="projectId"
          onChange={(event) => {
            setSelectedProjectId(
              event.target.value,
            );
          }}
          value={selectedProjectId}
        >
          <option value="">
            Suscripción general del cliente
          </option>

          {availableProjects.map(
            (project) => (
              <option
                key={project.id}
                value={project.id}
              >
                {project.domain ??
                  project.name}
              </option>
            ),
          )}
        </select>

        <small>
          Solo se muestran proyectos del
          cliente seleccionado.
        </small>
      </label>

      <label className={styles.field}>
        <span>Plan *</span>

        <select
          name="planId"
          onChange={(event) => {
            const nextPlanId =
              event.target.value;

            setSelectedPlanId(nextPlanId);

            if (mode === "create") {
              setAgreedPrice(
                getSuggestedPrice(
                  nextPlanId,
                  billingCycle,
                ),
              );
            }
          }}
          required
          value={selectedPlanId}
        >
          <option disabled value="">
            Seleccionar plan
          </option>

          {plans.map((plan) => (
            <option
              key={plan.id}
              value={plan.id}
            >
              {plan.name}
              {!plan.active
                ? " · Inactivo"
                : ""}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.field}>
        <span>Ciclo de cobro *</span>

        <select
          name="billingCycle"
          onChange={(event) => {
            const nextBillingCycle =
              event.target.value;

            setBillingCycle(nextBillingCycle);

            if (mode === "create") {
              setAgreedPrice(
                getSuggestedPrice(
                  selectedPlanId,
                  nextBillingCycle,
                ),
              );
            }
          }}
          required
          value={billingCycle}
        >
          <option value="MONTHLY">
            Mensual
          </option>

          <option value="SEMIANNUAL">
            Semestral
          </option>

          <option value="ANNUAL">
            Anual
          </option>
        </select>
      </label>

      <label className={styles.field}>
        <span>
          Precio acordado neto por ciclo *
        </span>

        <input
          inputMode="numeric"
          min="1"
          name="agreedPrice"
          onChange={(event) => {
            setAgreedPrice(
              event.target.value,
            );
          }}
          required
          step="1"
          type="number"
          value={agreedPrice}
        />

        <small>
          El software sugiere el valor del
          plan según el ciclo. Puedes
          modificarlo si existe un acuerdo
          especial.
        </small>
      </label>

      <label className={styles.field}>
        <span>Estado *</span>

        <select
          defaultValue={
            initialValues.status
          }
          name="status"
          required
        >
          <option value="ACTIVE">
            Activa
          </option>

          <option value="PENDING">
            Pendiente
          </option>

          <option value="SUSPENDED">
            Suspendida
          </option>

          <option value="CANCELLED">
            Cancelada
          </option>

          <option value="EXPIRED">
            Vencida
          </option>
        </select>
      </label>

      <label className={styles.field}>
        <span>Fecha de inicio *</span>

        <input
          value={startDate}
          max={endDate || undefined}
          onChange={(event) => {
            if (mode === "create" && (!dueDate || dueDate === startDate)) {
              setDueDate(event.target.value);
            }
            setStartDate(event.target.value);
          }}
          name="startsAt"
          required
          type="date"
        />
      </label>

      <label className={styles.field}>
        <span>{mode === "create" ? "Primer vencimiento *" : "Próximo vencimiento"}</span>

        <input
          value={dueDate}
          min={startDate}
          max={endDate || undefined}
          required={mode === "create"}
          onChange={(event) => setDueDate(event.target.value)}
          name="renewsAt"
          type="date"
        />

        <small>
          {mode === "create"
            ? "Si ya recibiste el primer pago, elige la fecha de la siguiente cuota."
            : "Los avisos y el registro del pago corresponden a esta fecha."}
        </small>
      </label>

      <label className={styles.field}>
        <span>Fecha de término</span>

        <input
          value={endDate}
          min={dueDate || startDate}
          onChange={(event) => setEndDate(event.target.value)}
          name="endsAt"
          type="date"
        />
      </label>

      <label className={styles.field}>
        <span>
          Solicitudes utilizadas
        </span>

        <input
          defaultValue={
            initialValues.requestsUsed
          }
          min="0"
          name="requestsUsed"
          required
          step="1"
          type="number"
        />
      </label>

      <label
        className={`${styles.field} ${styles.fullWidth}`}
      >
        <span>Notas internas</span>

        <textarea
          defaultValue={
            initialValues.notes
          }
          name="notes"
          placeholder="Condiciones comerciales, descuentos, acuerdos o antecedentes relevantes."
          rows={6}
        />
      </label>
    </div>
  );
}
