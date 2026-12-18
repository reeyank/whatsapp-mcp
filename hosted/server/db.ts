import { Kysely, PostgresDialect, sql, type Dialect } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import pg from 'pg';

/** Tables owned by the hosted app. Better Auth owns user/session/account/verification/jwks/oauth* tables. */
export interface AppDatabase {
  whatsapp_settings: {
    user_id: string;
    send_enabled: boolean;
    created_at: Date;
    updated_at: Date;
  };
}

export type AppDb = Kysely<AppDatabase>;

export function createPostgresDialect(databaseUrl: string, poolMax: number): PostgresDialect {
  return new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: poolMax }) });
}

export function createAppDb(dialect: Dialect): AppDb {
  return new Kysely<AppDatabase>({ dialect });
}

const migrations: Record<string, Migration> = {
  '0001_whatsapp_settings': {
    async up(db) {
      await db.schema
        .createTable('whatsapp_settings')
        .ifNotExists()
        .addColumn('user_id', 'text', (col) => col.primaryKey().references('user.id').onDelete('cascade'))
        .addColumn('send_enabled', 'boolean', (col) => col.notNull().defaultTo(false))
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute();
    },
  },
};

const provider: MigrationProvider = { getMigrations: async () => migrations };

/** Apply the app's own migrations (run after Better Auth's, because of the user FK). */
export async function migrateAppDb(db: AppDb): Promise<void> {
  const migrator = new Migrator({ db, provider, migrationTableName: 'app_migration', migrationLockTableName: 'app_migration_lock' });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error instanceof Error ? error : new Error(String(error));
}

export interface WhatsAppSettings {
  sendEnabled: boolean;
}

export async function getSettings(db: AppDb, userId: string): Promise<WhatsAppSettings> {
  const row = await db.selectFrom('whatsapp_settings').select('send_enabled').where('user_id', '=', userId).executeTakeFirst();
  return { sendEnabled: row?.send_enabled ?? false };
}

export async function setSendEnabled(db: AppDb, userId: string, enabled: boolean): Promise<WhatsAppSettings> {
  await db
    .insertInto('whatsapp_settings')
    .values({ user_id: userId, send_enabled: enabled, created_at: new Date(), updated_at: new Date() })
    .onConflict((oc) => oc.column('user_id').doUpdateSet({ send_enabled: enabled, updated_at: new Date() }))
    .execute();
  return { sendEnabled: enabled };
}

/** Connected MCP/OAuth clients for one user: their consent rows joined to the registered client. */
export interface ConnectedClient {
  consentId: string;
  clientId: string;
  name: string | null;
  uri: string | null;
  scopes: string[];
  createdAt: string;
  updatedAt: string;
}

export async function listConnectedClients(db: Kysely<any>, userId: string): Promise<ConnectedClient[]> {
  const rows = await db
    .selectFrom('oauthConsent as c')
    .leftJoin('oauthClient as k', 'k.clientId', 'c.clientId')
    .select(['c.id as consentId', 'c.clientId as clientId', 'k.name as name', 'k.uri as uri', 'c.scopes as scopes', 'c.createdAt as createdAt', 'c.updatedAt as updatedAt'])
    .where('c.userId', '=', userId)
    .orderBy('c.updatedAt', 'desc')
    .execute();
  return rows.map((row: Record<string, unknown>) => ({
    consentId: String(row.consentId),
    clientId: String(row.clientId),
    name: (row.name as string | null) ?? null,
    uri: (row.uri as string | null) ?? null,
    scopes: parseScopes(row.scopes),
    createdAt: new Date(row.createdAt as string).toISOString(),
    updatedAt: new Date(row.updatedAt as string).toISOString(),
  }));
}

/** Revoke one client for one user: drop its consent and refresh tokens so it must re-authorize. */
export async function revokeConnectedClient(db: Kysely<any>, userId: string, consentId: string): Promise<boolean> {
  const consent = await db
    .selectFrom('oauthConsent')
    .select(['id', 'clientId'])
    .where('id', '=', consentId)
    .where('userId', '=', userId)
    .executeTakeFirst();
  if (!consent) return false;
  await db.deleteFrom('oauthRefreshToken').where('clientId', '=', consent.clientId).where('userId', '=', userId).execute();
  await db.deleteFrom('oauthAccessToken').where('clientId', '=', consent.clientId).where('userId', '=', userId).execute();
  await db.deleteFrom('oauthConsent').where('id', '=', consentId).where('userId', '=', userId).execute();
  return true;
}

function parseScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== 'string') return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // fall through to space-separated
    }
  }
  return trimmed.split(/\s+/).filter(Boolean);
}
