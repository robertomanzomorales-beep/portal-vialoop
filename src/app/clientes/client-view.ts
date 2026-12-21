import type { RenewalStatus, RenewalType, SupportStatus, ClientStatus } from "@/generated/prisma/client";

export const openRenewals: RenewalStatus[] = ["UPCOMING", "NOTIFIED", "EXPIRED"];
export const closedRequests: SupportStatus[] = ["COMPLETED", "REJECTED", "OUT_OF_SCOPE"];

export const clientLabels: Record<ClientStatus, string> = {
  ACTIVE: "Activo",
  SUSPENDED: "Suspendido",
  FINISHED: "Finalizado",
};

export const serviceLabels: Record<RenewalType, string> = {
  DOMAIN: "Dominio",
  HOSTING: "Hosting",
  EMAIL: "Correo",
  SSL: "Certificado SSL",
  SUBSCRIPTION: "Plan",
  ADDITIONAL_SERVICE: "Servicio adicional",
};

const dateFormat = new Intl.DateTimeFormat("es-CL", {
  day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
});

export function formatDate(value: Date | null) {
  return value ? dateFormat.format(value) : "Sin fecha";
}

export type DirectoryFilters = {
  q?: string;
  filtro?: string;
  orden?: string;
  pagina?: string;
};

export function directoryQuery(filters: DirectoryFilters, vista?: string) {
  const params = new URLSearchParams();
  if (vista) params.set("vista", vista);
  for (const field of ["q", "filtro", "orden", "pagina"] as const) {
    const value = filters[field];
    if (value && typeof value === "string") params.set(field, value.slice(0, 160));
  }
  return params.size ? `?${params}` : "";
}

export function chileDateKey() {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Santiago",
  }).format(new Date());
}
