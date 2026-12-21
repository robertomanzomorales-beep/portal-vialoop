"use client";

import { useMemo, useState } from "react";
import styles from "../solicitudes.module.css";

type ClientOption = {
  id: string;
  name: string;
};

type ProjectOption = {
  id: string;
  clientId: string;
  name: string;
};

export default function ClientProjectSelector({
  clients,
  projects,
  initialClientId,
  initialProjectId = "",
  required = true,
}: {
  clients: ClientOption[];
  projects: ProjectOption[];
  initialClientId: string;
  initialProjectId?: string;
  required?: boolean;
}) {
  const [clientId, setClientId] = useState(initialClientId);
  const [projectId, setProjectId] = useState(initialProjectId);
  const availableProjects = useMemo(
    () => projects.filter((project) => project.clientId === clientId),
    [clientId, projects],
  );

  return (
    <>
      <label className={styles.field}>
        <span>{required ? "Cliente *" : "Cliente asociado"}</span>
        <select
          name="clientId"
          onChange={(event) => {
            setClientId(event.target.value);
            setProjectId("");
          }}
          required={required}
          value={clientId}
        >
          <option disabled={required} value="">{required ? "Seleccionar cliente" : "Sin cliente asociado"}</option>
          {clients.map((client) => (
            <option key={client.id} value={client.id}>{client.name}</option>
          ))}
        </select>
        {required && <small>Usaremos los datos de contacto de su ficha.</small>}
      </label>

      <label className={styles.field}>
        <span>Proyecto (opcional)</span>
        <select
          disabled={!clientId || availableProjects.length === 0}
          name="projectId"
          onChange={(event) => setProjectId(event.target.value)}
          value={projectId}
        >
          <option value="">
            {!clientId
              ? "Primero selecciona un cliente"
              : availableProjects.length === 0
                ? "Cliente sin proyectos"
                : "Sin proyecto específico"}
          </option>
          {availableProjects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
      </label>
    </>
  );
}
