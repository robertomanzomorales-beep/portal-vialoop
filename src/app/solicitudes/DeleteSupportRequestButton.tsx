import RequestForm from "./RequestForm";

import { deleteSupportRequest } from "./actions";
import styles from "./solicitudes.module.css";

export default function DeleteSupportRequestButton({
  requestId,
  requestNumber,
}: {
  requestId: string;
  requestNumber: number;
}) {
  const action =
    deleteSupportRequest.bind(
      null,
      requestId,
    );

  return (
    <RequestForm
      action={action}
      confirmMessage={"¿Eliminar la solicitud #" + String(requestNumber).padStart(4, "0") + "? Esta acción no se puede deshacer."}
    >
      <button
        className={styles.dangerButton}
        type="submit"
      >
        Eliminar
      </button>
    </RequestForm>
  );
}
