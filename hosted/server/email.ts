import nodemailer from 'nodemailer';
import type { NightmailConfig, SmtpConfig } from './config.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export type EmailSenderKind = 'nightmail' | 'smtp' | 'log' | 'unconfigured';

export interface EmailSender {
  readonly kind: EmailSenderKind;
  send(message: EmailMessage): Promise<void>;
  close(): void;
}

export class EmailNotConfiguredError extends Error {
  override name = 'EmailNotConfiguredError';
  constructor() {
    super(
      'Email delivery is not configured; set HOSTED_EMAIL_PROVIDER=nightmail with NIGHTMAIL_API_KEY and HOSTED_EMAIL_FROM, or configure HOSTED_SMTP_HOST, HOSTED_SMTP_FROM and SMTP credentials',
    );
  }
}

export class EmailDeliveryError extends Error {
  override name = 'EmailDeliveryError';
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const NIGHTMAIL_DEFAULT_TIMEOUT_MS = 10_000;
const NIGHTMAIL_PATH = '/v1/emails/send';
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Build a password-reset link on the public APP_URL (the UI page reads `token` from the query). */
export function buildPasswordResetUrl(appUrl: string, token: string): string {
  const url = new URL('/reset-password', appUrl);
  url.searchParams.set('token', token);
  return url.toString();
}

/** Build an email-verification link that hits Better Auth and then lands on the dashboard. */
export function buildVerificationUrl(appUrl: string, token: string): string {
  const url = new URL('/api/auth/verify-email', appUrl);
  url.searchParams.set('token', token);
  url.searchParams.set('callbackURL', '/dashboard?verified=1');
  return url.toString();
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function fallbackHtml(text: string): string {
  return `<p>${escapeHtml(text).replace(/\r?\n/g, '<br>')}</p>`;
}

function htmlParagraph(text: string): string {
  return `<p>${escapeHtml(text)}</p>`;
}

function htmlLink(link: string): string {
  const safe = escapeHtml(link);
  return `<p><a href="${safe}">${safe}</a></p>`;
}

export function passwordResetEmail(appName: string, to: string, link: string, ttlSeconds: number): EmailMessage {
  const minutes = Math.max(1, Math.round(ttlSeconds / 60));
  const intro = `Someone requested a password reset for your ${appName} account.`;
  const instruction = `Open this link within ${minutes} minutes to choose a new password:`;
  const notice = 'If you did not request this, you can ignore this email; your password has not changed.';
  return {
    to,
    subject: `Reset your ${appName} password`,
    text: [intro, '', instruction, link, '', notice].join('\n'),
    html: [htmlParagraph(intro), htmlParagraph(instruction), htmlLink(link), htmlParagraph(notice)].join('\n'),
  };
}

export function verificationEmail(appName: string, to: string, link: string, ttlSeconds: number): EmailMessage {
  const minutes = Math.max(1, Math.round(ttlSeconds / 60));
  const intro = `Welcome to ${appName}.`;
  const instruction = `Open this link within ${minutes} minutes to verify your email address:`;
  const notice = 'If you did not create this account, you can ignore this email.';
  return {
    to,
    subject: `Verify your email for ${appName}`,
    text: [intro, '', instruction, link, '', notice].join('\n'),
    html: [htmlParagraph(intro), htmlParagraph(instruction), htmlLink(link), htmlParagraph(notice)].join('\n'),
  };
}

function smtpSender(smtp: SmtpConfig): EmailSender {
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    ...(smtp.user && smtp.pass ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    tls: { minVersion: 'TLSv1.2' },
  });
  return {
    kind: 'smtp',
    send: async (message) => {
      await transport.sendMail({
        from: smtp.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
    },
    close: () => transport.close(),
  };
}

/** Extract only a short uppercase error code from a Nightmail error body; never the raw text. */
async function safeNightmailErrorCode(response: Response): Promise<string | null> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const nested = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : null;
  for (const candidate of [nested?.code, nested?.type, record.code, typeof record.error === 'string' ? record.error : null]) {
    if (typeof candidate === 'string' && SAFE_ERROR_CODE.test(candidate)) return candidate;
  }
  return null;
}

function nightmailSender(nightmail: NightmailConfig): EmailSender {
  const endpoint = `${nightmail.apiUrl.replace(/\/+$/, '')}${NIGHTMAIL_PATH}`;
  const timeoutMs = nightmail.timeoutMs ?? NIGHTMAIL_DEFAULT_TIMEOUT_MS;
  return {
    kind: 'nightmail',
    send: async (message) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();
      try {
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json',
              authorization: `Bearer ${nightmail.apiKey}`,
            },
            body: JSON.stringify({
              from: nightmail.from,
              to: message.to,
              subject: message.subject,
              html: message.html ?? fallbackHtml(message.text),
              text: message.text,
              kind: 'transactional',
            }),
            signal: controller.signal,
          });
        } catch {
          if (controller.signal.aborted) {
            throw new EmailDeliveryError(`Nightmail email delivery timed out after ${timeoutMs} ms`);
          }
          throw new EmailDeliveryError('Nightmail email delivery failed: network error');
        }
        if (!response.ok) {
          const code = await safeNightmailErrorCode(response);
          throw new EmailDeliveryError(
            `Nightmail rejected the email (HTTP ${response.status}${code ? `, ${code}` : ''})`,
            response.status,
          );
        }
        await response.text().catch(() => '');
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => {},
  };
}

function unconfiguredSender(): EmailSender {
  return {
    kind: 'unconfigured',
    send: async () => {
      throw new EmailNotConfiguredError();
    },
    close: () => {},
  };
}

/**
 * Nightmail when configured, else SMTP, else (outside production) a log-only
 * sender that prints the message including its link so local/test flows work.
 * In production an unconfigured or incomplete mailer fails every send and
 * never logs tokens or links.
 */
export function createEmailSender(
  options: { smtp: SmtpConfig | null; nightmail?: NightmailConfig | null; logLinks: boolean },
  log: (message: string) => void,
): EmailSender {
  if (options.nightmail) {
    const { apiKey, apiUrl, from } = options.nightmail;
    if (!apiKey.trim() || !apiUrl.trim() || !from.trim()) return unconfiguredSender();
    return nightmailSender(options.nightmail);
  }
  if (options.smtp) return smtpSender(options.smtp);
  if (options.logLinks) {
    return {
      kind: 'log',
      send: async (message) => {
        log(`email not sent (development/test); to=${message.to}\nSubject: ${message.subject}\n${message.text}`);
      },
      close: () => {},
    };
  }
  return unconfiguredSender();
}
