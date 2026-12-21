import "server-only";

import type { BillingCycle } from "@/generated/prisma/client";

const chileDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Santiago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function serviceDay(value: Date) {
  return chileDate.format(value);
}

const monthsPerCycle: Record<BillingCycle, number> = {
  MONTHLY: 1,
  SEMIANNUAL: 6,
  ANNUAL: 12,
};

// Advance on the Santiago calendar. A short month clamps its own payment
// date only, so Jan 31 → Feb 28 → Mar 31 even when the plan began mid-month.
export function advanceCycle(due: Date, cycle: BillingCycle, anchor = due) {
  const [year, month] = serviceDay(due).split("-").map(Number);
  const day = Number(serviceDay(anchor).slice(-2));
  const target = month - 1 + monthsPerCycle[cycle];
  const lastDay = new Date(Date.UTC(year, target + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, target, Math.min(day, lastDay), 12));
}

export function isShortMonthEnd(due: Date) {
  const [year, month, day] = serviceDay(due).split("-").map(Number);
  return day < 31 && day === new Date(Date.UTC(year, month, 0)).getUTCDate();
}
