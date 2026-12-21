import fs from 'fs';
import path from 'path';
import { CONFIG, DatasetMode } from '../config.ts';
import {
  DbBackendKind,
  DbClient,
  DbConfigError,
  isRemoteLibsqlUrl,
  LibsqlDbClient,
  SqliteDbClient,
  validateTursoUrl,
} from './adapter.ts';

export type { BatchStatement, DbBackendKind, DbClient, DbExecutor, RunResult, SqlParams } from './adapter.ts';
export { DbConfigError, LibsqlDbClient, SqliteDbClient } from './adapter.ts';

let dbInstance: DbClient | null = null;
let dbInitPromise: Promise<DbClient> | null = null;

function resolveSchemaPath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'server', 'db', 'schema.sql'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), 'schema.sql'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Could not locate server/db/schema.sql');
}

async function runMigrations(db: DbClient): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const rows = await db.all<{ version: number }>('SELECT version FROM schema_migrations');
  const applied = new Set(rows.map((r) => Number(r.version)));

  if (!applied.has(1)) {
    await db.run('INSERT INTO schema_migrations (version, name) VALUES (1, ?)', ['initial_schema']);
  }

  // Migration 2: Ensure dishes.allergens_json allows NULL (unknown/missing allergen metadata)
  if (!applied.has(2)) {
    const cols = await db.all<{ name: string; notnull: number }>('PRAGMA table_info(dishes)');
    const algCol = cols.find((c) => c.name === 'allergens_json');
    if (algCol && Number(algCol.notnull) === 1) {
      await db.run('PRAGMA foreign_keys = OFF');
      try {
        await db.transaction(async (tx) => {
          await tx.exec(`
            CREATE TABLE dishes_v2 (
              id TEXT PRIMARY KEY,
              restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              description TEXT NOT NULL DEFAULT '',
              category TEXT NOT NULL DEFAULT 'Mains',
              cuisine TEXT NOT NULL,
              price REAL NOT NULL,
              diet_type TEXT NOT NULL DEFAULT 'unknown' CHECK (diet_type IN ('veg', 'nonveg', 'egg', 'unknown')),
              is_jain_friendly INTEGER,
              spice_level TEXT NOT NULL DEFAULT 'medium' CHECK (spice_level IN ('mild', 'medium', 'spicy', 'extra_spicy')),
              allergens_json TEXT,
              prep_time_min INTEGER NOT NULL DEFAULT 18,
              rating REAL NOT NULL DEFAULT 4.2,
              is_available INTEGER NOT NULL DEFAULT 1,
              is_bestseller INTEGER NOT NULL DEFAULT 0,
              image_key TEXT NOT NULL DEFAULT 'paneer',
              data_source TEXT NOT NULL DEFAULT 'seed_dev',
              created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            INSERT INTO dishes_v2 (
              id, restaurant_id, name, description, category, cuisine, price,
              diet_type, is_jain_friendly, spice_level, allergens_json, prep_time_min,
              rating, is_available, is_bestseller, image_key, data_source, created_at
            )
            SELECT
              id, restaurant_id, name, description, category, cuisine, price,
              diet_type, is_jain_friendly, spice_level, allergens_json, prep_time_min,
              rating, is_available, is_bestseller, image_key, data_source, created_at
            FROM dishes;
            DROP TABLE dishes;
            ALTER TABLE dishes_v2 RENAME TO dishes;
            CREATE INDEX IF NOT EXISTS idx_dishes_restaurant_id ON dishes(restaurant_id);
            CREATE INDEX IF NOT EXISTS idx_dishes_cuisine ON dishes(cuisine);
            CREATE INDEX IF NOT EXISTS idx_dishes_diet ON dishes(diet_type);
          `);
          await tx.run('INSERT INTO schema_migrations (version, name) VALUES (2, ?)', ['nullable_allergens_json']);
        });
      } finally {
        await db.run('PRAGMA foreign_keys = ON');
      }
    } else {
      await db.run('INSERT INTO schema_migrations (version, name) VALUES (2, ?)', ['nullable_allergens_json']);
    }
  }
}

async function initializeClient(db: DbClient): Promise<DbClient> {
  if (!db.isRemote) {
    await db.run('PRAGMA foreign_keys = ON');
  }
  const schemaSql = fs.readFileSync(resolveSchemaPath(), 'utf-8');
  await db.exec(schemaSql);
  await runMigrations(db);
  return db;
}

export function resolveDatabaseTarget(options?: {
  customTarget?: string;
  tursoUrl?: string;
  tursoAuthToken?: string;
  nodeEnv?: string;
  sqlitePath?: string;
}): DbClient {
  const nodeEnv = options?.nodeEnv ?? process.env.NODE_ENV ?? CONFIG.NODE_ENV;
  const customTarget = options?.customTarget?.trim();

  if (customTarget) {
    if (/^(libsqls?:\/\/|https?:\/\/|file:)/i.test(customTarget)) {
      const url = validateTursoUrl(customTarget);
      const isRemote = isRemoteLibsqlUrl(url);
      const authToken = (options?.tursoAuthToken ?? process.env.TURSO_AUTH_TOKEN ?? CONFIG.TURSO_AUTH_TOKEN).trim();
      if (isRemote && !authToken) {
        throw new DbConfigError(
          'TURSO_AUTH_TOKEN is required when connecting to a remote Turso database URL.'
        );
      }
      return new LibsqlDbClient({
        url,
        authToken: authToken || undefined,
        backend: isRemote ? 'turso' : 'libsql',
        isRemote,
      });
    }
    return new SqliteDbClient(customTarget);
  }

  const tursoUrl = (options?.tursoUrl ?? process.env.TURSO_DATABASE_URL ?? '').trim();
  const tursoAuthToken = (options?.tursoAuthToken ?? process.env.TURSO_AUTH_TOKEN ?? '').trim();

  if (tursoUrl) {
    const validatedUrl = validateTursoUrl(tursoUrl);
    const isRemote = isRemoteLibsqlUrl(validatedUrl);
    if (isRemote && !tursoAuthToken) {
      throw new DbConfigError(
        'TURSO_AUTH_TOKEN is required when TURSO_DATABASE_URL points to a remote Turso database.'
      );
    }
    return new LibsqlDbClient({
      url: validatedUrl,
      authToken: tursoAuthToken || undefined,
      backend: isRemote ? 'turso' : 'libsql',
      isRemote,
    });
  }

  if (nodeEnv === 'production') {
    throw new DbConfigError(
      'Missing required TURSO_DATABASE_URL in production mode. Refusing to silently fall back to ephemeral local SQLite. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in your environment variables.'
    );
  }

  return new SqliteDbClient(options?.sqlitePath ?? CONFIG.DATABASE_PATH);
}

/**
 * Opens (or returns the singleton) database client.
 * - Uses official @libsql/client when TURSO_DATABASE_URL is configured (or when passed a libsql:/file: URL).
 * - Uses local SQLite (better-sqlite3) strictly for development/test fallback.
 * - Fails closed in NODE_ENV=production if TURSO_DATABASE_URL is missing.
 */
export async function getDb(customPathOrUrl?: string, authTokenOverride?: string): Promise<DbClient> {
  if (customPathOrUrl) {
    const client = resolveDatabaseTarget({
      customTarget: customPathOrUrl,
      tursoAuthToken: authTokenOverride,
    });
    return initializeClient(client);
  }

  if (dbInstance) {
    return dbInstance;
  }

  if (!dbInitPromise) {
    dbInitPromise = (async () => {
      const client = resolveDatabaseTarget();
      await initializeClient(client);
      dbInstance = client;
      return client;
    })().catch((err) => {
      dbInitPromise = null;
      throw err;
    });
  }

  return dbInitPromise;
}

export function setDbForTesting(db: DbClient): void {
  dbInstance = db;
  dbInitPromise = null;
}

export async function closeDb(): Promise<void> {
  dbInitPromise = null;
  if (dbInstance) {
    const toClose = dbInstance;
    dbInstance = null;
    await toClose.close();
  }
}

export async function getSchemaMigrations(
  db?: DbClient
): Promise<Array<{ version: number; name: string; applied_at: string }>> {
  const client = db ?? (await getDb());
  return client.all<{ version: number; name: string; applied_at: string }>(
    'SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC'
  );
}

export function getPersistenceStatus(db?: DbClient): {
  backend: DbBackendKind;
  isRemote: boolean;
  tursoConfigured: boolean;
  tursoTokenConfigured: boolean;
  tokenPepperFromEnv: boolean;
  note: string;
} {
  const activeDb = db ?? dbInstance;
  const backend: DbBackendKind = activeDb?.backend ?? (CONFIG.TURSO_CONFIGURED ? 'turso' : 'sqlite');
  const isRemote = activeDb?.isRemote ?? false;
  const note =
    backend === 'turso'
      ? 'Connected to remote Turso (libSQL) database via official @libsql/client.'
      : backend === 'libsql'
        ? 'Connected to local libSQL file database via official @libsql/client (local test/dev adapter check, not remote Turso cloud).'
        : 'Using local SQLite development fallback (better-sqlite3). Production requires TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.';
  return {
    backend,
    isRemote,
    tursoConfigured: Boolean((process.env.TURSO_DATABASE_URL || '').trim()),
    tursoTokenConfigured: Boolean((process.env.TURSO_AUTH_TOKEN || '').trim()),
    tokenPepperFromEnv: CONFIG.TOKEN_PEPPER_FROM_ENV,
    note,
  };
}

export async function getDatasetStatus(db?: DbClient): Promise<{
  restaurantCount: number;
  dishCount: number;
  source: string;
  label: string;
  configuredMode: DatasetMode;
  isSyntheticFallback: boolean;
  officialDatasetImported: boolean;
  note: string;
}> {
  const client = db ?? (await getDb());
  const restaurantCount = Number(
    (await client.get<{ c: number }>('SELECT COUNT(*) as c FROM restaurants'))?.c ?? 0
  );
  const dishCount = Number(
    (await client.get<{ c: number }>('SELECT COUNT(*) as c FROM dishes'))?.c ?? 0
  );
  const metaRow = await client.get<{ value: string }>(
    "SELECT value FROM dataset_meta WHERE key = 'source'"
  );
  const versionRow = await client.get<{ value: string }>(
    "SELECT value FROM dataset_meta WHERE key = 'version'"
  );
  const source = metaRow?.value || (restaurantCount > 0 ? 'seed_dev' : 'empty');
  const officialDatasetImported = source === 'official_import';
  const isSyntheticFallback = source === 'synthetic_fallback';

  let label = 'Dev seed';
  let note =
    'Using built-in 12-restaurant / 39-dish development catalog. Set DATASET_MODE=synthetic for the 120/3,000 synthetic fallback dataset, or run npm run db:import-official to load the official competition dataset.';
  if (officialDatasetImported) {
    label = 'Official import';
    const verSuffix = versionRow?.value ? ` (${versionRow.value})` : '';
    note = `Official competition dataset${verSuffix} imported from verified JSON/CSV files.`;
  } else if (isSyntheticFallback) {
    label = 'Synthetic fallback (NOT official)';
    note =
      'Using deterministic synthetic fallback dataset (120 restaurants, 3,000 dishes). This is NOT official competition data. Run npm run db:import-official to load the official files.';
  } else if (source === 'empty') {
    label = 'Empty';
    note = 'No dataset loaded. Import official JSON/CSV files via npm run db:import-official or set DATASET_MODE=dev|synthetic.';
  }

  return {
    restaurantCount,
    dishCount,
    source,
    label,
    configuredMode: CONFIG.DATASET_MODE,
    isSyntheticFallback,
    officialDatasetImported,
    note,
  };
}
