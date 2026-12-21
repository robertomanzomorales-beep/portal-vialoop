import nodemailer, { type SendMailOptions } from "nodemailer";
import {
  buildVialoopEmailLayout,
  normalizeVialoopEmailHtml,
  plainTextEmailContent,
} from "@/lib/vialoop-email";

export type EmailAccount =
  | "default"
  | "payments"
  | "billing";

type EmailAttachment = {
  filename: string;
  content: Buffer | Uint8Array;
  contentType?: string;
};

type SendEmailInput = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  mailAccount?: EmailAccount;
  attachments?: EmailAttachment[];
  signal?: AbortSignal;
  retryOnSmtpConnectionFailure?: boolean;
};

type SmtpConnection = {
  host: string;
  port: number;
  user: string;
  password: string;
  secure?: boolean;
};

type MailConfiguration = SmtpConnection & {
  fromEmail: string;
  fromName: string;
  replyTo: string;
};

function configurationError(message: string) {
  return Object.assign(new Error(message), { code: "ECONFIG" });
}

function getRequiredEnvironmentVariable(
  name: string,
) {
  const value =
    process.env[name];

  if (
    !value ||
    value.trim().length === 0
  ) {
    throw configurationError(
      `Falta configurar la variable de entorno ${name}.`,
    );
  }

  return value.trim();
}

function getOptionalEnvironmentVariable(
  name: string,
) {
  const value =
    process.env[name]?.trim();

  return value &&
    value.length > 0
    ? value
    : undefined;
}

function parseSmtpPort(
  rawPort: string,
  variableName: string,
) {
  const port =
    Number(rawPort);

  if (
    !Number.isInteger(port) ||
    port <= 0 || port > 65535
  ) {
    throw configurationError(
      `La variable ${variableName} no contiene un puerto válido.`,
    );
  }

  return port;
}

function getAccountPrefix(
  account: EmailAccount,
) {
  if (
    account === "payments"
  ) {
    return "PAYMENTS_SMTP";
  }

  if (
    account === "billing"
  ) {
    return "BILLING_SMTP";
  }

  return "SMTP";
}

function getDefaultAccountName(
  account: EmailAccount,
) {
  if (
    account === "payments"
  ) {
    return "Vialoop Pagos";
  }

  if (
    account === "billing"
  ) {
    return "Vialoop Facturación";
  }

  return "Vialoop Hosting";
}

function getMailConfiguration(
  account: EmailAccount,
): MailConfiguration {
  const prefix =
    getAccountPrefix(account);

  const host =
    getOptionalEnvironmentVariable(
      `${prefix}_HOST`,
    ) ||
    getRequiredEnvironmentVariable(
      "SMTP_HOST",
    );

  const accountPort =
    getOptionalEnvironmentVariable(
      `${prefix}_PORT`,
    );

  const defaultPort =
    getOptionalEnvironmentVariable(
      "SMTP_PORT",
    ) ||
    "465";

  const port =
    parseSmtpPort(
      accountPort ||
        defaultPort,
      accountPort
        ? `${prefix}_PORT`
        : "SMTP_PORT",
    );

  const user =
    getRequiredEnvironmentVariable(
      `${prefix}_USER`,
    );

  const password =
    getRequiredEnvironmentVariable(
      `${prefix}_PASSWORD`,
    );

  const fromEmail =
    getOptionalEnvironmentVariable(
      `${prefix}_FROM_EMAIL`,
    ) ||
    user;

  const fromName =
    getOptionalEnvironmentVariable(
      `${prefix}_FROM_NAME`,
    ) ||
    getDefaultAccountName(
      account,
    );

  const replyTo =
    getOptionalEnvironmentVariable(
      `${prefix}_REPLY_TO`,
    ) ||
    fromEmail;

  return {
    host,
    port,
    user,
    password,
    fromEmail,
    fromName,
    replyTo,
  };
}

function normalizeEmail(
  value?: string,
) {
  return value
    ?.trim()
    .toLowerCase();
}

function resolveMailAccount(
  requestedAccount?: EmailAccount,
  fromEmail?: string,
): EmailAccount {
  if (requestedAccount) {
    return requestedAccount;
  }

  const normalizedFromEmail =
    normalizeEmail(fromEmail);

  if (!normalizedFromEmail) {
    return "default";
  }

  const paymentsEmails = [
    "pagos@vialoop.cl",
    normalizeEmail(
      process.env
        .PAYMENTS_SMTP_USER,
    ),
    normalizeEmail(
      process.env
        .PAYMENTS_SMTP_FROM_EMAIL,
    ),
  ].filter(Boolean);

  if (
    paymentsEmails.includes(
      normalizedFromEmail,
    )
  ) {
    return "payments";
  }

  const billingEmails = [
    "facturacion@vialoop.cl",
    normalizeEmail(
      process.env
        .BILLING_SMTP_USER,
    ),
    normalizeEmail(
      process.env
        .BILLING_SMTP_FROM_EMAIL,
    ),
  ].filter(Boolean);

  if (
    billingEmails.includes(
      normalizedFromEmail,
    )
  ) {
    return "billing";
  }

  return "default";
}

function buildEmailHtml(
  text: string,
  subject: string,
) {
  return buildVialoopEmailLayout({
    eyebrow: "Comunicación Vialoop",
    title: subject,
    preheader: text.replace(/\s+/g, " ").trim().slice(0, 140),
    content: plainTextEmailContent(text),
    footer:
      "Vialoop Studio SpA · vialoop.cl<br />Para consultas, responde directamente a este mensaje.",
  });
}

function createTransporter(
  configuration: SmtpConnection,
  port = configuration.port,
  connectionTimeout = 6_000,
) {
  const secure = port === configuration.port ? configuration.secure ?? (port === 465) : port === 465;
  return nodemailer.createTransport({
    host: configuration.host,
    port,
    secure,
    requireTLS: !secure,
    connectionTimeout,
    greetingTimeout: connectionTimeout,
    socketTimeout: 15_000,
    dnsTimeout: 4_000,
    auth: {
      user: configuration.user,
      pass: configuration.password,
    },
  });
}

export function connectionFailedBeforeSending(error: unknown) {
  if (!(error instanceof Error)) return false;

  const { code, command, originalCode, syscall, timeoutType } = error as Error & {
    code?: string;
    command?: string;
    originalCode?: string;
    syscall?: string;
    timeoutType?: string;
  };

  // Nodemailer can report a socket failure as CONN even after connecting.
  // Require a TCP connect syscall or an explicit connection setup timeout.
  if (code === "EDNS") return true;
  return command === "CONN" && (
    (syscall === "connect" &&
      ["ETIMEDOUT", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"].includes(originalCode ?? code ?? "")) ||
    timeoutType === "CONNECT_TIMEOUT" ||
    timeoutType === "GREETING_TIMEOUT" ||
    timeoutType === "UPGRADE_TIMEOUT"
  );
}

async function withMailConnection<T>(
  configuration: SmtpConnection,
  run: (transport: ReturnType<typeof createTransporter>) => Promise<T>,
  allowFallback: boolean,
  signal?: AbortSignal,
) {
  try {
    return await run(createTransporter(configuration));
  } catch (error) {
    if (!allowFallback || signal?.aborted || !connectionFailedBeforeSending(error)) throw error;
    if (configuration.port !== 465 && configuration.port !== 587) throw error;
    const alternatePort = configuration.port === 465 ? 587 : 465;
    console.warn("Correo Vialoop: conexión alternativa", {
      port: alternatePort, region: process.env.VERCEL_REGION,
    });
    return run(createTransporter(configuration, alternatePort));
  }
}

export async function deliverVialoopMail(
  configuration: SmtpConnection,
  message: SendMailOptions & { signal?: AbortSignal },
  retryOnSmtpConnectionFailure = true,
) {
  const signal = message.signal
    ? AbortSignal.any([message.signal, AbortSignal.timeout(25_000)])
    : AbortSignal.timeout(25_000);
  const start = Date.now();
  try {
    const result = await withMailConnection(
      configuration,
      (transport) => transport.sendMail({ ...message, signal }),
      retryOnSmtpConnectionFailure,
      signal,
    );

    console.info("Correo Vialoop: transporte completado", {
      region: process.env.VERCEL_REGION,
      accepted: result.accepted.length,
      durationMs: Date.now() - start,
    });
    return result;
  } catch (error) {
    const details = error as { code?: string; command?: string; timeoutType?: string; responseCode?: number } | null;
    console.error("Correo Vialoop: transporte fallido", {
      region: process.env.VERCEL_REGION,
      code: details?.code,
      command: details?.command,
      timeoutType: details?.timeoutType,
      responseCode: details?.responseCode,
      durationMs: Date.now() - start,
    });
    throw error;
  }
}

export async function verifyMailConnection(account: EmailAccount | SmtpConnection = "default") {
  const connection = typeof account === "string" ? getMailConfiguration(account) : account;
  return withMailConnection(connection, (transport) => transport.verify(), true);
}

export async function sendEmail({
  to,
  subject,
  text,
  html,
  fromEmail,
  fromName,
  replyTo,
  mailAccount,
  attachments,
  signal,
  retryOnSmtpConnectionFailure,
}: SendEmailInput) {
  const resolvedAccount =
    resolveMailAccount(
      mailAccount,
      fromEmail,
    );

  const configuration = getMailConfiguration(resolvedAccount);

  const resolvedFromEmail =
    fromEmail?.trim() ||
    configuration.fromEmail;

  const resolvedFromName =
    fromName?.trim() ||
    configuration.fromName;

  const resolvedReplyTo =
    replyTo?.trim() ||
    configuration.replyTo;

  const preparedAttachments =
    attachments?.map(
      (attachment) => ({
        filename:
          attachment.filename,

        content:
          Buffer.from(
            attachment.content,
          ),

        contentType:
          attachment.contentType,
      }),
    );

  const message = {
      from: {
        name:
          resolvedFromName,

        address:
          resolvedFromEmail,
      },

      to,

      replyTo:
        resolvedReplyTo,

      subject,

      text,

      html: normalizeVialoopEmailHtml(
        html ??
          buildEmailHtml(
            text,
            subject,
          ),
      ),

      attachments:
        preparedAttachments,
      signal,
  };

  const result = await deliverVialoopMail(configuration, message, retryOnSmtpConnectionFailure);

  if (!result.messageId) {
    throw new Error(
      "El servidor SMTP no confirmó correctamente el envío.",
    );
  }

  return {
    messageId:
      result.messageId,

    accepted:
      result.accepted.map(
        String,
      ),

    rejected:
      result.rejected.map(
        String,
      ),

    response:
      result.response,

    account:
      resolvedAccount,
  };
}
