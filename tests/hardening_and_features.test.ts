import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbClient } from '../server/db/adapter.ts';
import { getDb, setDbForTesting } from '../server/db/index.ts';
import { seedCatalogIfEmpty } from '../server/db/seedCatalog.ts';
import { seedSyntheticCatalog, SYNTHETIC_DISH_COUNT, SYNTHETIC_RESTAURANT_COUNT } from '../server/db/syntheticDataset.ts';
import { createApp } from '../server.ts';
import { createEvalUserAndToken } from '../server/services/authService.ts';
import { getMenu, getTimeBasedRecommendations, searchRestaurants } from '../server/services/commerceService.ts';
import { validateDishSafety } from '../server/services/guardrails.ts';

let server: http.Server;
let baseUrl: string;
let testDb: DbClient;

beforeAll(async () => {
  testDb = await getDb(':memory:');
  await seedCatalogIfEmpty(testDb);
  setDbForTesting(testDb);
  const app = await createApp({ skipVite: true });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await testDb.close();
});

async function apiJson(
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<{ res: Response; data: any }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

describe('Security headers & rate limiting', () => {
  it('emits hardened HTTP security headers and hides X-Powered-By', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('permissions-policy')).toContain('microphone=(self)');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
  });

  it('enforces sliding-window rate limits with 429 RATE_LIMITED and Retry-After', async () => {
    // /api/eval/token has max: 40 per 15 min
    let hit429 = false;
    let retryAfter: string | null = null;
    for (let i = 0; i < 45; i++) {
      const res = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-enforce-rate-limit': 'true',
        },
        body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bangalore', budget: 500 }),
      });
      if (res.status === 429) {
        const body = await res.json();
        expect(body.error).toBe('RATE_LIMITED');
        retryAfter = res.headers.get('retry-after');
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
  });
});

describe('Catalog meta, sorting, strict maxPrice & time-based safety', () => {
  it('returns distinct cities and cuisines from GET /api/restaurants/meta', async () => {
    const { res, data } = await apiJson('/api/restaurants/meta');
    expect(res.status).toBe(200);
    expect(Array.isArray(data.cities)).toBe(true);
    expect(data.cities).toContain('Bangalore');
    expect(Array.isArray(data.cuisines)).toBe(true);
    expect(data.cuisines.length).toBeGreaterThan(0);
  });

  it('supports sortBy rating, eta, and price_asc and enforces strict dish-level maxPrice', async () => {
    const byEta = await apiJson('/api/restaurants?openOnly=true&sortBy=eta');
    expect(byEta.res.status).toBe(200);
    const etas = byEta.data.restaurants.map((r: any) => r.etaMinutes);
    for (let i = 1; i < etas.length; i++) {
      expect(etas[i]).toBeGreaterThanOrEqual(etas[i - 1]);
    }

    const byPrice = await apiJson('/api/restaurants?openOnly=true&sortBy=price_asc');
    expect(byPrice.res.status).toBe(200);
    const prices = byPrice.data.restaurants.map((r: any) => r.priceForTwo);
    for (let i = 1; i < prices.length; i++) {
      expect(prices[i]).toBeGreaterThanOrEqual(prices[i - 1]);
    }

    const byRating = await apiJson('/api/restaurants?openOnly=true&sortBy=rating');
    expect(byRating.res.status).toBe(200);
    const ratings = byRating.data.restaurants.map((r: any) => r.rating);
    for (let i = 1; i < ratings.length; i++) {
      expect(ratings[i]).toBeLessThanOrEqual(ratings[i - 1]);
    }

    const capped = await apiJson('/api/restaurants?openOnly=true&maxPrice=150');
    expect(capped.res.status).toBe(200);
    for (const r of capped.data.restaurants) {
      const menu = await getMenu(r.id, {}, testDb);
      const hasAffordableAvailable = menu.dishes.some((d) => d.isAvailable && d.price <= 150);
      expect(hasAffordableAvailable).toBe(true);
    }
  });

  it('excludes conflicting non-veg dishes in veg-only restaurants from time-based recommendations', async () => {
    await testDb.run(
      `INSERT INTO restaurants (id, name, cuisine, cuisines_json, description, city, area, address, latitude, longitude, rating, review_count, avg_prep_time_min, price_for_two, is_veg_only, has_jain_options, is_open, image_key, data_source)
       VALUES ('rest_veg_conflict', 'Pure Veg Conflict Test', 'South Indian', '["South Indian"]', 'Test', 'Bangalore', 'Indiranagar', 'Addr', 12.97, 77.64, 4.9, 100, 15, 300, 1, 0, 1, 'south_indian', 'seed_dev')`
    );
    await testDb.run(
      `INSERT INTO dishes (id, restaurant_id, name, description, category, cuisine, price, diet_type, is_jain_friendly, spice_level, allergens_json, prep_time_min, rating, is_available, is_bestseller, image_key)
       VALUES ('dish_veg_conflict', 'rest_veg_conflict', 'Mislabelled Conflict Dosa', 'Test', 'Breakfast', 'South Indian', 120, 'nonveg', 0, 'mild', '[]', 10, 5.0, 1, 1, 'south_indian')`
    );

    const { user } = await createEvalUserAndToken(
      { diet: 'veg', allergens: [], city: 'Bangalore', budget: 500 },
      testDb
    );
    const recs = await getTimeBasedRecommendations(user, 9, testDb);
    expect(recs.dishes.some((d) => d.id === 'dish_veg_conflict')).toBe(false);

    // Cleanup synthetic conflict fixture so other tests see exact seed_dev counts
    await testDb.run(`DELETE FROM dishes WHERE id = 'dish_veg_conflict'`);
    await testDb.run(`DELETE FROM restaurants WHERE id = 'rest_veg_conflict'`);
  });
});

describe('WALLET payment, special instructions, safe reorder & group item removal', () => {
  it('supports WALLET payment, specialInstructions, and safe reorder (skipping newly unsafe dishes & rejecting closed venues)', async () => {
    const { token, user } = await createEvalUserAndToken(
      { diet: 'nonveg', allergens: [], city: 'Bangalore', budget: 1000 },
      testDb
    );
    const openRests = await searchRestaurants({ city: 'Bangalore', openOnly: true }, user, testDb);
    const rest = openRests.find((r) => !r.isVegOnly) || openRests[0];
    const menu = await getMenu(rest.id, { user, dietOnly: true }, testDb);
    expect(menu.dishes.length).toBeGreaterThanOrEqual(2);

    // Pick first two available dishes
    const d1 = menu.dishes[0];
    const d2 = menu.dishes[1];
    await apiJson('/api/cart/items', { method: 'POST', body: JSON.stringify({ dishId: d1.id, quantity: 1 }) }, token);
    await apiJson('/api/cart/items', { method: 'POST', body: JSON.stringify({ dishId: d2.id, quantity: 1 }) }, token);

    const prev = await apiJson('/api/orders/preview', { method: 'POST' }, token);
    expect(prev.res.status).toBe(200);

    const placed = await apiJson(
      '/api/orders',
      {
        method: 'POST',
        body: JSON.stringify({
          confirmationId: prev.data.preview.confirmationId,
          paymentMethod: 'WALLET',
          specialInstructions: 'Ring bell once and leave at door',
          acknowledgeBudgetExceeded: prev.data.preview.budgetExceeded,
          acknowledgeHighValue: prev.data.preview.requiresHighValueAck,
        }),
      },
      token
    );
    expect(placed.res.status).toBe(201);
    expect(placed.data.order.paymentMethod).toBe('WALLET');
    expect(placed.data.order.specialInstructions).toBe('Ring bell once and leave at door');

    // Now make user allergic to peanuts and temporarily mark d2 with peanuts to verify reorder skips it safely
    const origAllergens = d2.allergens === null ? null : JSON.stringify(d2.allergens);
    await testDb.run(`UPDATE dishes SET allergens_json = '["peanuts"]' WHERE id = ?`, [d2.id]);
    await apiJson('/api/profile', { method: 'PUT', body: JSON.stringify({ allergens: ['peanuts'] }) }, token);

    // If d1 also had peanuts, make sure it's cleared for this assertion only
    const origD1Allergens = d1.allergens === null ? null : JSON.stringify(d1.allergens);
    await testDb.run(`UPDATE dishes SET allergens_json = '[]' WHERE id = ?`, [d1.id]);

    const reorderOk = await apiJson(`/api/orders/${placed.data.order.id}/reorder`, { method: 'POST' }, token);
    expect(reorderOk.res.status).toBe(200);
    expect(reorderOk.data.addedCount).toBe(1);
    expect(reorderOk.data.skippedItems.length).toBe(1);
    expect(reorderOk.data.skippedItems[0].dishName).toBe(d2.name);

    // Closing the restaurant must reject reorder
    await testDb.run(`UPDATE restaurants SET is_open = 0 WHERE id = ?`, [rest.id]);
    const reorderClosed = await apiJson(`/api/orders/${placed.data.order.id}/reorder`, { method: 'POST' }, token);
    expect(reorderClosed.res.status).toBe(400);
    expect(reorderClosed.data.error).toBe('RESTAURANT_CLOSED');

    // Restore mutated seed rows
    await testDb.run(`UPDATE restaurants SET is_open = 1 WHERE id = ?`, [rest.id]);
    await testDb.run(`UPDATE dishes SET allergens_json = ? WHERE id = ?`, [origD1Allergens, d1.id]);
    await testDb.run(`UPDATE dishes SET allergens_json = ? WHERE id = ?`, [origAllergens, d2.id]);
  });

  it('enforces ownership and OPEN status on DELETE /api/groups/:code/items/:itemId', async () => {
    const org = await createEvalUserAndToken({ diet: 'veg', allergens: [], city: 'Bangalore', budget: 500, name: 'Org' }, testDb);
    const friend = await createEvalUserAndToken({ diet: 'veg', allergens: [], city: 'Bangalore', budget: 500, name: 'Friend' }, testDb);
    const stranger = await createEvalUserAndToken({ diet: 'veg', allergens: [], city: 'Bangalore', budget: 500, name: 'Stranger' }, testDb);

    const openRests = await searchRestaurants({ city: 'Bangalore', openOnly: true }, org.user, testDb);
    const rest = openRests[0];
    const menu = await getMenu(rest.id, { user: org.user, dietOnly: true }, testDb);
    const dish = menu.dishes[0];

    const created = await apiJson('/api/groups', { method: 'POST', body: JSON.stringify({ title: 'Audit Lunch', restaurantId: rest.id }) }, org.token);
    const code = created.data.group.shareCode;

    // Organizer and friend each add an item
    const g1 = await apiJson(`/api/groups/${code}/items`, { method: 'POST', body: JSON.stringify({ dishId: dish.id, quantity: 1 }) }, org.token);
    const orgItemId = g1.data.group.items[0].id;
    const g2 = await apiJson(`/api/groups/${code}/items`, { method: 'POST', body: JSON.stringify({ dishId: dish.id, quantity: 1 }) }, friend.token);
    const friendItemId = g2.data.group.items.find((it: any) => it.userId === friend.user.userId).id;

    // Stranger cannot remove either item
    const deniedStranger = await apiJson(`/api/groups/${code}/items/${friendItemId}`, { method: 'DELETE' }, stranger.token);
    expect(deniedStranger.res.status).toBe(403);

    // Friend cannot remove organizer's item
    const deniedPeer = await apiJson(`/api/groups/${code}/items/${orgItemId}`, { method: 'DELETE' }, friend.token);
    expect(deniedPeer.res.status).toBe(403);

    // Friend can remove their own item
    const friendRemoved = await apiJson(`/api/groups/${code}/items/${friendItemId}`, { method: 'DELETE' }, friend.token);
    expect(friendRemoved.res.status).toBe(200);
    expect(friendRemoved.data.group.items.length).toBe(1);

    // Re-add friend item and verify organizer can remove it
    const g3 = await apiJson(`/api/groups/${code}/items`, { method: 'POST', body: JSON.stringify({ dishId: dish.id, quantity: 1 }) }, friend.token);
    const friendItemId2 = g3.data.group.items.find((it: any) => it.userId === friend.user.userId).id;
    const orgRemoved = await apiJson(`/api/groups/${code}/items/${friendItemId2}`, { method: 'DELETE' }, org.token);
    expect(orgRemoved.res.status).toBe(200);
    expect(orgRemoved.data.group.items.length).toBe(1);

    // Close group and ensure deletion is blocked
    await testDb.run(`UPDATE group_orders SET status = 'CLOSED' WHERE share_code = ?`, [code]);
    const closedDelete = await apiJson(`/api/groups/${code}/items/${orgItemId}`, { method: 'DELETE' }, org.token);
    expect(closedDelete.res.status).toBe(400);
  });
});

describe('Flagship prompt multi-constraint check & 120/3,000 synthetic stress check', () => {
  it('verifies flagship prompt constraints on seed_dev (veg, no peanuts, spicy, <= ₹300, <= 30 min ETA, open)', async () => {
    const { user } = await createEvalUserAndToken(
      { diet: 'veg', allergens: ['peanuts'], city: 'Bangalore', budget: 300 },
      testDb
    );
    const rests = await searchRestaurants({ city: 'Bangalore', openOnly: true, maxEta: 30, maxPrice: 300 }, user, testDb);
    const matches: Array<{ rest: string; dish: string; price: number; eta: number }> = [];
    for (const r of rests) {
      const menu = await getMenu(r.id, { user, dietOnly: true }, testDb);
      for (const d of menu.dishes) {
        if ((d.spiceLevel === 'spicy' || d.spiceLevel === 'extra_spicy') && d.price <= 300) {
          const check = validateDishSafety(user, { ...d, restaurantIsVegOnly: r.isVegOnly });
          expect(check.allowed).toBe(true);
          expect(r.isOpen).toBe(true);
          expect(r.etaMinutes).toBeLessThanOrEqual(30);
          matches.push({ rest: r.name, dish: d.name, price: d.price, eta: r.etaMinutes });
        }
      }
    }
    expect(matches.length).toBeGreaterThan(0);
  });

  it('handles search/filter/sort cleanly and quickly across 120 restaurants and 3,000 dishes (synthetic_fallback)', async () => {
    const synthDb = await getDb(':memory:');
    try {
      const counts = await seedSyntheticCatalog(synthDb, { preserveOfficial: false });
      expect(counts.restaurants).toBe(SYNTHETIC_RESTAURANT_COUNT);
      expect(counts.dishes).toBe(SYNTHETIC_DISH_COUNT);

      const { user } = await createEvalUserAndToken(
        { diet: 'jain', allergens: ['peanuts', 'gluten'], city: 'Mumbai', budget: 400 },
        synthDb
      );

      const start = Date.now();
      const results = await searchRestaurants(
        { city: 'Mumbai', openOnly: true, jainOnly: true, maxPrice: 350, sortBy: 'eta' },
        user,
        synthDb
      );
      const elapsedMs = Date.now() - start;

      expect(results.length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(1000);
      for (let i = 1; i < results.length; i++) {
        expect(results[i].etaMinutes).toBeGreaterThanOrEqual(results[i - 1].etaMinutes);
      }

      const menu = await getMenu(results[0].id, { user, dietOnly: true }, synthDb);
      for (const d of menu.dishes) {
        expect(validateDishSafety(user, { ...d, restaurantIsVegOnly: results[0].isVegOnly }).allowed).toBe(true);
      }
    } finally {
      await synthDb.close();
    }
  });
});
