/** Resolves the optional SMTP settings into one explicit status.
 *
 *  Alert email is an optional channel. Its configuration must never be able to
 *  stop the API from booting (that is what took production down on 2026-12-04),
 *  so this resolver is deliberately forgiving: every problem becomes a reason
 *  string instead of a thrown error. `SMTP_REQUIRED=true` is the opt-in escape
 *  hatch where Joi turns those problems back into a boot failure.
 *
 *  Reasons name environment variables only. Never pass a value (host, user,
 *  password, address) into a log line or a health response through this module.
 */

export type EmailConfigInput = {
  host?: string | null;
  port?: string | number | null;
  secure?: string | boolean | null;
  user?: string | null;
  password?: string | null;
  from?: string | null;
};

export type EmailConfig = {
  /** True only when every setting needed to send is present and well formed. */
  configured: boolean;
  /** Human-readable variable names only; empty when configured. */
  reasons: string[];
  host?: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from?: string;
};

export const DEFAULT_SMTP_PORT = 587;

/** Deliberately loose: the mail server is the final authority on deliverability.
 *  This only catches obvious mistakes so a typo disables email instead of
 *  crashing the API. */
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(
  value: string | number | boolean | null | undefined,
): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveEmailConfig(input: EmailConfigInput): EmailConfig {
  const reasons: string[] = [];

  const host = text(input.host);
  const from = text(input.from);
  const user = text(input.user);
  const password = text(input.password);

  if (!host) reasons.push('SMTP_HOST is missing');
  if (!from) {
    reasons.push('SMTP_FROM is missing');
  } else if (!EMAIL_ADDRESS.test(from)) {
    reasons.push('SMTP_FROM is not a valid email address');
  }

  let port = DEFAULT_SMTP_PORT;
  const rawPort = text(input.port);
  if (rawPort !== undefined) {
    const parsed = Number(rawPort);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      reasons.push('SMTP_PORT must be an integer between 1 and 65535');
    } else {
      port = parsed;
    }
  }

  let secure = false;
  const rawSecure = text(input.secure)?.toLowerCase();
  if (rawSecure !== undefined) {
    if (rawSecure === 'true' || rawSecure === '1') {
      secure = true;
    } else if (rawSecure === 'false' || rawSecure === '0') {
      secure = false;
    } else {
      reasons.push('SMTP_SECURE must be true or false');
    }
  }

  // Only one half of the credential pair is a configuration error: it would
  // otherwise send unauthenticated mail to a relay that expects auth.
  if (Boolean(user) !== Boolean(password)) {
    reasons.push('SMTP_USER and SMTP_PASSWORD must be set together');
  }

  return {
    configured: reasons.length === 0,
    reasons,
    host,
    port,
    secure,
    user,
    password,
    from,
  };
}
