import { verifyMailConnection } from "../src/lib/mail";
import { getSupportSmtpConnection } from "../src/lib/support-email";

// SMTP verify authenticates and disconnects without submitting a message.
// Connectivity from the build host is diagnostic, not a deployment gate.
async function checkMail() {
  const reminders = process.env.AUTO_RENEWAL_MODE?.trim().toLowerCase() === "live"
    && Boolean(process.env.CRON_SECRET?.trim());
  console.info("Avisos automáticos configurados:", reminders ? "sí" : "no");

  const accounts = ["default", "support", "payments", "billing"] as const;
  for (const account of accounts) {
    try {
      await verifyMailConnection(account === "support" ? getSupportSmtpConnection() : account);
      console.info("Verificación SMTP", account, "OK");
    } catch (error) {
      const { code, responseCode } = error as { code?: string; responseCode?: number };
      console.warn("Verificación SMTP", account, code ?? "ERROR", responseCode ?? "");
    }
  }
}

if (process.env.VERCEL_ENV === "production" || process.argv.includes("--check")) {
  void checkMail();
}
