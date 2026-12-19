import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import type { ClientMetadataResourceFetch } from '@better-auth/oauth-provider';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError } from 'better-auth/api';
import { getMigrations } from 'better-auth/db/migration';
import { jwt } from 'better-auth/plugins';
import type { Dialect } from 'kysely';
import { AUTH_BASE_PATH, isSignupAllowed, OAUTH_SCOPES, type HostedConfig } from './config.js';
import {
  buildPasswordResetUrl,
  buildVerificationUrl,
  createEmailSender,
  EmailDeliveryError,
  EmailNotConfiguredError,
  passwordResetEmail,
  verificationEmail,
  type EmailMessage,
  type EmailSender,
} from './email.js';

/** Surface mailer failures as a clean 503 instead of leaking provider details or tokens. */
async function deliverEmail(sender: EmailSender, message: EmailMessage): Promise<void> {
  try {
    await sender.send(message);
  } catch (error) {
    if (error instanceof EmailNotConfiguredError || error instanceof EmailDeliveryError) {
      throw new APIError('SERVICE_UNAVAILABLE', {
        code: 'EMAIL_UNAVAILABLE',
        message:
          error instanceof EmailNotConfiguredError
            ? 'Email delivery is not configured on this server'
            : 'Email delivery is temporarily unavailable',
      });
    }
    throw error;
  }
}

export const LOGIN_PAGE = '/sign-in';
export const SIGNUP_PAGE = '/sign-up';
export const CONSENT_PAGE = '/consent';

export interface AuthDeps {
  dialect: Dialect;
  /**
   * Transport for Client ID Metadata Documents. Defaults to Better Auth's
   * SSRF-hardened Node transport (public addresses only, pinned DNS, no
   * redirects). Tests inject a stub.
   */
  fetchClientMetadata?: ClientMetadataResourceFetch;
  /** Injected in tests; defaults to SMTP or the non-production log sender. */
  emailSender?: EmailSender;
  /** Revoke connected OAuth clients when a password is reset. */
  revokeOAuthGrants?: (userId: string) => Promise<void>;
}

/**
 * Better Auth configuration: email/password (+ optional GitHub/Google), the
 * MCP OAuth 2.1 authorization server bound to `<APP_URL>/mcp`, CIMD client
 * discovery (MCP 2026-07-28), and an explicit DCR fallback for older clients.
 */
export function buildAuthOptions(config: HostedConfig, deps: AuthDeps) {
  const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {};
  if (config.github) socialProviders.github = { clientId: config.github.clientId, clientSecret: config.github.clientSecret };
  if (config.google) socialProviders.google = { clientId: config.google.clientId, clientSecret: config.google.clientSecret };
  const emailSender = deps.emailSender ?? createEmailSender(config.email, (message) => console.error(message));

  return {
    appName: config.appName,
    baseURL: config.appUrl,
    basePath: AUTH_BASE_PATH,
    secret: config.authSecret,
    database: { dialect: deps.dialect, type: 'postgres' as const },
    trustedOrigins: [config.appUrl],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: !config.requireEmailVerification,
      requireEmailVerification: config.requireEmailVerification,
      resetPasswordTokenExpiresIn: config.email.resetTokenTtlSeconds,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        const link = buildPasswordResetUrl(config.appUrl, token);
        await deliverEmail(
          emailSender,
          passwordResetEmail(config.appName, user.email, link, config.email.resetTokenTtlSeconds),
        );
      },
      ...(deps.revokeOAuthGrants
        ? {
            onPasswordReset: async ({ user }: { user: { id: string } }) => {
              await deps.revokeOAuthGrants!(user.id);
            },
          }
        : {}),
    },
    emailVerification: {
      expiresIn: config.email.verificationTokenTtlSeconds,
      sendOnSignUp: config.requireEmailVerification,
      sendOnSignIn: config.requireEmailVerification,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, token }) => {
        const link = buildVerificationUrl(config.appUrl, token);
        await deliverEmail(
          emailSender,
          verificationEmail(config.appName, user.email, link, config.email.verificationTokenTtlSeconds),
        );
      },
    },
    socialProviders,
    // The JWT plugin's session-JWT route would mint tokens with the access-token key: never expose it.
    disabledPaths: ['/token'],
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      storage: 'memory' as const,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-up/email': { window: 3600, max: 20 },
        '/oauth2/register': { window: 3600, max: 30 },
        '/request-password-reset': { window: 900, max: 10 },
        '/reset-password': { window: 900, max: 20 },
        '/send-verification-email': { window: 900, max: 10 },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    advanced: {
      // Never disable origin/callback validation, including under NODE_ENV=test.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      useSecureCookies: config.appUrl.startsWith('https://'),
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: config.appUrl.startsWith('https://'),
      },
      ipAddress: config.trustProxy ? { ipAddressHeaders: ['x-forwarded-for'] } : { ipAddressHeaders: [] },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user: { email: string }) => {
            if (!isSignupAllowed(config, user.email)) {
              throw new APIError('FORBIDDEN', { message: 'Sign-ups are closed for this email address' });
            }
          },
        },
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true, jwt: { issuer: config.appUrl } }),
      mcp({
        loginPage: LOGIN_PAGE,
        consentPage: CONSENT_PAGE,
        signup: { page: SIGNUP_PAGE },
        resource: config.resource,
        scopes: [...OAUTH_SCOPES],
        accessTokenExpiresIn: config.accessTokenTtlSeconds,
        allowDynamicClientRegistration: config.dcrEnabled,
        allowUnauthenticatedClientRegistration: config.dcrEnabled,
        clientRegistrationDefaultApplicationType: 'infer',
      }),
      cimd({
        fetchClientMetadataResource: deps.fetchClientMetadata ?? fetchClientMetadataResource,
        metadataProfile: 'mcp-2026-07-28',
      }),
    ],
  } satisfies BetterAuthOptions;
}

export function createAuth(config: HostedConfig, deps: AuthDeps) {
  return betterAuth(buildAuthOptions(config, deps));
}

export type HostedAuth = ReturnType<typeof createAuth>;

/** Create or update Better Auth's tables (user, session, jwks, oauth*). Idempotent. */
export async function migrateAuth(config: HostedConfig, deps: AuthDeps): Promise<void> {
  const migrations = await getMigrations(buildAuthOptions(config, deps));
  await migrations.runMigrations();
}
