import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

export type FlowResultParams = {
  estado?: string;
  orden?: string;
  vence?: string;
  firma?: string;
};

function signature(path: string, state: string, order: string, expires: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("Falta configurar la firma del comprobante de pago.");
  return createHmac("sha256", secret)
    .update(JSON.stringify(["flow-result", path, state, order, expires]))
    .digest("base64url");
}

// Only a server-verified response from Flow can produce a payment result link.
export function signFlowResult(url: URL, state: string, flowOrder: number) {
  const expires = String(Date.now() + 30 * 60_000);
  const order = String(flowOrder);
  const signed = signature(url.pathname, state, order, expires);
  url.search = new URLSearchParams({ estado: state, orden: order, vence: expires, firma: signed }).toString();
}

export function readFlowResult(path: string, params: FlowResultParams) {
  const { estado, orden, vence, firma } = params;
  const invalid = { state: "error", order: "" };
  if (
    typeof estado !== "string" || typeof orden !== "string" ||
    typeof vence !== "string" || typeof firma !== "string" ||
    !/^\d+$/.test(orden) || !/^\d+$/.test(vence) || Number(vence) < Date.now()
  ) return invalid;

  const expected = Buffer.from(signature(path, estado, orden, vence));
  const received = Buffer.from(firma);
  return expected.length === received.length && timingSafeEqual(expected, received)
    ? { state: estado, order: orden }
    : invalid;
}
