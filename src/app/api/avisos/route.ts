import { getCurrentUser } from "@/lib/auth";
import { getPortalAlerts } from "@/lib/portal-alerts";

export async function GET() {
  if (!(await getCurrentUser())) {
    return new Response(null, { status: 401 });
  }

  return Response.json(await getPortalAlerts(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
