import fs from 'fs';
import path from 'path';
import { closeDb, getDb } from '../db/index.ts';

/**
 * CLI importer for the official India AI Open competition dataset
 * (120 restaurants, 3,000 dishes in JSON or CSV).
 *
 * Usage:
 *   npm run db:import -- --restaurants=./data/import/restaurants.json --dishes=./data/import/dishes.json
 *   or drop files into ./data/import/ and run: npm run db:import
 */

/**
 * RFC-4180 compliant CSV parser that properly handles quoted fields,
 * escaped double quotes (""), embedded commas, and quoted newlines.
 */
export function parseCsvRecords(raw: string): Record<string, unknown>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && raw[i + 1] === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.replace(/^\uFEFF/, '').trim());
  return rows.slice(1).map((cols) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? '';
    });
    return obj;
  });
}

function loadRecords(filePath: string): Record<string, unknown>[] {
  const raw = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '').trim();
  if (filePath.toLowerCase().endsWith('.json')) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      for (const key of ['restaurants', 'dishes', 'items', 'data']) {
        if (Array.isArray(parsed[key])) return parsed[key];
      }
    }
    throw new Error(`Unsupported JSON structure in ${filePath}`);
  }

  return parseCsvRecords(raw);
}

function toBool(value: unknown, defaultVal: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'open'].includes(lower)) return true;
    if (['false', '0', 'no', 'n', 'closed'].includes(lower)) return false;
  }
  return defaultVal;
}

function toNullableBool(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const lower = String(value).trim().toLowerCase();
  if (['null', 'unknown', 'na', 'n/a', 'unverified'].includes(lower)) return null;
  if (['true', '1', 'yes', 'y'].includes(lower)) return 1;
  if (['false', '0', 'no', 'n'].includes(lower)) return 0;
  return null;
}

function toArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
      } catch {
        // Fallback to delimiter split
      }
    }
    return trimmed
      .split(/[;|,]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Preserves distinction between missing/unknown allergen metadata (null -> SQL NULL,
 * fail-closed for allergic users) and verified allergen-free dishes ([] -> '[]').
 */
function parseAllergensField(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed || ['null', 'unknown', 'unverified', 'na', 'n/a'].includes(lower)) {
      return null;
    }
    if (['none', 'allergen-free', 'allergen free', 'nil', '[]'].includes(lower)) {
      return [];
    }
    return toArray(trimmed);
  }
  return null;
}

function normalizeDiet(value: unknown): 'veg' | 'nonveg' | 'egg' | 'unknown' {
  const s = String(value ?? '').trim().toLowerCase();
  if (['veg', 'vegetarian', 'pure_veg', 'jain', 'true', '1'].includes(s)) return 'veg';
  if (['egg', 'eggetarian', 'contains_egg'].includes(s)) return 'egg';
  if (['nonveg', 'non-veg', 'non_veg', 'non-vegetarian', 'false', '0'].includes(s)) return 'nonveg';
  return 'unknown';
}

function normalizeSpice(value: unknown): 'mild' | 'medium' | 'spicy' | 'extra_spicy' {
  const s = String(value ?? '').trim().toLowerCase();
  if (['mild', 'low', 'light', '0', '1'].includes(s)) return 'mild';
  if (['extra_spicy', 'extra spicy', 'hot', 'very spicy', '4', '5'].includes(s)) return 'extra_spicy';
  if (['spicy', 'high', '3'].includes(s)) return 'spicy';
  return 'medium';
}

function pickImageKey(cuisine: string): string {
  const c = cuisine.toLowerCase();
  if (c.includes('jain') || c.includes('gujarati') || c.includes('thali')) return 'jain';
  if (c.includes('south') || c.includes('dosa') || c.includes('idli')) return 'south_indian';
  if (c.includes('biryani') || c.includes('mughlai') || c.includes('andhra')) return 'biryani';
  if (c.includes('north') || c.includes('punjabi') || c.includes('paneer')) return 'paneer';
  return 'hero';
}

function requireNonEmptyId(raw: unknown, label: string, idx: number): string {
  const id = String(raw ?? '').trim();
  if (!id || id === 'undefined' || id === 'null') {
    throw new Error(`Missing required ${label} at record index ${idx}`);
  }
  return id;
}

function parseArgs(argv: string[]): { restaurants?: string; dishes?: string; source?: 'official_import' | 'synthetic_fallback' } {
  const result: { restaurants?: string; dishes?: string; source?: 'official_import' | 'synthetic_fallback' } = {};
  for (const arg of argv) {
    if (arg.startsWith('--restaurants=')) result.restaurants = arg.slice('--restaurants='.length);
    if (arg.startsWith('--dishes=')) result.dishes = arg.slice('--dishes='.length);
    if (arg.startsWith('--source=')) {
      const s = arg.slice('--source='.length).trim();
      if (s === 'synthetic' || s === 'synthetic_fallback') result.source = 'synthetic_fallback';
      if (s === 'official' || s === 'official_import') result.source = 'official_import';
    }
  }
  const importDir = path.resolve(process.cwd(), 'data', 'import');
  if (fs.existsSync(importDir)) {
    const files = fs.readdirSync(importDir);
    if (!result.restaurants) {
      const rFile = files.find((f) => /restaurant/i.test(f) && /\.(json|csv)$/i.test(f));
      if (rFile) result.restaurants = path.join(importDir, rFile);
    }
    if (!result.dishes) {
      const dFile = files.find((f) => /dish|menu/i.test(f) && /\.(json|csv)$/i.test(f));
      if (dFile) result.dishes = path.join(importDir, dFile);
    }
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.restaurants || !args.dishes) {
    console.error('Official dataset files not found.');
    console.error('Place restaurants.json/csv and dishes.json/csv in ./data/import/ OR pass:');
    console.error('  npm run db:import -- --restaurants=PATH --dishes=PATH');
    process.exit(1);
  }

  const restaurantsPath = path.resolve(args.restaurants);
  const dishesPath = path.resolve(args.dishes);
  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    console.error('Provided file path does not exist:', { restaurantsPath, dishesPath });
    process.exit(1);
  }

  const restaurants = loadRecords(restaurantsPath);
  const dishes = loadRecords(dishesPath);
  if (restaurants.length === 0) {
    throw new Error(`No restaurant records found in ${restaurantsPath}`);
  }
  if (dishes.length === 0) {
    throw new Error(`No dish records found in ${dishesPath}`);
  }

  // Guardrail: never label synthetic fallback records as official competition data
  const containsSyntheticMarker =
    restaurants.some((r) => String(r.data_source || '').toLowerCase() === 'synthetic_fallback') ||
    dishes.some((d) => String(d.data_source || '').toLowerCase() === 'synthetic_fallback');
  const resolvedSource: 'official_import' | 'synthetic_fallback' =
    args.source === 'synthetic_fallback' || containsSyntheticMarker ? 'synthetic_fallback' : 'official_import';

  const db = await getDb();
  const restaurantSql = `
    INSERT OR REPLACE INTO restaurants (
      id, name, cuisine, cuisines_json, description, city, area, address,
      latitude, longitude, rating, review_count, avg_prep_time_min, price_for_two,
      is_veg_only, has_jain_options, is_open, image_key, data_source
    ) VALUES (
      @id, @name, @cuisine, @cuisines_json, @description, @city, @area, @address,
      @latitude, @longitude, @rating, @review_count, @avg_prep_time_min, @price_for_two,
      @is_veg_only, @has_jain_options, @is_open, @image_key, @data_source
    )
  `;

  const dishSql = `
    INSERT OR REPLACE INTO dishes (
      id, restaurant_id, name, description, category, cuisine, price,
      diet_type, is_jain_friendly, spice_level, allergens_json, prep_time_min,
      rating, is_available, is_bestseller, image_key, data_source
    ) VALUES (
      @id, @restaurant_id, @name, @description, @category, @cuisine, @price,
      @diet_type, @is_jain_friendly, @spice_level, @allergens_json, @prep_time_min,
      @rating, @is_available, @is_bestseller, @image_key, @data_source
    )
  `;

  let unknownAllergenCount = 0;
  let unknownDietCount = 0;
  let unknownJainCount = 0;
  let importedRestaurants = 0;
  let importedDishes = 0;
  let skippedOrphanDishes = 0;

  // Read existing IDs (including any retained non-official venues with orders)
  const existingRestRows = await db.all<{ id: string }>('SELECT id FROM restaurants');
  const validRestaurantIds = new Set<string>(existingRestRows.map((r) => String(r.id)));
  const seenRestaurantIds = new Set<string>();

  const statements: Array<{ sql: string; params?: Record<string, unknown> | unknown[] }> = [
    {
      sql: `
        DELETE FROM restaurants
        WHERE data_source IN ('seed_dev', 'synthetic_fallback')
          AND id NOT IN (SELECT restaurant_id FROM orders)
          AND id NOT IN (SELECT restaurant_id FROM group_orders WHERE restaurant_id IS NOT NULL)
      `,
    },
    {
      sql: `
        UPDATE restaurants
        SET is_open = 0
        WHERE data_source IN ('seed_dev', 'synthetic_fallback')
      `,
    },
  ];

  for (let i = 0; i < restaurants.length; i++) {
    const r = restaurants[i];
    const id = requireNonEmptyId(r.id ?? r.restaurant_id, 'restaurant id', i);
    const cuisineList = toArray(r.cuisines ?? r.cuisine);
    const primaryCuisine = String(r.cuisine ?? cuisineList[0] ?? 'Indian').trim() || 'Indian';
    const lat = Number(r.latitude ?? r.lat ?? 12.9716);
    const lng = Number(r.longitude ?? r.lng ?? r.lon ?? 77.5946);
    statements.push({
      sql: restaurantSql,
      params: {
        id,
        name: String(r.name ?? 'Unnamed Restaurant').trim() || 'Unnamed Restaurant',
        cuisine: primaryCuisine,
        cuisines_json: JSON.stringify(cuisineList.length ? cuisineList : [primaryCuisine]),
        description: String(r.description ?? ''),
        city: String(r.city ?? 'Bangalore').trim() || 'Bangalore',
        area: String(r.area ?? r.locality ?? ''),
        address: String(r.address ?? r.location ?? ''),
        latitude: Number.isFinite(lat) ? lat : 12.9716,
        longitude: Number.isFinite(lng) ? lng : 77.5946,
        rating: Number.isFinite(Number(r.rating)) ? Number(r.rating) : 4.0,
        review_count: Number.isFinite(Number(r.review_count ?? r.reviews)) ? Number(r.review_count ?? r.reviews) : 0,
        avg_prep_time_min: Number.isFinite(Number(r.avg_prep_time_min ?? r.prep_time_min ?? r.prep_time))
          ? Number(r.avg_prep_time_min ?? r.prep_time_min ?? r.prep_time)
          : 20,
        price_for_two: Number.isFinite(Number(r.price_for_two ?? r.avg_cost_for_two))
          ? Number(r.price_for_two ?? r.avg_cost_for_two)
          : 400,
        is_veg_only: toBool(r.is_veg_only ?? r.veg_only, false) ? 1 : 0,
        has_jain_options: toBool(r.has_jain_options ?? r.jain_friendly ?? r.jain, false) ? 1 : 0,
        is_open: toBool(r.is_open ?? r.open ?? r.status, true) ? 1 : 0,
        image_key: pickImageKey(primaryCuisine),
        data_source: resolvedSource,
      },
    });
    validRestaurantIds.add(id);
    if (!seenRestaurantIds.has(id)) {
      seenRestaurantIds.add(id);
      importedRestaurants++;
    }
  }

  const seenDishIds = new Set<string>();
  for (let i = 0; i < dishes.length; i++) {
    const d = dishes[i];
    const id = requireNonEmptyId(d.id ?? d.dish_id, 'dish id', i);
    const restaurantId = requireNonEmptyId(d.restaurant_id ?? d.restaurantId, 'dish restaurant_id', i);
    if (!validRestaurantIds.has(restaurantId)) {
      skippedOrphanDishes++;
      continue;
    }

    const cuisine = String(d.cuisine ?? 'Indian').trim() || 'Indian';
    const dietType = normalizeDiet(d.diet_type ?? d.diet ?? d.is_veg);
    const jainFriendly = toNullableBool(d.is_jain_friendly ?? d.jain_friendly ?? d.is_jain);
    const allergens = parseAllergensField(d.allergens);
    const price = Number(d.price ?? 0);

    if (dietType === 'unknown') unknownDietCount++;
    if (jainFriendly === null) unknownJainCount++;
    if (allergens === null) unknownAllergenCount++;

    statements.push({
      sql: dishSql,
      params: {
        id,
        restaurant_id: restaurantId,
        name: String(d.name ?? d.dish_name ?? 'Unnamed Dish').trim() || 'Unnamed Dish',
        description: String(d.description ?? ''),
        category: String(d.category ?? 'Mains').trim() || 'Mains',
        cuisine,
        price: Number.isFinite(price) && price >= 0 ? price : 0,
        diet_type: dietType,
        is_jain_friendly: jainFriendly,
        spice_level: normalizeSpice(d.spice_level ?? d.spice),
        allergens_json: allergens === null ? null : JSON.stringify(allergens),
        prep_time_min: Number.isFinite(Number(d.prep_time_min ?? d.prep_time)) ? Number(d.prep_time_min ?? d.prep_time) : 18,
        rating: Number.isFinite(Number(d.rating)) ? Number(d.rating) : 4.2,
        is_available: toBool(d.is_available ?? d.available, true) ? 1 : 0,
        is_bestseller: toBool(d.is_bestseller ?? d.bestseller, false) ? 1 : 0,
        image_key: pickImageKey(cuisine),
        data_source: resolvedSource,
      },
    });
    if (!seenDishIds.has(id)) {
      seenDishIds.add(id);
      importedDishes++;
    }
  }

  statements.push({
    sql: `
      INSERT OR REPLACE INTO dataset_meta (key, value, updated_at)
      VALUES ('source', ?, datetime('now'))
    `,
    params: [resolvedSource],
  });
  statements.push({
    sql: `
      INSERT OR REPLACE INTO dataset_meta (key, value, updated_at)
      VALUES ('counts', ?, datetime('now'))
    `,
    params: [
      JSON.stringify({
        restaurants: importedRestaurants,
        dishes: importedDishes,
        skippedOrphanDishes,
        unknownDietCount,
        unknownJainCount,
        unknownAllergenCount,
      }),
    ],
  });

  try {
    await db.batch(statements);
    console.log(
      JSON.stringify(
        {
          status: 'imported',
          source: resolvedSource,
          dbBackend: db.backend,
          restaurants: importedRestaurants,
          dishes: importedDishes,
          skippedOrphanDishes,
          metadataWarnings: {
            unknownDietCount,
            unknownJainCount,
            unknownAllergenCount,
          },
        },
        null,
        2
      )
    );
  } finally {
    await closeDb();
  }
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.basename(new URL(import.meta.url).pathname));

if (isCli) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
