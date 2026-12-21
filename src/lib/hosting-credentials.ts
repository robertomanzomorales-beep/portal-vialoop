import "server-only";

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export function credentialId(clientId: string, projectId: string | null) {
  return "hosting-credential:" + JSON.stringify([clientId, projectId]);
}

// Keep the original AUTH_SECRET as HOSTING_ACCESS_KEY before rotating it on an existing installation.
function keys() {
  const secrets = [process.env.HOSTING_ACCESS_KEY, process.env.AUTH_SECRET];
  return secrets
    .filter((secret): secret is string => Boolean(secret && Buffer.byteLength(secret) >= 32))
    .map(secret => Buffer.from(hkdfSync("sha256", secret, "", "vialoop/hosting-access/v1", 32)));
}

export function sealHostingPassword(id: string, password: string) {
  const [key] = keys();
  if (!key) throw new Error("Falta la clave de protección del hosting.");

  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(id));
  const payload = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString("base64");
}

export function readHostingPassword(id: string, sealed: string) {
  const data = Buffer.from(sealed, "base64");
  for (const key of keys()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      // The record can predate a dedicated hosting key.
    }
  }
  return null;
}
