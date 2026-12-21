import { NextResponse } from "next/server";
import { expireHostingRetries } from "@/lib/client-mail";
import { processAutomaticRenewalEmails } from "@/lib/renewal-mailer";
import { reconcileRenewalRecords } from "@/lib/renewal-lifecycle";
import { processPendingConfirmations } from "@/lib/renewal-confirmation-email";
import { recoverSubscriptionCycles } from "@/lib/subscription-renewals";

export const dynamic =
  "force-dynamic";

export const maxDuration =
  60;

function isAuthorized(
  request: Request,
) {
  const cronSecret =
    process.env.CRON_SECRET?.trim();

  if (!cronSecret) {
    console.error(
      "CRON_SECRET no está configurado.",
    );

    return false;
  }

  const authorization =
    request.headers.get(
      "authorization",
    );

  return (
    authorization ===
    `Bearer ${cronSecret}`
  );
}

export async function GET(
  request: Request,
) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Solicitud no autorizada.",
      },
      {
        status: 401,
      },
    );
  }

  try {
    const deadline = Date.now() + 52_000;
    const mode =
      process.env.AUTO_RENEWAL_MODE
        ?.trim()
        .toLowerCase();
    const reconciliation =
      mode === "live"
        ? await reconcileRenewalRecords()
        : null;
    const cycles = mode === "live" ? await recoverSubscriptionCycles() : null;
    const [confirmations, result] = await Promise.all([
      mode === "live" ? processPendingConfirmations() : null,
      processAutomaticRenewalEmails(deadline),
      expireHostingRetries().catch(() => console.error("Error al cerrar reintentos de hosting.")),
    ]);
    console.info("Avisos de renovación", {
      mode: result.mode, cycles, reviewed: result.reviewed,
      sent: result.sent, skipped: result.skipped, errors: result.errors,
    });

    return NextResponse.json(
      {
        ok: true,
        executedAt:
          new Date().toISOString(),
        reconciliation,
        cycles,
        confirmations,
        result,
      },
      {
        status: 200,
      },
    );
  } catch (error) {
    console.error(
      "Error general del cron de renovaciones:",
      error,
    );

    return NextResponse.json(
      {
        ok: false,
        executedAt:
          new Date().toISOString(),
        error:
          error instanceof Error
            ? error.message
            : "Error desconocido.",
      },
      {
        status: 500,
      },
    );
  }
}
