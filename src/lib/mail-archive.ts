import "server-only";

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Set MAIL_ARCHIVE_KEY to the original AUTH_SECRET before rotating AUTH_SECRET
// on installations that have already written messages using the fallback.
function archiveKeys() {
  return [process.env.MAIL_ARCHIVE_KEY, process.env.AUTH_SECRET]
    .filter((key): key is string => Boolean(key && Buffer.byteLength(key) >= 32));
}

function keyFor(secret: string) {
  return Buffer.from(hkdfSync("sha256", secret, "", "vialoop/mail-archive/v1", 32));
}

export function protectMailText(logId: string, text: string) {
  const [secret] = archiveKeys();
  if (!secret) throw new Error("No se pudo proteger la copia del mensaje.");

  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret), nonce);
  cipher.setAAD(Buffer.from(logId));
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function openMailText(logId: string, payload: string) {
  const bytes = Buffer.from(payload, "base64");
  for (const secret of archiveKeys()) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", keyFor(secret), bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(logId));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      // Earlier messages may have been archived before a separate key was configured.
    }
  }
  return null;
}

export function maskMailCredentials(text: string) {
  return text.replace(
    /\b(contrase[ñn]a|clave(?: de acceso)?|password|pass|token|api[ _-]?key)\s*(?::|=|es\b)\s*[^\r\n]+/gi,
    "$1: [oculta]",
  );
}
