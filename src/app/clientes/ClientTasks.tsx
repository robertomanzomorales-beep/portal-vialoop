import { requireUser } from "@/lib/auth";
import { getLatestClientOperationTasks } from "@/lib/client-operation";
import { prisma } from "@/lib/prisma";
import { isClientOperationTask, parseScheduledTaskMetadata } from "@/lib/scheduled-task";
import PlanningManager from "../planificacion/PlanningManager";
import ClientOperationBoard from "./ClientOperationBoard";
import { chileDateKey } from "./client-view";
import styles from "./clientes.module.css";

type TaskClient = {
  id: string;
  name: string;
  service: string;
};

export default async function ClientTasks({ client }: { client?: TaskClient }) {
  const user = await requireUser();
  const [logs, clients, projects, team] = await Promise.all([
    prisma.activityLog.findMany({
      where: {
        entityType: "ScheduledTask",
        ...(client ? { clientId: client.id } : {
          OR: [{ clientId: null }, { client: { status: "ACTIVE" } }],
        }),
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        metadata: true,
        createdAt: true,
        client: { select: { id: true, businessName: true, tradeName: true } },
        project: { select: { id: true, name: true, domain: true } },
      },
    }),
    client ? [] : prisma.client.findMany({
      where: { status: "ACTIVE" },
      orderBy: { businessName: "asc" },
      select: { id: true, businessName: true, tradeName: true },
    }),
    prisma.project.findMany({
      where: client ? { clientId: client.id } : { client: { status: "ACTIVE" } },
      orderBy: { name: "asc" },
      select: { id: true, clientId: true, name: true, domain: true },
    }),
    client ? prisma.user.findMany({
      where: { active: true, role: { in: ["ADMIN", "COLLABORATOR"] } },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }) : [],
  ]);

  const tasks = logs.flatMap((log) => {
    const metadata = parseScheduledTaskMetadata(log.metadata);
    if (!metadata || (metadata.clientId && !log.client)) return [];
    return [{
      id: log.id,
      createdAt: log.createdAt.toISOString(),
      metadata: {
        ...metadata,
        clientId: log.client?.id ?? "",
        clientName: log.client?.tradeName || log.client?.businessName || "",
        projectId: log.project?.id ?? "",
        projectName: log.project?.domain || log.project?.name || "",
      },
    }];
  });
  const today = chileDateKey();
  const stages = client
    ? getLatestClientOperationTasks(tasks.filter(({ metadata }) => isClientOperationTask(metadata)))
    : [];
  const stageIds = new Set(stages.map(({ id }) => id));

  return (
    <div className={styles.clientPanels}>
      <PlanningManager
        clients={clients.map(({ id, tradeName, businessName }) => ({ id, name: tradeName || businessName }))}
        initialClientId={client?.id ?? ""}
        key={client?.id ?? "all"}
        projects={projects.map(({ id, clientId, name, domain }) => ({ id, clientId, name: domain || name }))}
        tasks={tasks.filter(({ id }) => !stageIds.has(id))}
        today={today}
      />
      {client && (
        <details className={styles.implementation} open={stages.length > 0}>
          <summary>Etapas de implementación</summary>
          <ClientOperationBoard
            clientId={client.id}
            clientName={client.name}
            currentUserId={user.id}
            defaultServiceName={client.service}
            tasks={stages}
            teamMembers={team}
            today={today}
          />
        </details>
      )}
    </div>
  );
}
