import { signFlowResult } from "@/lib/flow-result";
import { after, NextResponse } from "next/server";
import { sendQueuedConfirmation } from "@/lib/renewal-confirmation-email";

import {
  synchronizeFlowPayment,
} from "@/lib/flow-payment-processor";

export const maxDuration = 60;

export const runtime =
  "nodejs";

export const dynamic =
  "force-dynamic";

async function getToken(
  request: Request,
) {
  const formData =
    await request.formData();

  const token =
    formData.get(
      "token",
    );

  if (
    typeof token !==
      "string" ||
    !token.trim()
  ) {
    throw new Error(
      "Flow no envió el token de retorno.",
    );
  }

  return token.trim();
}

function getPublicState(
  state:
    | "paid"
    | "pending"
    | "rejected"
    | "cancelled",
) {
  const states = {
    paid:
      "pagado",

    pending:
      "pendiente",

    rejected:
      "rechazado",

    cancelled:
      "anulado",
  };

  return states[state];
}

export async function POST(
  request: Request,
) {
  const resultUrl =
    new URL(
      "/pagos/resultado",
      request.url,
    );

  try {
    const token =
      await getToken(
        request,
      );

    const result =
      await synchronizeFlowPayment(token);

    const confirmationId = result.confirmationId;
    if (confirmationId) {
      after(async () => {
        await sendQueuedConfirmation(confirmationId);
      });
    }

    signFlowResult(resultUrl, getPublicState(result.state), result.flowOrder);

    return NextResponse.redirect(
      resultUrl,
      303,
    );
  } catch (error) {
    console.error(
      "Error al procesar el retorno de Flow:",
      error,
    );

    resultUrl.searchParams.set(
      "estado",
      "error",
    );

    return NextResponse.redirect(
      resultUrl,
      303,
    );
  }
}