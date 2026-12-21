import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  if (!(await getCurrentUser())) return new Response(null, { status: 401 });

  // Load only when the finder opens. Typing searches the same snapshot locally.
  const clients = await prisma.client.findMany({
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    select: {
      id: true, status: true, tradeName: true, businessName: true,
      mainContactName: true, email: true, rut: true, phone: true,
      projects: { select: { domain: true } },
    },
  });
  return Response.json(clients, { headers: { "Cache-Control": "private, no-store" } });
}
