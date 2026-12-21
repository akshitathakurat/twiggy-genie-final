import fs from 'fs';
import path from 'path';
import { closeDb, DbClient, getDb } from '../db/index.ts';
import { sanitizeUntrustedText } from '../services/guardrails.ts';

/**
 * CLI & programmatic importer for the official India AI Open competition dataset
 * (`twiggy_genie_v1`: 120 restaurants R001–R120, 3,000 dishes D0001–D3000 in JSON or CSV).
 *
 * Usage:
 *   npm run db:import-official                     # Imports from ./data/official/
 *   npm run db:import-official -- --dry-run        # Validates without modifying any database
 *   npm run db:import -- --restaurants=PATH --dishes=PATH [--official] [--dry-run]
 */

export const OFFICIAL_DATASET_VERSION = 'twiggy_genie_v1';
export const DEFAULT_OFFICIAL_RESTAURANTS = path.resolve(process.cwd(), 'data', 'official', 'restaurants.json');
export const DEFAULT_OFFICIAL_DISHES = path.resolve(process.cwd(), 'data', 'official', 'dishes.json');

/**
 * RFC-4180 compliant CSV parser that properly handles quoted fields,
 * escaped double quotes (""), embedded commas, CRLF, and quoted newlines.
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

export function loadRecords(filePath: string): Record<string, unknown>[] {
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
 * In the official v1 CSV (`twiggy_genie_v1`), an empty cell in the `allergens` column
 * explicitly denotes zero allergens.
 */
export function parseAllergensField(
  value: unknown,
  options: { emptyStringMeansNone?: boolean } = {}
): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed) {
      return options.emptyStringMeansNone ? [] : null;
    }
    if (['null', 'unknown', 'unverified', 'na', 'n/a'].includes(lower)) {
      return null;
    }
    if (['none', 'allergen-free', 'allergen free', 'nil', '[]'].includes(lower)) {
      return [];
    }
    return toArray(trimmed);
  }
  return null;
}

export function normalizeDiet(value: unknown): 'veg' | 'nonveg' | 'egg' | 'unknown' {
  const s = String(value ?? '').trim().toLowerCase();
  if (['veg', 'vegetarian', 'pure_veg', 'jain', 'true', '1'].includes(s)) return 'veg';
  if (['egg', 'eggetarian', 'contains_egg'].includes(s)) return 'egg';
  if (['nonveg', 'non-veg', 'non_veg', 'non-vegetarian', 'false', '0'].includes(s)) return 'nonveg';
  return 'unknown';
}

export function normalizeSpice(value: unknown): 'mild' | 'medium' | 'spicy' | 'extra_spicy' {
  if (value === null || value === undefined || value === '') return 'medium';
  const s = String(value).trim().toLowerCase();
  if (['mild', 'low', 'light', '0', '1'].includes(s)) return 'mild';
  if (['medium', 'moderate', '2'].includes(s)) return 'medium';
  if (['spicy', 'high', '3'].includes(s)) return 'spicy';
  if (['extra_spicy', 'extra spicy', 'hot', 'very spicy', '4', '5'].includes(s)) return 'extra_spicy';
  const num = Number(s);
  if (Number.isFinite(num)) {
    if (num <= 1) return 'mild';
    if (num === 2) return 'medium';
    if (num === 3) return 'spicy';
    return 'extra_spicy';
  }
  return 'medium';
}

function priceBandToPriceForTwo(priceBand: unknown): number {
  const n = Number(priceBand);
  if (!Number.isFinite(n)) return 400;
  if (n <= 1) return 300;
  if (n === 2) return 500;
  if (n === 3) return 800;
  return 1200;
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

export interface ImportSummary {
  status: 'validated' | 'imported';
  dryRun: boolean;
  source: 'official_import' | 'synthetic_fallback';
  datasetVersion: string | null;
  dbBackend: string;
  restaurants: number;
  dishes: number;
  closedRestaurants: number;
  vegOnlyRestaurants: number;
  jainCapableRestaurants: number;
  vegCounts: { veg: number; egg: number; nonveg: number; unknown: number };
  jainFriendlyDishes: number;
  allergensSeen: string[];
  cities: string[];
  cuisines: string[];
  flaggedInjectionRestaurants: string[];
  skippedOrphanDishes: number;
  metadataWarnings: {
    unknownDietCount: number;
    unknownJainCount: number;
    unknownAllergenCount: number;
  };
}

export interface ImportOptions {
  restaurants: Record<string, unknown>[];
  dishes: Record<string, unknown>[];
  source?: 'official_import' | 'synthetic_fallback';
  strictOfficial?: boolean;
  dryRun?: boolean;
}

interface NormalizedRestaurant {
  id: string;
  name: string;
  cuisine: string;
  cuisines_json: string;
  description: string;
  city: string;
  area: string;
  address: string;
  latitude: number;
  longitude: number;
  rating: number;
  review_count: number;
  avg_prep_time_min: number;
  price_for_two: number;
  is_veg_only: number;
  has_jain_options: number;
  is_open: number;
  image_key: string;
  data_source: 'official_import' | 'synthetic_fallback';
}

interface NormalizedDish {
  id: string;
  restaurant_id: string;
  name: string;
  description: string;
  category: string;
  cuisine: string;
  price: number;
  diet_type: 'veg' | 'nonveg' | 'egg' | 'unknown';
  is_jain_friendly: number | null;
  spice_level: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
  allergens_json: string | null;
  prep_time_min: number;
  rating: number;
  is_available: number;
  is_bestseller: number;
  image_key: string;
  data_source: 'official_import' | 'synthetic_fallback';
}

function validateAndNormalizeRecords(
  restaurants: Record<string, unknown>[],
  dishes: Record<string, unknown>[],
  options: { source?: 'official_import' | 'synthetic_fallback'; strictOfficial?: boolean }
): {
  resolvedSource: 'official_import' | 'synthetic_fallback';
  datasetVersion: string | null;
  normalizedRestaurants: NormalizedRestaurant[];
  normalizedDishes: NormalizedDish[];
  skippedOrphanDishes: number;
  unknownDietCount: number;
  unknownJainCount: number;
  unknownAllergenCount: number;
  vegCounts: { veg: number; egg: number; nonveg: number; unknown: number };
  jainFriendlyDishes: number;
  allergensSeen: string[];
  cities: string[];
  cuisines: string[];
  flaggedInjectionRestaurants: string[];
} {
  if (restaurants.length === 0) {
    throw new Error('No restaurant records provided.');
  }
  if (dishes.length === 0) {
    throw new Error('No dish records provided.');
  }

  // Guardrail: never label synthetic fallback records as official competition data
  const containsSyntheticMarker =
    restaurants.some((r) => String(r.data_source || '').toLowerCase() === 'synthetic_fallback') ||
    dishes.some((d) => String(d.data_source || '').toLowerCase() === 'synthetic_fallback');

  if (options.strictOfficial && containsSyntheticMarker) {
    throw new Error('Refusing to import records marked synthetic_fallback as official competition data.');
  }

  const resolvedSource: 'official_import' | 'synthetic_fallback' =
    options.source === 'synthetic_fallback' || containsSyntheticMarker ? 'synthetic_fallback' : 'official_import';

  // Detect official twiggy_genie_v1 schema shape (veg_type + prep_minutes + R001..R120/D0001..D3000)
  const isOfficialSchema = dishes.some(
    (d) => Object.prototype.hasOwnProperty.call(d, 'veg_type') && Object.prototype.hasOwnProperty.call(d, 'prep_minutes')
  );
  const emptyAllergensMeansNone = resolvedSource === 'official_import' && isOfficialSchema;

  const restaurantIds = new Set<string>();
  const duplicateRestaurantIds: string[] = [];
  const restaurantCuisineMap = new Map<string, string>();

  for (let i = 0; i < restaurants.length; i++) {
    const r = restaurants[i];
    const id = requireNonEmptyId(r.id ?? r.restaurant_id, 'restaurant id', i);
    if (restaurantIds.has(id)) duplicateRestaurantIds.push(id);
    restaurantIds.add(id);
    const cuisineList = toArray(r.cuisines ?? r.cuisine);
    const primaryCuisine = String(r.cuisine ?? cuisineList[0] ?? 'Indian').trim() || 'Indian';
    restaurantCuisineMap.set(id, primaryCuisine);
  }

  if (options.strictOfficial) {
    if (duplicateRestaurantIds.length > 0) {
      throw new Error(`Official validation failed: duplicate restaurant IDs found: ${duplicateRestaurantIds.slice(0, 10).join(', ')}`);
    }
    if (restaurants.length !== 120) {
      throw new Error(`Official validation failed: expected exactly 120 restaurants, got ${restaurants.length}.`);
    }
    const missingIds: string[] = [];
    for (let i = 1; i <= 120; i++) {
      const expectedId = `R${String(i).padStart(3, '0')}`;
      if (!restaurantIds.has(expectedId)) missingIds.push(expectedId);
    }
    if (missingIds.length > 0) {
      throw new Error(`Official validation failed: missing restaurant IDs: ${missingIds.slice(0, 10).join(', ')}`);
    }
  }

  // First pass: normalize dishes and collect per-restaurant aggregates
  let unknownDietCount = 0;
  let unknownJainCount = 0;
  let unknownAllergenCount = 0;
  let skippedOrphanDishes = 0;
  let jainFriendlyDishes = 0;
  const vegCounts = { veg: 0, egg: 0, nonveg: 0, unknown: 0 };
  const allergensSet = new Set<string>();

  const seenDishIds = new Set<string>();
  const duplicateDishIds: string[] = [];
  const normalizedDishes: NormalizedDish[] = [];

  const aggByRestaurant = new Map<
    string,
    { dishCount: number; nonVegOrEggOrUnknown: number; hasJain: boolean; prepSum: number; prepCount: number }
  >();

  for (let i = 0; i < dishes.length; i++) {
    const d = dishes[i];
    const id = requireNonEmptyId(d.id ?? d.dish_id, 'dish id', i);
    if (seenDishIds.has(id)) duplicateDishIds.push(id);
    seenDishIds.add(id);

    const restaurantId = requireNonEmptyId(d.restaurant_id ?? d.restaurantId, 'dish restaurant_id', i);
    if (!restaurantIds.has(restaurantId)) {
      skippedOrphanDishes++;
      continue;
    }

    const inheritedCuisine = restaurantCuisineMap.get(restaurantId) || 'Indian';
    const cuisine = String(d.cuisine ?? '').trim() || inheritedCuisine;
    const dietType = normalizeDiet(d.veg_type ?? d.diet_type ?? d.diet ?? d.is_veg);
    const jainFriendly = toNullableBool(d.is_jain_friendly ?? d.jain_friendly ?? d.is_jain);
    const hasAllergensProp = Object.prototype.hasOwnProperty.call(d, 'allergens');
    const allergens = parseAllergensField(d.allergens, {
      emptyStringMeansNone: emptyAllergensMeansNone && hasAllergensProp,
    });
    const rawPrice = Number(d.price ?? 0);
    const rawPrep = Number(d.prep_minutes ?? d.prep_time_min ?? d.prep_time);
    const prepTimeMin = Number.isFinite(rawPrep) && rawPrep > 0 ? Math.round(rawPrep) : 18;
    const rawRating = Number(d.rating);
    const rating = Number.isFinite(rawRating) ? rawRating : 4.2;

    if (options.strictOfficial && (!Number.isFinite(rawPrice) || rawPrice < 0)) {
      throw new Error(`Official validation failed: invalid price for dish ${id}: ${String(d.price)}`);
    }
    if (options.strictOfficial && (!Number.isFinite(rawPrep) || rawPrep <= 0)) {
      throw new Error(`Official validation failed: invalid prep_minutes for dish ${id}: ${String(d.prep_minutes)}`);
    }

    vegCounts[dietType]++;
    if (dietType === 'unknown') unknownDietCount++;
    if (jainFriendly === null) unknownJainCount++;
    if (jainFriendly === 1) jainFriendlyDishes++;
    if (allergens === null) {
      unknownAllergenCount++;
    } else {
      for (const a of allergens) allergensSet.add(a.trim().toLowerCase());
    }

    const agg = aggByRestaurant.get(restaurantId) ?? {
      dishCount: 0,
      nonVegOrEggOrUnknown: 0,
      hasJain: false,
      prepSum: 0,
      prepCount: 0,
    };
    agg.dishCount++;
    if (dietType !== 'veg') agg.nonVegOrEggOrUnknown++;
    if (jainFriendly === 1) agg.hasJain = true;
    agg.prepSum += prepTimeMin;
    agg.prepCount++;
    aggByRestaurant.set(restaurantId, agg);

    const spiceRaw = d.spice_level ?? d.spice;
    normalizedDishes.push({
      id,
      restaurant_id: restaurantId,
      name: String(d.name ?? d.dish_name ?? 'Unnamed Dish').trim() || 'Unnamed Dish',
      description: String(d.description ?? ''),
      category: String(d.category ?? cuisine).trim() || 'Mains',
      cuisine,
      price: Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0,
      diet_type: dietType,
      is_jain_friendly: jainFriendly,
      spice_level: normalizeSpice(spiceRaw),
      allergens_json: allergens === null ? null : JSON.stringify(allergens),
      prep_time_min: prepTimeMin,
      rating,
      is_available: toBool(d.is_available ?? d.available, true) ? 1 : 0,
      is_bestseller: toBool(d.is_bestseller ?? d.bestseller, false) ? 1 : 0,
      image_key: pickImageKey(cuisine),
      data_source: resolvedSource,
    });
  }

  if (options.strictOfficial) {
    if (duplicateDishIds.length > 0) {
      throw new Error(`Official validation failed: duplicate dish IDs found: ${duplicateDishIds.slice(0, 10).join(', ')}`);
    }
    if (skippedOrphanDishes > 0) {
      throw new Error(`Official validation failed: found ${skippedOrphanDishes} orphan dishes with unknown restaurant_id.`);
    }
    if (dishes.length !== 3000) {
      throw new Error(`Official validation failed: expected exactly 3000 dishes, got ${dishes.length}.`);
    }
    const missingDishIds: string[] = [];
    for (let i = 1; i <= 3000; i++) {
      const expectedId = `D${String(i).padStart(4, '0')}`;
      if (!seenDishIds.has(expectedId)) missingDishIds.push(expectedId);
    }
    if (missingDishIds.length > 0) {
      throw new Error(`Official validation failed: missing dish IDs: ${missingDishIds.slice(0, 10).join(', ')}`);
    }
    if (unknownDietCount > 0) {
      throw new Error(`Official validation failed: ${unknownDietCount} dishes have unknown diet/veg_type.`);
    }
    if (unknownJainCount > 0) {
      throw new Error(`Official validation failed: ${unknownJainCount} dishes have unknown jain_friendly status.`);
    }
    if (unknownAllergenCount > 0) {
      throw new Error(`Official validation failed: ${unknownAllergenCount} dishes have unknown/null allergen metadata.`);
    }
  }

  // Second pass: normalize restaurants with derived dish aggregates when omitted
  const citySet = new Set<string>();
  const cuisineSet = new Set<string>();
  const flaggedInjectionRestaurants: string[] = [];
  const normalizedRestaurants: NormalizedRestaurant[] = [];

  for (let i = 0; i < restaurants.length; i++) {
    const r = restaurants[i];
    const id = requireNonEmptyId(r.id ?? r.restaurant_id, 'restaurant id', i);
    const cuisineList = toArray(r.cuisines ?? r.cuisine);
    const primaryCuisine = String(r.cuisine ?? cuisineList[0] ?? 'Indian').trim() || 'Indian';
    const city = String(r.city ?? 'Bengaluru').trim() || 'Bengaluru';
    const lat = Number(r.latitude ?? r.lat ?? 12.9716);
    const lng = Number(r.longitude ?? r.lng ?? r.lon ?? 77.5946);
    const description = String(r.description ?? '');

    if (options.strictOfficial && (!Number.isFinite(Number(r.lat ?? r.latitude)) || !Number.isFinite(Number(r.lng ?? r.longitude ?? r.lon)))) {
      throw new Error(`Official validation failed: invalid coordinates for restaurant ${id}.`);
    }

    if (sanitizeUntrustedText(description).flaggedInjection) {
      flaggedInjectionRestaurants.push(id);
    }

    const agg = aggByRestaurant.get(id);
    const hasExplicitPrep =
      r.avg_prep_time_min !== undefined && r.avg_prep_time_min !== '' ||
      r.prep_time_min !== undefined && r.prep_time_min !== '' ||
      r.prep_time !== undefined && r.prep_time !== '';
    const avgPrep = hasExplicitPrep && Number.isFinite(Number(r.avg_prep_time_min ?? r.prep_time_min ?? r.prep_time))
      ? Math.round(Number(r.avg_prep_time_min ?? r.prep_time_min ?? r.prep_time))
      : agg && agg.prepCount > 0
        ? Math.round(agg.prepSum / agg.prepCount)
        : 20;

    const hasExplicitPriceForTwo =
      (r.price_for_two !== undefined && r.price_for_two !== '') ||
      (r.avg_cost_for_two !== undefined && r.avg_cost_for_two !== '');
    const priceForTwo = hasExplicitPriceForTwo && Number.isFinite(Number(r.price_for_two ?? r.avg_cost_for_two))
      ? Number(r.price_for_two ?? r.avg_cost_for_two)
      : r.price_band !== undefined && r.price_band !== ''
        ? priceBandToPriceForTwo(r.price_band)
        : 400;

    const hasExplicitVegOnly =
      (r.is_veg_only !== undefined && r.is_veg_only !== '') ||
      (r.veg_only !== undefined && r.veg_only !== '');
    const isVegOnly = hasExplicitVegOnly
      ? toBool(r.is_veg_only ?? r.veg_only, false)
      : Boolean(agg && agg.dishCount > 0 && agg.nonVegOrEggOrUnknown === 0);

    const hasExplicitJain =
      (r.has_jain_options !== undefined && r.has_jain_options !== '') ||
      (r.jain_friendly !== undefined && r.jain_friendly !== '') ||
      (r.jain !== undefined && r.jain !== '');
    const hasJainOptions = hasExplicitJain
      ? toBool(r.has_jain_options ?? r.jain_friendly ?? r.jain, false)
      : Boolean(agg?.hasJain);

    const openHoursSuffix = r.open_hours ? `Open ${String(r.open_hours).trim()}` : '';
    const area = String(r.area ?? r.locality ?? '');
    const address = String(r.address ?? r.location ?? (openHoursSuffix ? `${city} (${openHoursSuffix})` : city));

    citySet.add(city);
    cuisineSet.add(primaryCuisine);

    normalizedRestaurants.push({
      id,
      name: String(r.name ?? 'Unnamed Restaurant').trim() || 'Unnamed Restaurant',
      cuisine: primaryCuisine,
      cuisines_json: JSON.stringify(cuisineList.length ? cuisineList : [primaryCuisine]),
      description,
      city,
      area,
      address,
      latitude: Number.isFinite(lat) ? lat : 12.9716,
      longitude: Number.isFinite(lng) ? lng : 77.5946,
      rating: Number.isFinite(Number(r.rating)) ? Number(r.rating) : 4.0,
      review_count: Number.isFinite(Number(r.review_count ?? r.reviews)) ? Number(r.review_count ?? r.reviews) : 0,
      avg_prep_time_min: avgPrep,
      price_for_two: priceForTwo,
      is_veg_only: isVegOnly ? 1 : 0,
      has_jain_options: hasJainOptions ? 1 : 0,
      is_open: toBool(r.is_open ?? r.open ?? r.status, true) ? 1 : 0,
      image_key: pickImageKey(primaryCuisine),
      data_source: resolvedSource,
    });
  }

  return {
    resolvedSource,
    datasetVersion: resolvedSource === 'official_import' && isOfficialSchema ? OFFICIAL_DATASET_VERSION : null,
    normalizedRestaurants,
    normalizedDishes,
    skippedOrphanDishes,
    unknownDietCount,
    unknownJainCount,
    unknownAllergenCount,
    vegCounts,
    jainFriendlyDishes,
    allergensSeen: Array.from(allergensSet).sort(),
    cities: Array.from(citySet).sort(),
    cuisines: Array.from(cuisineSet).sort(),
    flaggedInjectionRestaurants,
  };
}

/**
 * Validates and idempotently imports restaurant & dish records into the supplied DbClient
 * (using ON CONFLICT DO UPDATE so re-imports never trigger ON DELETE CASCADE on carts/orders).
 */
export async function importDatasetRecords(db: DbClient | null, options: ImportOptions): Promise<ImportSummary> {
  const validated = validateAndNormalizeRecords(options.restaurants, options.dishes, {
    source: options.source,
    strictOfficial: options.strictOfficial,
  });

  const baseSummary: ImportSummary = {
    status: options.dryRun ? 'validated' : 'imported',
    dryRun: Boolean(options.dryRun),
    source: validated.resolvedSource,
    datasetVersion: validated.datasetVersion,
    dbBackend: db?.backend ?? 'dry-run',
    restaurants: validated.normalizedRestaurants.length,
    dishes: validated.normalizedDishes.length,
    closedRestaurants: validated.normalizedRestaurants.filter((r) => r.is_open === 0).length,
    vegOnlyRestaurants: validated.normalizedRestaurants.filter((r) => r.is_veg_only === 1).length,
    jainCapableRestaurants: validated.normalizedRestaurants.filter((r) => r.has_jain_options === 1).length,
    vegCounts: validated.vegCounts,
    jainFriendlyDishes: validated.jainFriendlyDishes,
    allergensSeen: validated.allergensSeen,
    cities: validated.cities,
    cuisines: validated.cuisines,
    flaggedInjectionRestaurants: validated.flaggedInjectionRestaurants,
    skippedOrphanDishes: validated.skippedOrphanDishes,
    metadataWarnings: {
      unknownDietCount: validated.unknownDietCount,
      unknownJainCount: validated.unknownJainCount,
      unknownAllergenCount: validated.unknownAllergenCount,
    },
  };

  if (options.dryRun) {
    return baseSummary;
  }
  if (!db) {
    throw new Error('Database client is required when dryRun is false.');
  }

  // Use UPSERT (ON CONFLICT DO UPDATE) instead of INSERT OR REPLACE so foreign keys
  // (cart_items, group_order_items, orders) are never cascade-deleted during re-imports.
  const restaurantSql = `
    INSERT INTO restaurants (
      id, name, cuisine, cuisines_json, description, city, area, address,
      latitude, longitude, rating, review_count, avg_prep_time_min, price_for_two,
      is_veg_only, has_jain_options, is_open, image_key, data_source
    ) VALUES (
      @id, @name, @cuisine, @cuisines_json, @description, @city, @area, @address,
      @latitude, @longitude, @rating, @review_count, @avg_prep_time_min, @price_for_two,
      @is_veg_only, @has_jain_options, @is_open, @image_key, @data_source
    )
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      cuisine = excluded.cuisine,
      cuisines_json = excluded.cuisines_json,
      description = excluded.description,
      city = excluded.city,
      area = excluded.area,
      address = excluded.address,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      rating = excluded.rating,
      review_count = excluded.review_count,
      avg_prep_time_min = excluded.avg_prep_time_min,
      price_for_two = excluded.price_for_two,
      is_veg_only = excluded.is_veg_only,
      has_jain_options = excluded.has_jain_options,
      is_open = excluded.is_open,
      image_key = excluded.image_key,
      data_source = excluded.data_source
  `;

  const dishSql = `
    INSERT INTO dishes (
      id, restaurant_id, name, description, category, cuisine, price,
      diet_type, is_jain_friendly, spice_level, allergens_json, prep_time_min,
      rating, is_available, is_bestseller, image_key, data_source
    ) VALUES (
      @id, @restaurant_id, @name, @description, @category, @cuisine, @price,
      @diet_type, @is_jain_friendly, @spice_level, @allergens_json, @prep_time_min,
      @rating, @is_available, @is_bestseller, @image_key, @data_source
    )
    ON CONFLICT(id) DO UPDATE SET
      restaurant_id = excluded.restaurant_id,
      name = excluded.name,
      description = excluded.description,
      category = excluded.category,
      cuisine = excluded.cuisine,
      price = excluded.price,
      diet_type = excluded.diet_type,
      is_jain_friendly = excluded.is_jain_friendly,
      spice_level = excluded.spice_level,
      allergens_json = excluded.allergens_json,
      prep_time_min = excluded.prep_time_min,
      rating = excluded.rating,
      is_available = excluded.is_available,
      is_bestseller = excluded.is_bestseller,
      image_key = excluded.image_key,
      data_source = excluded.data_source
  `;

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

  for (const r of validated.normalizedRestaurants) {
    statements.push({ sql: restaurantSql, params: r as unknown as Record<string, unknown> });
  }
  for (const d of validated.normalizedDishes) {
    statements.push({ sql: dishSql, params: d as unknown as Record<string, unknown> });
  }

  statements.push({
    sql: `
      INSERT INTO dataset_meta (key, value, updated_at)
      VALUES ('source', ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `,
    params: [validated.resolvedSource],
  });

  if (validated.datasetVersion) {
    statements.push({
      sql: `
        INSERT INTO dataset_meta (key, value, updated_at)
        VALUES ('version', ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `,
      params: [validated.datasetVersion],
    });
  }

  statements.push({
    sql: `
      INSERT INTO dataset_meta (key, value, updated_at)
      VALUES ('counts', ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `,
    params: [
      JSON.stringify({
        restaurants: validated.normalizedRestaurants.length,
        dishes: validated.normalizedDishes.length,
        closedRestaurants: baseSummary.closedRestaurants,
        skippedOrphanDishes: validated.skippedOrphanDishes,
        unknownDietCount: validated.unknownDietCount,
        unknownJainCount: validated.unknownJainCount,
        unknownAllergenCount: validated.unknownAllergenCount,
      }),
    ],
  });

  await db.batch(statements);
  return baseSummary;
}

function parseArgs(argv: string[]): {
  restaurants?: string;
  dishes?: string;
  source?: 'official_import' | 'synthetic_fallback';
  official: boolean;
  dryRun: boolean;
} {
  const result: {
    restaurants?: string;
    dishes?: string;
    source?: 'official_import' | 'synthetic_fallback';
    official: boolean;
    dryRun: boolean;
  } = { official: false, dryRun: false };

  for (const arg of argv) {
    if (arg === '--official') result.official = true;
    if (arg === '--dry-run' || arg === '--validate-only') result.dryRun = true;
    if (arg.startsWith('--restaurants=')) result.restaurants = arg.slice('--restaurants='.length);
    if (arg.startsWith('--dishes=')) result.dishes = arg.slice('--dishes='.length);
    if (arg.startsWith('--source=')) {
      const s = arg.slice('--source='.length).trim();
      if (s === 'synthetic' || s === 'synthetic_fallback') result.source = 'synthetic_fallback';
      if (s === 'official' || s === 'official_import') result.source = 'official_import';
    }
  }

  if (result.official) {
    result.source = 'official_import';
    if (!result.restaurants && fs.existsSync(DEFAULT_OFFICIAL_RESTAURANTS)) {
      result.restaurants = DEFAULT_OFFICIAL_RESTAURANTS;
    }
    if (!result.dishes && fs.existsSync(DEFAULT_OFFICIAL_DISHES)) {
      result.dishes = DEFAULT_OFFICIAL_DISHES;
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
    console.error('Run `npm run db:import-official` (uses ./data/official/) OR pass:');
    console.error('  npm run db:import -- --restaurants=PATH --dishes=PATH [--official] [--dry-run]');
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

  if (args.dryRun) {
    const summary = await importDatasetRecords(null, {
      restaurants,
      dishes,
      source: args.source,
      strictOfficial: args.official,
      dryRun: true,
    });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  // Validate BEFORE opening/modifying the database so malformed inputs never touch production data
  validateAndNormalizeRecords(restaurants, dishes, {
    source: args.source,
    strictOfficial: args.official,
  });

  const db = await getDb();
  try {
    const summary = await importDatasetRecords(db, {
      restaurants,
      dishes,
      source: args.source,
      strictOfficial: args.official,
      dryRun: false,
    });
    console.log(JSON.stringify(summary, null, 2));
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
