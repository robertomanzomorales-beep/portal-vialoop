import { NextResponse } from "next/server";
import { synchronizeSaleFlowPayment } from "@/lib/sale-flow-payment-processor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const tokens = form?.getAll("token");
  if (tokens?.length !== 1 || typeof tokens[0] !== "string" || !tokens[0].trim()) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  try {
    const { state, alreadyProcessed } = await synchronizeSaleFlowPayment(tokens[0]);
    console.info("Confirmación Flow de cobro manual", { state, alreadyProcessed });
    return new NextResponse("OK", { status: 200 });
  } catch {
    console.error("No se pudo verificar la confirmación Flow del cobro manual.");
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
