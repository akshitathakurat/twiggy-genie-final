import fs from 'fs';
import os from 'os';
import path from 'path';
import { createClient } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DbConfigError,
  getDb,
  getPersistenceStatus,
  getSchemaMigrations,
  resolveDatabaseTarget,
} from '../server/db/index.ts';
import { seedCatalogIfEmpty } from '../server/db/seedCatalog.ts';
import {
  authenticateBearerToken,
  loginUser,
  signupUser,
  updateUserProfile,
} from '../server/services/authService.ts';
import {
  addGroupOrderItem,
  addToCart,
  cancelOrder,
  createGroupOrder,
  getGroupOrderByCode,
  loadGroupOrderIntoOrganizerCart,
  placeOrder,
  previewOrder,
  trackOrder,
  viewCart,
} from '../server/services/commerceService.ts';

const hasRealTurso = Boolean(
  (process.env.TURSO_DATABASE_URL || '').trim() &&
    /^libsqls?:\/\/|^https:\/\//i.test((process.env.TURSO_DATABASE_URL || '').trim()) &&
    (process.env.TURSO_AUTH_TOKEN || '').trim()
);

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Turso (libSQL) Configuration Guardrails', () => {
  it('refuses to silently fall back to SQLite in production when TURSO_DATABASE_URL is missing', () => {
    expect(() =>
      resolveDatabaseTarget({
        nodeEnv: 'production',
        tursoUrl: '',
        tursoAuthToken: '',
      })
    ).toThrow(DbConfigError);

    expect(() =>
      resolveDatabaseTarget({
        nodeEnv: 'production',
        tursoUrl: '',
        tursoAuthToken: '',
      })
    ).toThrow(/TURSO_DATABASE_URL/i);
  });

  it('rejects remote Turso URLs when TURSO_AUTH_TOKEN is missing', () => {
    expect(() =>
      resolveDatabaseTarget({
        nodeEnv: 'production',
        tursoUrl: 'libsql://example-db-org.turso.io',
        tursoAuthToken: '',
      })
    ).toThrow(DbConfigError);

    expect(() =>
      resolveDatabaseTarget({
        nodeEnv: 'development',
        tursoUrl: 'libsql://example-db-org.turso.io',
        tursoAuthToken: '',
      })
    ).toThrow(/TURSO_AUTH_TOKEN/i);
  });

  it('rejects unsupported TURSO_DATABASE_URL schemes', () => {
    expect(() =>
      resolveDatabaseTarget({
        nodeEnv: 'production',
        tursoUrl: 'postgres://user:pass@host/db',
        tursoAuthToken: 'token',
      })
    ).toThrow(DbConfigError);
  });

  it('selects SQLite fallback strictly in non-production when TURSO_DATABASE_URL is unset', async () => {
    const dir = makeTempDir('twiggy-sqlite-dev-');
    tempDirs.push(dir);
    const db = resolveDatabaseTarget({
      nodeEnv: 'development',
      tursoUrl: '',
      tursoAuthToken: '',
      sqlitePath: path.join(dir, 'dev.db'),
    });
    expect(db.backend).toBe('sqlite');
    expect(db.isRemote).toBe(false);
    await db.close();
  });

  it('exposes safe persistence metadata without leaking URLs or tokens', async () => {
    const dir = makeTempDir('twiggy-libsql-status-');
    tempDirs.push(dir);
    const db = await getDb(`file:${path.join(dir, 'status.db')}`);
    const status = getPersistenceStatus(db);
    expect(status.backend).toBe('libsql');
    expect(status.isRemote).toBe(false);
    expect(typeof status.tursoConfigured).toBe('boolean');
    expect(typeof status.tursoTokenConfigured).toBe('boolean');
    expect(JSON.stringify(status)).not.toContain('status.db');
    expect(JSON.stringify(status)).not.toContain('file:');
    await db.close();
  });
});

describe('Official @libsql/client Adapter (file: libSQL verification)', () => {
  it('initializes full schema, tracks v1/v2 migrations, and upgrades legacy NOT NULL allergens_json', async () => {
    const dir = makeTempDir('twiggy-libsql-mig-');
    tempDirs.push(dir);
    const dbFile = path.join(dir, 'legacy.db');
    const url = `file:${dbFile}`;

    // Pre-create a legacy v1 dishes table where allergens_json is NOT NULL
    const rawClient = createClient({ url });
    await rawClient.executeMultiple(`
      CREATE TABLE restaurants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cuisine TEXT NOT NULL,
        cuisines_json TEXT NOT NULL DEFAULT '[]',
        description TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL,
        area TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        rating REAL NOT NULL DEFAULT 4.0,
        review_count INTEGER NOT NULL DEFAULT 0,
        avg_prep_time_min INTEGER NOT NULL DEFAULT 20,
        price_for_two INTEGER NOT NULL DEFAULT 400,
        is_veg_only INTEGER NOT NULL DEFAULT 0,
        has_jain_options INTEGER NOT NULL DEFAULT 0,
        is_open INTEGER NOT NULL DEFAULT 1,
        image_key TEXT NOT NULL DEFAULT 'north_indian',
        data_source TEXT NOT NULL DEFAULT 'seed_dev',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE dishes (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Mains',
        cuisine TEXT NOT NULL,
        price REAL NOT NULL,
        diet_type TEXT NOT NULL DEFAULT 'unknown',
        is_jain_friendly INTEGER,
        spice_level TEXT NOT NULL DEFAULT 'medium',
        allergens_json TEXT NOT NULL,
        prep_time_min INTEGER NOT NULL DEFAULT 18,
        rating REAL NOT NULL DEFAULT 4.2,
        is_available INTEGER NOT NULL DEFAULT 1,
        is_bestseller INTEGER NOT NULL DEFAULT 0,
        image_key TEXT NOT NULL DEFAULT 'paneer',
        data_source TEXT NOT NULL DEFAULT 'seed_dev',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO restaurants (id, name, cuisine, city, latitude, longitude)
      VALUES ('r-legacy', 'Legacy Spice', 'North Indian', 'Bangalore', 12.97, 77.59);
      INSERT INTO dishes (id, restaurant_id, name, cuisine, price, diet_type, allergens_json)
      VALUES ('d-legacy', 'r-legacy', 'Legacy Paneer', 'North Indian', 240, 'veg', '["dairy"]');
    `);
    rawClient.close();

    // Open with app DB initializer — migration v2 should upgrade allergens_json to nullable while preserving data
    const db = await getDb(url);
    expect(db.backend).toBe('libsql');
    const migrations = await getSchemaMigrations(db);
    expect(migrations.map((m) => m.version)).toEqual([1, 2]);

    const cols = await db.all<{ name: string; notnull: number }>('PRAGMA table_info(dishes)');
    const algCol = cols.find((c) => c.name === 'allergens_json');
    expect(Number(algCol?.notnull)).toBe(0);

    const existingDish = await db.get<{ id: string; allergens_json: string | null }>(
      'SELECT id, allergens_json FROM dishes WHERE id = ?',
      ['d-legacy']
    );
    expect(existingDish?.allergens_json).toBe('["dairy"]');

    // Inserting NULL allergen metadata must now succeed
    await db.run(
      `INSERT INTO dishes (id, restaurant_id, name, cuisine, price, diet_type, allergens_json)
       VALUES ('d-null', 'r-legacy', 'Unlabeled Curry', 'North Indian', 200, 'veg', NULL)`
    );
    const nullRow = await db.get<{ allergens_json: string | null }>(
      'SELECT allergens_json FROM dishes WHERE id = ?',
      ['d-null']
    );
    expect(nullRow?.allergens_json).toBeNull();
    await db.close();
  });

  it('persists auth, profiles, carts, orders, and group orders across restart (close -> reopen)', async () => {
    const dir = makeTempDir('twiggy-libsql-persist-');
    tempDirs.push(dir);
    const url = `file:${path.join(dir, 'persist.db')}`;

    const db1 = await getDb(url);
    await seedCatalogIfEmpty(db1);

    const alice = await signupUser(
      {
        email: 'turso-alice@example.com',
        password: 'password123',
        name: 'Alice Turso',
        diet: 'jain',
        allergens: ['peanuts'],
        city: 'Bangalore',
        defaultBudget: 1500,
      },
      db1
    );
    const bob = await signupUser(
      {
        email: 'turso-bob@example.com',
        password: 'password123',
        name: 'Bob Turso',
        diet: 'veg',
        allergens: [],
        city: 'Bangalore',
        defaultBudget: 1500,
      },
      db1
    );

    await updateUserProfile(alice.user.userId, { spicePreference: 'mild' }, db1);
    await addToCart(alice.user.userId, { dishId: 'dish-sat-5', quantity: 1 }, db1);
    const prev = await previewOrder(alice.user.userId, db1);
    const order = await placeOrder(alice.user.userId, { confirmationId: prev.confirmationId }, db1);

    // Bob keeps an active cart + Alice creates a group order
    await addToCart(bob.user.userId, { dishId: 'dish-vid-4', quantity: 2 }, db1);
    const group = await createGroupOrder(alice.user.userId, 'Turso Team Lunch', 'rest-sattvic-blr', db1);
    await addGroupOrderItem(alice.user.userId, group.shareCode, 'dish-sat-5', 1, db1);
    await addGroupOrderItem(bob.user.userId, group.shareCode, 'dish-sat-1', 1, db1);
    await db1.close();

    // Simulate process restart with a fresh @libsql/client instance
    const db2 = await getDb(url);
    const authAlice = await authenticateBearerToken(alice.token, db2);
    expect(authAlice.email).toBe('turso-alice@example.com');
    expect(authAlice.diet).toBe('jain');
    expect(authAlice.spicePreference).toBe('mild');

    const loginBob = await loginUser('turso-bob@example.com', 'password123', db2);
    expect(loginBob.user.userId).toBe(bob.user.userId);

    // Verify per-user cart isolation after restart
    const aliceCartAfterOrder = await viewCart(alice.user.userId, db2);
    const bobCart = await viewCart(bob.user.userId, db2);
    expect(aliceCartAfterOrder.itemCount).toBe(0);
    expect(bobCart.itemCount).toBe(2);

    // Verify order ownership isolation
    const tracked = await trackOrder(alice.user.userId, order.id, db2);
    expect(tracked.status).toBe('PLACED');
    await expect(trackOrder(bob.user.userId, order.id, db2)).rejects.toThrow(/not authorized/i);
    await expect(cancelOrder(bob.user.userId, order.id, undefined, db2)).rejects.toThrow(/not authorized/i);

    // Verify group order survived restart and loads into organizer cart
    const loadedGroup = await getGroupOrderByCode(group.shareCode, db2);
    expect(loadedGroup.items).toHaveLength(2);
    const loadedCart = await loadGroupOrderIntoOrganizerCart(alice.user.userId, group.shareCode, db2);
    expect(loadedCart.itemCount).toBe(2);

    await db2.close();
  });

  it('rolls back partial writes atomically when a transaction fails', async () => {
    const dir = makeTempDir('twiggy-libsql-tx-');
    tempDirs.push(dir);
    const db = await getDb(`file:${path.join(dir, 'tx.db')}`);
    await seedCatalogIfEmpty(db);

    await expect(
      db.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO dataset_meta (key, value, updated_at) VALUES ('tx_rollback_test', 'should_revert', datetime('now'))"
        );
        throw new Error('Forced transaction failure');
      })
    ).rejects.toThrow('Forced transaction failure');

    const row = await db.get<{ value: string }>(
      "SELECT value FROM dataset_meta WHERE key = 'tx_rollback_test'"
    );
    expect(row).toBeUndefined();
    await db.close();
  });

  it('enforces atomic single-use confirmation IDs and prevents duplicate orders under concurrent requests', async () => {
    const dir = makeTempDir('twiggy-libsql-race-');
    tempDirs.push(dir);
    const db = await getDb(`file:${path.join(dir, 'race.db')}`);
    await seedCatalogIfEmpty(db);

    const user = await signupUser(
      {
        email: 'turso-race@example.com',
        password: 'password123',
        name: 'Race Tester',
        diet: 'veg',
        allergens: [],
        city: 'Bangalore',
        defaultBudget: 2000,
      },
      db
    );

    await addToCart(user.user.userId, { dishId: 'dish-vid-4', quantity: 1 }, db);
    const prev = await previewOrder(user.user.userId, db);

    // Fire 5 simultaneous placeOrder calls with the exact same confirmation ID
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        placeOrder(user.user.userId, { confirmationId: prev.confirmationId, paymentMethod: 'UPI' }, db)
      )
    );

    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    const rejected = settled.filter((s) => s.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);

    const orderCount = Number(
      (await db.get<{ c: number }>('SELECT COUNT(*) as c FROM orders WHERE user_id = ?', [user.user.userId]))?.c ?? 0
    );
    expect(orderCount).toBe(1);

    // Reusing the consumed confirmationId afterward must also fail
    await expect(
      placeOrder(user.user.userId, { confirmationId: prev.confirmationId }, db)
    ).rejects.toThrow(/already been used/i);

    await db.close();
  });
});

describe('Remote Turso Cloud Smoke Test (requires TURSO_DATABASE_URL + TURSO_AUTH_TOKEN)', () => {
  it.skipIf(!hasRealTurso)('connects to live Turso cloud, runs migrations, and verifies round-trip write/read', async () => {
    const db = await getDb();
    expect(db.backend).toBe('turso');
    expect(db.isRemote).toBe(true);
    const migrations = await getSchemaMigrations(db);
    expect(migrations.map((m) => m.version)).toEqual(expect.arrayContaining([1, 2]));
    const ping = await db.get<{ ok: number }>('SELECT 1 as ok');
    expect(Number(ping?.ok)).toBe(1);
    await db.close();
  });
});
