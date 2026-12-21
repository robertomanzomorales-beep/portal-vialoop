"use server";

import { randomUUID } from "node:crypto";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { testDelivery, testSenders } from "@/lib/mail-test";
import { recipientAddress } from "@/lib/recipient-address";

type Outcome = { name: string; status: string; message: string };
export type TestResult = {
  reference: string;
  requestedAt: string;
  to: string;
  results: Outcome[];
  warning?: string;
};

const entityType = "MailDeliveryTest";

export async function lastMailTest(): Promise<TestResult | null> {
  const user = await requireAdmin();
  const latest = await prisma.activityLog.findFirst({
    where: { userId: user.id, entityType },
    orderBy: { createdAt: "desc" },
    select: { metadata: true, createdAt: true },
  });
  if (!latest?.metadata) return null;
  const { reference, to, results } = latest.metadata as TestResult;
  return { reference, to, requestedAt: latest.createdAt.toISOString(), results: results.map(({ name, status, message }) => ({ name, status, message })) };
}

export async function runMailTest(data: FormData): Promise<TestResult | string> {
  const user = await requireAdmin();
  const to = recipientAddress(String(data.get("recipient") ?? ""));
  const request = String(data.get("request") ?? "");
  const selected = data.getAll("sender");
  const senders = testSenders.filter(({ key }) => selected.includes(key));
  if (!senders.length) return "Elige al menos un remitente.";
  if (to.length > 254 || !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(to)) {
    return "Ingresa una única dirección de correo válida.";
  }
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(request)) {
    return "Vuelve a abrir la ventana de prueba.";
  }

  const id = `mail-test-${request}`;
  const reference = `VLP${randomUUID().slice(0, 8).toUpperCase()}`;
  // Claim once across tabs and retries. Never hold a DB connection during SMTP.
  const reserved = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
    const recent = await tx.activityLog.findFirst({
      where: {
        userId: user.id, entityType,
        OR: [{ id }, { createdAt: { gte: new Date(Date.now() - 60_000) } }],
      },
      select: { id: true },
    });
    if (recent) return false;
    const results = senders.map(({ label }) => ({ name: label, status: "unknown", message: "Resultado por confirmar" }));
    const entry = await tx.activityLog.create({
      select: { createdAt: true },
      data: {
        id, entityType, userId: user.id, action: "MAIL_TEST_STARTED", description: reference,
        metadata: { reference, to, results },
      },
    });
    return entry.createdAt;
  });
  if (!reserved) return "Ya solicitaste una prueba. Consulta el último resultado y espera un minuto antes de repetirla.";

  const results = await Promise.all(senders.map(sender => testDelivery(sender, to, reference)));
  const recorded = await prisma.activityLog.update({
    where: { id },
    data: { action: "MAIL_TEST_FINISHED", metadata: { reference, to, results } },
  }).catch(() => null);
  return {
    reference, to, requestedAt: reserved.toISOString(),
    results: results.map(({ name, status, message }) => ({ name, status, message })),
    ...(!recorded && { warning: "El portal no pudo guardar el resultado. Conserva la referencia de esta prueba." }),
  };
}
