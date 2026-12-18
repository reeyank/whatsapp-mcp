import { migrateAuth } from './auth.js';
import { loadHostedConfig } from './config.js';
import { createAppDb, createPostgresDialect, migrateAppDb } from './db.js';

/** Apply Better Auth and app migrations, then exit. The server also runs them at boot. */
const config = loadHostedConfig();
const dialect = createPostgresDialect(config.databaseUrl, 2);
const db = createAppDb(dialect);
try {
  await migrateAuth(config, { dialect });
  await migrateAppDb(db);
  console.error('[hosted] migrations applied');
} finally {
  await db.destroy();
}
