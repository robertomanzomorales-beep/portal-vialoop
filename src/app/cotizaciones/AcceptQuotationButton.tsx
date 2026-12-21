"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { acceptQuotation } from "./actions";
import styles from "./cotizaciones.module.css";

export default function AcceptQuotationButton({
  quotationId,
  quotationNumber,
  version,
  expired,
  repairOnly = false,
}: {
  quotationId: string;
  quotationNumber: string;
  version: string;
  expired: boolean;
  repairOnly?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  const accept = () => {
    if (
      !window.confirm(
        repairOnly
          ? `¿Completar el vínculo comercial de ${quotationNumber}? Se conciliará con su venta y cobro sin duplicar registros.`
          : (expired ? "La vigencia de la propuesta terminó. " : "") +
            `¿Confirmas que ${quotationNumber} fue aceptada? Se crearán la venta y el cobro pendiente.`,
      )
    ) {
      return;
    }

    setError("");
    startTransition(async () => {
      try {
        const result = await acceptQuotation(quotationId, version);

        if (!result.ok) {
          setError(result.message);
          return;
        }

        router.refresh();
      } catch {
        setError("No fue posible confirmar la cotización. Actualiza la página e inténtalo nuevamente.");
      }
    });
  };

  return (
    <div className={styles.acceptAction}>
      <button
        className={styles.acceptButton}
        disabled={pending}
        onClick={accept}
        type="button"
      >
        {pending
          ? "Conciliando..."
          : repairOnly
            ? "Completar vínculo"
            : "Aceptar y crear venta"}
      </button>
      {error ? <small role="alert">{error}</small> : null}
    </div>
  );
}
