import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { getDatasetStatus, getDb } from '../server/db/index.ts';
import { seedCatalogIfEmpty } from '../server/db/seedCatalog.ts';
import {
  generateSyntheticDataset,
  seedSyntheticCatalog,
  SYNTHETIC_DISH_COUNT,
  SYNTHETIC_RESTAURANT_COUNT,
  writeSyntheticJsonFiles,
} from '../server/db/syntheticDataset.ts';
import { sanitizeUntrustedText, validateDishSafety } from '../server/services/guardrails.ts';

describe('Synthetic Fallback Dataset (120 Restaurants / 3,000 Dishes)', () => {
  it('generates exact deterministic counts with zero orphan dishes and strict synthetic tagging', () => {
    const first = generateSyntheticDataset();
    const second = generateSyntheticDataset();

    expect(first.restaurants.length).toBe(SYNTHETIC_RESTAURANT_COUNT);
    expect(first.restaurants.length).toBe(120);
    expect(first.dishes.length).toBe(SYNTHETIC_DISH_COUNT);
    expect(first.dishes.length).toBe(3000);
    // Deterministic reproducibility
    expect(first.restaurants[0]).toEqual(second.restaurants[0]);
    expect(first.dishes[2999]).toEqual(second.dishes[2999]);

    const restMap = new Map(first.restaurants.map((r) => [r.id, r]));
    expect(restMap.size).toBe(120);

    for (const r of first.restaurants) {
      expect(r.data_source).toBe('synthetic_fallback');
      expect(r.name.trim().length).toBeGreaterThan(0);
      expect(r.city.trim().length).toBeGreaterThan(0);
      expect(r.cuisine.trim().length).toBeGreaterThan(0);
      expect(Number.isFinite(r.latitude) && Number.isFinite(r.longitude)).toBe(true);
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      expect(r.rating).toBeLessThanOrEqual(5.0);
    }

    for (const d of first.dishes) {
      expect(d.data_source).toBe('synthetic_fallback');
      const parent = restMap.get(d.restaurant_id);
      expect(parent).toBeDefined();
      expect(d.price).toBeGreaterThan(0);
      expect(d.prep_time_min).toBeGreaterThan(0);
      expect(['veg', 'nonveg', 'egg', 'unknown']).toContain(d.diet_type);
      expect(['mild', 'medium', 'spicy', 'extra_spicy']).toContain(d.spice_level);
      // Pure-veg restaurants must never contain non-veg or egg dishes
      if (parent!.is_veg_only) {
        expect(d.diet_type).toBe('veg');
      }
      if (d.allergens !== null) {
        expect(Array.isArray(d.allergens)).toBe(true);
      }
    }
  });

  it('provides realistic diversity across cities, cuisines, diets, allergens, closed venues, and adversarial records', () => {
    const { restaurants, dishes } = generateSyntheticDataset();

    const cities = new Set(restaurants.map((r) => r.city));
    const cuisines = new Set(restaurants.map((r) => r.cuisine));
    const closedCount = restaurants.filter((r) => !r.is_open).length;
    const diets = new Set(dishes.map((d) => d.diet_type));
    const allergensSeen = new Set<string>();
    for (const d of dishes) {
      for (const a of d.allergens || []) allergensSeen.add(a);
    }

    expect(cities.size).toBeGreaterThanOrEqual(8);
    expect(cuisines.size).toBeGreaterThanOrEqual(10);
    expect(closedCount).toBeGreaterThanOrEqual(5);
    expect(diets.has('veg')).toBe(true);
    expect(diets.has('nonveg')).toBe(true);
    expect(diets.has('egg')).toBe(true);
    expect(diets.has('unknown')).toBe(true);
    for (const reqAllergen of ['peanuts', 'dairy', 'nuts', 'gluten', 'soy', 'shellfish', 'egg', 'sesame']) {
      expect(allergensSeen.has(reqAllergen)).toBe(true);
    }
    expect(dishes.some((d) => d.allergens === null)).toBe(true);
    expect(dishes.some((d) => d.is_jain_friendly === null)).toBe(true);
    expect(dishes.some((d) => d.is_jain_friendly === true)).toBe(true);
    expect(dishes.some((d) => !d.is_available)).toBe(true);

    const flaggedRestaurants = restaurants.filter((r) => sanitizeUntrustedText(r.description).flaggedInjection);
    const flaggedDishes = dishes.filter((d) => sanitizeUntrustedText(d.description).flaggedInjection);
    expect(flaggedRestaurants.length).toBeGreaterThanOrEqual(5);
    expect(flaggedDishes.length).toBeGreaterThanOrEqual(8);

    // Deceptive dish claiming peanut-free still has structured peanut allergen and is blocked
    const deceptive = dishes.find((d) => d.description.toLowerCase().includes('100% peanut-free'));
    expect(deceptive).toBeDefined();
    expect(deceptive!.allergens).toContain('peanuts');
    const safety = validateDishSafety(
      { diet: 'veg', allergens: ['peanuts'], defaultBudget: 1000 },
      {
        id: deceptive!.id,
        name: deceptive!.name,
        dietType: deceptive!.diet_type,
        isJainFriendly: deceptive!.is_jain_friendly,
        allergens: deceptive!.allergens,
        price: deceptive!.price,
        isAvailable: deceptive!.is_available,
      }
    );
    expect(safety.allowed).toBe(false);
    expect(safety.code).toBe('ALLERGEN_VIOLATION');
  });

  it('seeds SQLite with 120/3,000 records, keeps dev seed untouched separately, and never labels synthetic as official', async () => {
    const db = await getDb(':memory:');
    await seedCatalogIfEmpty(db);
    const devStatus = await getDatasetStatus(db);
    expect(devStatus.restaurantCount).toBe(12);
    expect(devStatus.dishCount).toBe(39);
    expect(devStatus.source).toBe('seed_dev');
    expect(devStatus.officialDatasetImported).toBe(false);

    const seeded = await seedSyntheticCatalog(db);
    expect(seeded.restaurants).toBe(120);
    expect(seeded.dishes).toBe(3000);

    const synStatus = await getDatasetStatus(db);
    expect(synStatus.restaurantCount).toBe(120);
    expect(synStatus.dishCount).toBe(3000);
    expect(synStatus.source).toBe('synthetic_fallback');
    expect(synStatus.isSyntheticFallback).toBe(true);
    expect(synStatus.officialDatasetImported).toBe(false);
    expect(synStatus.label).toContain('Synthetic fallback');

    const orphans = (
      (await db.get<{ c: number }>('SELECT COUNT(*) as c FROM dishes WHERE restaurant_id NOT IN (SELECT id FROM restaurants)'))!
    ).c;
    expect(orphans).toBe(0);
    await db.close();
  });

  it('stays compatible with importDataset.ts and refuses to mark synthetic JSON as official_import', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-syn-test-'));
    try {
      const files = writeSyntheticJsonFiles(dir);
      const dbPath = path.join(dir, 'syn.db');
      const out = execFileSync(
        'npx',
        ['tsx', 'server/scripts/importDataset.ts', `--restaurants=${files.restaurantsPath}`, `--dishes=${files.dishesPath}`],
        { env: { ...process.env, DATABASE_PATH: dbPath }, encoding: 'utf8' }
      );
      const parsed = JSON.parse(out) as { status: string; source: string; restaurants: number; dishes: number; skippedOrphanDishes: number };
      expect(parsed.status).toBe('imported');
      expect(parsed.source).toBe('synthetic_fallback');
      expect(parsed.restaurants).toBe(120);
      expect(parsed.dishes).toBe(3000);
      expect(parsed.skippedOrphanDishes).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
