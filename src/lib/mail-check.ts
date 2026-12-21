import { verifyMailConnection } from "@/lib/mail";
import { getSupportSmtpConnection } from "@/lib/support-email";

const accounts = [
  { key: "default", name: "Hosting" },
  { key: "support", name: "Soporte" },
  { key: "payments", name: "Pagos" },
  { key: "billing", name: "Facturación" },
] as const;

function describeFailure(code?: string) {
  switch (code) {
    case "EAUTH":
      return "Acceso rechazado";
    case "ECONFIG":
      return "Configuración incompleta";
    case "ETIMEDOUT":
      return "Tiempo de espera agotado";
    case "ETLS":
      return "Error de conexión segura";
    default:
      return "Sin conexión";
  }
}

// SMTP verify authenticates, then disconnects before submitting a message.
export async function checkMailAccounts() {
  return Promise.all(accounts.map(async ({ key, name }) => {
    try {
      await verifyMailConnection(key === "support" ? getSupportSmtpConnection() : key);
      return { name, ok: true, status: "Conectado" };
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      console.warn("Verificación SMTP", { key, code, region: process.env.VERCEL_REGION });
      return { name, ok: false, status: describeFailure(code) };
    }
  }));
}
