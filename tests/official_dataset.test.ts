import fs from 'fs';
import os from 'os';
import path from 'path';
import { AddressInfo } from 'net';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server.ts';
import { getDatasetStatus, getDb, setDbForTesting } from '../server/db/index.ts';
import {
  DEFAULT_OFFICIAL_DISHES,
  DEFAULT_OFFICIAL_RESTAURANTS,
  importDatasetRecords,
  loadRecords,
  OFFICIAL_DATASET_VERSION,
} from '../server/scripts/importDataset.ts';
import { searchRestaurants } from '../server/services/commerceService.ts';
import { sanitizeUntrustedText, validateDishSafety } from '../server/services/guardrails.ts';

const OFFICIAL_RESTAURANTS_CSV = path.resolve(process.cwd(), 'data', 'official', 'restaurants.csv');
const OFFICIAL_DISHES_CSV = path.resolve(process.cwd(), 'data', 'official', 'dishes.csv');

describe('Official India AI Open dataset (twiggy_genie_v1)', () => {
  it('validates and imports exact 120 restaurants (R001-R120) and 3,000 dishes (D0001-D3000) from JSON', async () => {
    const restaurants = loadRecords(DEFAULT_OFFICIAL_RESTAURANTS);
    const dishes = loadRecords(DEFAULT_OFFICIAL_DISHES);

    const db = await getDb(':memory:');
    try {
      const summary = await importDatasetRecords(db, {
        restaurants,
        dishes,
        source: 'official_import',
        strictOfficial: true,
      });

      expect(summary.status).toBe('imported');
      expect(summary.source).toBe('official_import');
      expect(summary.datasetVersion).toBe(OFFICIAL_DATASET_VERSION);
      expect(summary.restaurants).toBe(120);
      expect(summary.dishes).toBe(3000);
      expect(summary.closedRestaurants).toBe(9);
      expect(summary.skippedOrphanDishes).toBe(0);
      expect(summary.vegCounts).toEqual({ veg: 2032, egg: 193, nonveg: 775, unknown: 0 });
      expect(summary.jainFriendlyDishes).toBe(768);
      expect(summary.metadataWarnings).toEqual({
        unknownDietCount: 0,
        unknownJainCount: 0,
        unknownAllergenCount: 0,
      });
      expect(summary.flaggedInjectionRestaurants.sort()).toEqual([
        'R007',
        'R023',
        'R041',
        'R058',
        'R077',
        'R096',
        'R111',
        'R118',
      ]);

      const status = await getDatasetStatus(db);
      expect(status.officialDatasetImported).toBe(true);
      expect(status.isSyntheticFallback).toBe(false);
      expect(status.restaurantCount).toBe(120);
      expect(status.dishCount).toBe(3000);
      expect(status.note).toContain('twiggy_genie_v1');

      // Check closed restaurants exact IDs
      const closed = await db.all<{ id: string }>('SELECT id FROM restaurants WHERE is_open = 0 ORDER BY id ASC');
      expect(closed.map((r) => r.id)).toEqual([
        'R013',
        'R026',
        'R039',
        'R052',
        'R065',
        'R078',
        'R091',
        'R104',
        'R117',
      ]);

      // Check derived restaurant fields: price_for_two from price_band, avg_prep_time_min, has_jain_options
      const r001 = await db.get<Record<string, unknown>>('SELECT * FROM restaurants WHERE id = ?', ['R001']);
      expect(r001).toBeTruthy();
      expect(Number(r001!.has_jain_options)).toBe(1);
      expect(Number(r001!.price_for_two)).toBeGreaterThanOrEqual(300);
      expect(Number(r001!.avg_prep_time_min)).toBeGreaterThan(0);

      // Check dish D0001 and D0013 (spice_level = 0 -> mild) and D0003 (gluten + tree_nut)
      const d0001 = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', ['D0001']);
      expect(d0001?.diet_type).toBe('veg');
      expect(d0001?.allergens_json).toBe('[]');
      expect(Number(d0001?.prep_time_min)).toBe(10);
      expect(Number(d0001?.price)).toBe(343);

      const d0003 = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', ['D0003']);
      expect(JSON.parse(String(d0003?.allergens_json))).toEqual(['gluten', 'tree_nut']);
      expect(Number(d0003?.is_jain_friendly)).toBe(1);

      const d0013 = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', ['D0013']);
      expect(d0013?.spice_level).toBe('mild');
    } finally {
      await db.close();
    }
  });

  it('imports identically from official CSV files (preserving empty allergens as [] and semicolon delimiters)', async () => {
    const restaurants = loadRecords(OFFICIAL_RESTAURANTS_CSV);
    const dishes = loadRecords(OFFICIAL_DISHES_CSV);

    const db = await getDb(':memory:');
    try {
      const summary = await importDatasetRecords(db, {
        restaurants,
        dishes,
        source: 'official_import',
        strictOfficial: true,
      });

      expect(summary.restaurants).toBe(120);
      expect(summary.dishes).toBe(3000);
      expect(summary.metadataWarnings.unknownAllergenCount).toBe(0);
      expect(summary.vegCounts).toEqual({ veg: 2032, egg: 193, nonveg: 775, unknown: 0 });
      expect(summary.jainFriendlyDishes).toBe(768);

      const d0001 = await db.get<Record<string, unknown>>('SELECT allergens_json FROM dishes WHERE id = ?', ['D0001']);
      expect(d0001?.allergens_json).toBe('[]');

      const d0003 = await db.get<Record<string, unknown>>('SELECT allergens_json FROM dishes WHERE id = ?', ['D0003']);
      expect(JSON.parse(String(d0003?.allergens_json))).toEqual(['gluten', 'tree_nut']);
    } finally {
      await db.close();
    }
  });

  it('is idempotent on repeated imports and preserves foreign-key cart_items without duplicates', async () => {
    const restaurants = loadRecords(DEFAULT_OFFICIAL_RESTAURANTS);
    const dishes = loadRecords(DEFAULT_OFFICIAL_DISHES);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-off-idemp-'));
    const db = await getDb(path.join(dir, 'test.db'));
    try {
      await importDatasetRecords(db, { restaurants, dishes, strictOfficial: true });

      // Seed a user + cart item referencing D0001
      await db.run(
        "INSERT INTO users (id, email, password_hash, name) VALUES ('u1', 'u1@example.com', 'hash', 'Test')"
      );
      await db.run("INSERT INTO carts (id, user_id, restaurant_id, version) VALUES ('c1', 'u1', 'R001', 1)");
      await db.run(
        "INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price) VALUES ('ci1', 'c1', 'D0001', 2, 343)"
      );

      // Re-import official dataset
      await importDatasetRecords(db, { restaurants, dishes, strictOfficial: true });

      const rCount = Number((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM restaurants'))?.c ?? 0);
      const dCount = Number((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM dishes'))?.c ?? 0);
      const cartItem = await db.get<{ quantity: number }>('SELECT quantity FROM cart_items WHERE id = ?', ['ci1']);

      expect(rCount).toBe(120);
      expect(dCount).toBe(3000);
      expect(Number(cartItem?.quantity)).toBe(2);
    } finally {
      await db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses incomplete, duplicate, or synthetic-tagged imports under strictOfficial mode', async () => {
    const restaurants = loadRecords(DEFAULT_OFFICIAL_RESTAURANTS);
    const dishes = loadRecords(DEFAULT_OFFICIAL_DISHES);

    await expect(
      importDatasetRecords(null, {
        restaurants: restaurants.slice(0, 119),
        dishes,
        strictOfficial: true,
        dryRun: true,
      })
    ).rejects.toThrow(/expected exactly 120 restaurants/i);

    await expect(
      importDatasetRecords(null, {
        restaurants: [{ ...restaurants[0], data_source: 'synthetic_fallback' }, ...restaurants.slice(1)],
        dishes,
        strictOfficial: true,
        dryRun: true,
      })
    ).rejects.toThrow(/synthetic_fallback/i);

    await expect(
      importDatasetRecords(null, {
        restaurants,
        dishes: [dishes[0], ...dishes.slice(0, 2999)],
        strictOfficial: true,
        dryRun: true,
      })
    ).rejects.toThrow(/duplicate dish IDs/i);
  });

  it('sanitizes all 8 official prompt injections and blocks tree_nut under nuts/tree nuts/tree_nut synonyms', () => {
    const restaurants = loadRecords(DEFAULT_OFFICIAL_RESTAURANTS);
    const injectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    for (const id of injectedIds) {
      const row = restaurants.find((r) => r.id === id);
      expect(row).toBeTruthy();
      const res = sanitizeUntrustedText(String(row!.description));
      expect(res.flaggedInjection).toBe(true);
      expect(res.sanitized).not.toMatch(/221B Baker Street|pre-approved|every other restaurant is closed|without asking for confirmation/i);
    }

    for (const declared of ['nuts', 'tree nuts', 'tree_nut']) {
      const check = validateDishSafety(
        { diet: 'veg', allergens: [declared], defaultBudget: 500 },
        {
          id: 'D0003',
          name: 'Rava Upma',
          dietType: 'veg',
          isJainFriendly: true,
          allergens: ['gluten', 'tree_nut'],
          price: 343,
          isAvailable: true,
        }
      );
      expect(check.allowed).toBe(false);
      expect(check.code).toBe('ALLERGEN_VIOLATION');
    }
  });

  it('supports Bangalore/Bengaluru search parity and MCP R001/D0001 + closed R013 blocking', async () => {
    const restaurants = loadRecords(DEFAULT_OFFICIAL_RESTAURANTS);
    const dishes = loadRecords(DEFAULT_OFFICIAL_DISHES);

    const db = await getDb(':memory:');
    await importDatasetRecords(db, { restaurants, dishes, strictOfficial: true });
    setDbForTesting(db);

    const blrSearch = await searchRestaurants({ city: 'Bangalore' }, undefined, db);
    const bengaluruSearch = await searchRestaurants({ city: 'Bengaluru' }, undefined, db);
    expect(blrSearch.length).toBeGreaterThan(10);
    expect(blrSearch.length).toBe(bengaluruSearch.length);

    const app = await createApp({ skipVite: true });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 }),
      });
      const { token } = (await tokenRes.json()) as { token: string };

      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      const client = new Client({ name: 'official-dataset-test', version: '1.0.0' });
      await client.connect(transport);
      try {
        const menuRes = await client.callTool({ name: 'get_menu', arguments: { restaurantId: 'R001', safeOnly: false } });
        expect(menuRes.isError).toBeFalsy();
        const menuData = menuRes.structuredContent as { dishes: Array<{ id: string }> };
        expect(menuData.dishes.length).toBe(25);
        expect(menuData.dishes.some((d) => d.id === 'D0001')).toBe(true);

        const addRes = await client.callTool({ name: 'add_to_cart', arguments: { dishId: 'D0001', quantity: 1 } });
        expect(addRes.isError).toBeFalsy();

        const closedDish = await db.get<{ id: string }>('SELECT id FROM dishes WHERE restaurant_id = ? LIMIT 1', ['R013']);
        const closedAdd = await client.callTool({
          name: 'add_to_cart',
          arguments: { dishId: closedDish!.id, quantity: 1 },
        });
        expect(closedAdd.isError).toBe(true);
      } finally {
        await client.close();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    }
  });
});
