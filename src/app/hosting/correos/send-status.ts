import type { ClientSendResult } from "@/lib/client-mail";
import { resolveHostingRetry } from "./actions";

export const uncertain: ClientSendResult = {
  status: "pending",
  message: "Falta confirmar el envío. Tu mensaje sigue aquí. Evita repetirlo hasta verificar el resultado.",
};

export async function waitForSend(id: string, signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
  while (!deadline.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    if (deadline.aborted) break;
    try {
      const response = await fetch(`/hosting/correos/historial?tipo=estado&id=${id}`, {
        cache: "no-store",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(5_000)]),
      });
      if (response.redirected || response.status === 401) break;
      if (!response.ok) continue;
      const result: ClientSendResult = await response.json();
      if (!result.queued) return result;
      if (result.retryExpired) break;
    } catch {
      // A temporary failure reading the status must never trigger another delivery.
    }
  }
  if (signal.aborted) return uncertain;
  const latest = await resolveHostingRetry(id).catch(() => null);
  return latest && !latest.queued ? latest : uncertain;
}
