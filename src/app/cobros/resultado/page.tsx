import { readFlowResult, type FlowResultParams } from "@/lib/flow-result";
import Link from "next/link";
import styles from "../cobros.module.css";

type ResultPageProps = {
  searchParams: Promise<FlowResultParams>;
};

export default async function ChargeResultPage({
  searchParams,
}: ResultPageProps) {
  const { state, order } = readFlowResult("/cobros/resultado", await searchParams);

  const messages: Record<string, { title: string; text: string }> = {
    pagado: {
      title: "Pago confirmado",
      text: "Flow confirmó el pago y el abono quedó registrado en la venta.",
    },
    pendiente: {
      title: "Pago pendiente",
      text: "Flow todavía mantiene la operación pendiente de confirmación.",
    },
    rechazado: {
      title: "Pago rechazado",
      text: "La operación fue rechazada y no se registró ningún abono.",
    },
    anulado: {
      title: "Pago anulado",
      text: "La operación fue anulada y el cobro continúa sin pago.",
    },
    error: {
      title: "No fue posible verificar el pago",
      text: "Si ya pagaste, contacta a Vialoop antes de repetir la operación.",
    },
  };
  const message = messages[state] ?? messages.error;

  return (
    <main className={styles.resultPage}>
      <section className={styles.resultCard}>
        <span className={styles.eyebrow}>Resultado Flow</span>
        <h1>{message.title}</h1>
        <p>{message.text}</p>
        {order ? <small>Orden Flow: {order}</small> : null}
        <Link className={styles.primaryButton} href="https://www.vialoop.cl">
          Ir a Vialoop
        </Link>
      </section>
    </main>
  );
}
