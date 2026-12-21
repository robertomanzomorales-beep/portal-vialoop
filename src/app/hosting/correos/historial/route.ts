import { getMailDetail, hostingSendStatus } from "@/lib/mail-history";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const source = params.get("tipo");
  const clientId = params.get("cliente");
  if (!id || id.length > 256 || (source !== "correo" && source !== "aviso" && source !== "estado")) {
    return new Response(null, { status: 400 });
  }

  const detail = source === "estado" ? await hostingSendStatus(id) : await getMailDetail(id, source, clientId);
  if (!detail) return new Response(null, { status: 404 });

  return Response.json(detail, { headers: { "Cache-Control": "private, no-store" } });
}
