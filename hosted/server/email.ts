import nodemailer from 'nodemailer';
import type { SmtpConfig } from './config.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export type EmailSenderKind = 'smtp' | 'log' | 'unconfigured';

export interface EmailSender {
  readonly kind: EmailSenderKind;
  send(message: EmailMessage): Promise<void>;
  close(): void;
}

export class EmailNotConfiguredError extends Error {
  override name = 'EmailNotConfiguredError';
  constructor() {
    super('Email delivery is not configured; set HOSTED_SMTP_HOST, HOSTED_SMTP_FROM and SMTP credentials');
  }
}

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

export function passwordResetEmail(appName: string, to: string, link: string, ttlSeconds: number): EmailMessage {
  const minutes = Math.max(1, Math.round(ttlSeconds / 60));
  return {
    to,
    subject: `Reset your ${appName} password`,
    text: [
      `Someone requested a password reset for your ${appName} account.`,
      '',
      `Open this link within ${minutes} minutes to choose a new password:`,
      link,
      '',
      'If you did not request this, you can ignore this email; your password has not changed.',
    ].join('\n'),
  };
}

export function verificationEmail(appName: string, to: string, link: string, ttlSeconds: number): EmailMessage {
  const minutes = Math.max(1, Math.round(ttlSeconds / 60));
  return {
    to,
    subject: `Verify your email for ${appName}`,
    text: [
      `Welcome to ${appName}.`,
      '',
      `Open this link within ${minutes} minutes to verify your email address:`,
      link,
      '',
      'If you did not create this account, you can ignore this email.',
    ].join('\n'),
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
      await transport.sendMail({ from: smtp.from, to: message.to, subject: message.subject, text: message.text });
    },
    close: () => transport.close(),
  };
}

/**
 * SMTP when configured. Outside production, an unconfigured mailer logs the
 * message (including its link) so local/test flows work. In production an
 * unconfigured mailer fails every send and never logs tokens or links.
 */
export function createEmailSender(
  options: { smtp: SmtpConfig | null; logLinks: boolean },
  log: (message: string) => void,
): EmailSender {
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
  return {
    kind: 'unconfigured',
    send: async () => {
      throw new EmailNotConfiguredError();
    },
    close: () => {},
  };
}
