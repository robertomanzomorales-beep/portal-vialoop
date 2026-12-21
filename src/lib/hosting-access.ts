export const accessFields = [
  "panelUrl", "username", "server", "accountReference", "recoveryEmail", "credentialReference", "notes",
] as const;

export type HostingDetails = Record<(typeof accessFields)[number], string>;
export type HostingAccessMetadata = HostingDetails & {
  updatedAt: string;
  updatedBy: string;
  hasPassword: boolean;
};

export function parseHostingAccessMetadata(value: unknown): HostingAccessMetadata | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  function text(key: string) {
    const field = fields[key];
    return typeof field === "string" ? field.trim() : "";
  }
  return {
    panelUrl: text("panelUrl"),
    username: text("username"),
    server: text("server"),
    accountReference: text("accountReference"),
    recoveryEmail: text("recoveryEmail"),
    credentialReference: text("credentialReference"),
    notes: text("notes"),
    updatedAt: text("updatedAt"),
    updatedBy: text("updatedBy"),
    hasPassword: fields.hasPassword === true,
  };
}

export function hasHostingAccessData(access: HostingDetails) {
  return accessFields.some(key => Boolean(access[key]));
}

// A copied cPanel URL can contain a temporary session. Keep only the reusable login URL.
export function panelAddress(input: string) {
  const raw = input.trim();
  if (!raw || /[\s\\]/.test(raw) || !(raw.startsWith("[") || /^[a-z0-9]/i.test(raw))) return "";
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !url.hostname) return "";
    if (url.protocol === "http:") url.protocol = "https:";
    if (url.port === "2082") url.port = "2083";
    if (/\/cpsess\d+|\/login\/?|\/execute\//i.test(url.pathname)) url.pathname = "/";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

export function suggestedPanel(domain?: string | null) {
  if (!domain) return "";
  const address = panelAddress(domain);
  if (!address) return "";
  const host = new URL(address).hostname.replace(/^www\./, "");
  if (!host.includes(".")) return "";
  return `https://${host}:2083/`;
}
