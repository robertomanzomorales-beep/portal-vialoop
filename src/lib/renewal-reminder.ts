import type { RenewalReminderType } from "@/generated/prisma/client";

export function getReminderInfo(days: number, monthly: boolean): { type: RenewalReminderType; label: string } {
  if (monthly && days > 7) return { type: "MANUAL", label: "Aviso 7 días antes" };
  if (monthly) return days > 0
    ? { type: "FIRST_NOTICE", label: "Primer aviso" }
    : { type: "FINAL_NOTICE", label: "Recordatorio final" };
  if (days < 0) return { type: "OVERDUE_NOTICE", label: "Seguimiento inmediato" };
  if (days <= 7) return { type: "FINAL_NOTICE", label: "Recordatorio final" };
  if (days <= 15) return { type: "SECOND_NOTICE", label: "Segundo recordatorio" };
  if (days <= 30) return { type: "FIRST_NOTICE", label: "Primer aviso" };
  return { type: "MANUAL", label: "Programado" };
}
