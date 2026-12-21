import { redirect } from "next/navigation";

export default async function PlanningPage({
  searchParams,
}: {
  searchParams: Promise<{ cliente?: string }>;
}) {
  const { cliente } = await searchParams;
  redirect(
    cliente
      ? `/clientes/${encodeURIComponent(cliente)}?vista=tareas#task-editor`
      : "/clientes?vista=tareas",
  );
}
