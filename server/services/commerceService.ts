import crypto from 'crypto';
import {
  CANCELLABLE_STATUSES,
  CITY_COORDINATES,
  CONFIG,
  ORDER_STATUS_SEQUENCE,
  OrderStatus,
} from '../config.ts';
import { DbClient, DbExecutor, getDb } from '../db/index.ts';
import { getUserProfile, UserProfile } from './authService.ts';
import {
  evaluateBudget,
  parseUtcMs,
  sanitizeUntrustedText,
  validateDishSafety,
} from './guardrails.ts';
import { orderEventBus } from './orderEvents.ts';

export class CommerceError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(message: string, status = 400, code = 'BAD_REQUEST', details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface RestaurantDTO {
  id: string;
  name: string;
  cuisine: string;
  cuisines: string[];
  description: string;
  city: string;
  area: string;
  address: string;
  latitude: number;
  longitude: number;
  rating: number;
  reviewCount: number;
  avgPrepTimeMin: number;
  priceForTwo: number;
  isVegOnly: boolean;
  hasJainOptions: boolean;
  isOpen: boolean;
  imageKey: string;
  distanceKm: number;
  etaMinutes: number;
  dataSource: string;
  injectionFlagged?: boolean;
}

export interface DishDTO {
  id: string;
  restaurantId: string;
  restaurantName?: string;
  name: string;
  description: string;
  category: string;
  cuisine: string;
  price: number;
  dietType: 'veg' | 'nonveg' | 'egg' | 'unknown';
  isJainFriendly: boolean | null;
  spiceLevel: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
  allergens: string[] | null;
  prepTimeMin: number;
  rating: number;
  isAvailable: boolean;
  isBestseller: boolean;
  imageKey: string;
  injectionFlagged?: boolean;
}

export interface CartItemDTO {
  id: string;
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantName: string;
  dietType: 'veg' | 'nonveg' | 'egg' | 'unknown';
  isJainFriendly: boolean | null;
  spiceLevel: string;
  allergens: string[] | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  notes: string;
}

export interface CartDTO {
  cartId: string;
  userId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  restaurantOpen: boolean | null;
  version: number;
  items: CartItemDTO[];
  itemCount: number;
  subtotal: number;
  taxes: number;
  deliveryFee: number;
  total: number;
  distanceKm: number;
  etaMinutes: number;
  budgetExceeded: boolean;
  requiresHighValueAck: boolean;
  freeDeliveryThreshold: number;
}

export interface OrderPreviewDTO extends CartDTO {
  confirmationId: string;
  expiresAt: string;
  safetyChecksPassed: boolean;
  warnings: string[];
}

export interface OrderDTO {
  id: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  confirmationId: string;
  status: OrderStatus;
  subtotal: number;
  taxes: number;
  deliveryFee: number;
  total: number;
  deliveryAddress: string;
  deliveryCity: string;
  etaMinutes: number;
  distanceKm: number;
  paymentMethod: string;
  specialInstructions: string;
  createdAt: string;
  updatedAt: string;
  items: Array<{
    id: string;
    dishId: string;
    dishName: string;
    dietType: string;
    spiceLevel: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  history: Array<{
    status: string;
    note: string;
    createdAt: string;
  }>;
  cancellable: boolean;
  nextStatus: OrderStatus | null;
}

// ---------- Geo & ETA Helpers ----------

export function haversineDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function calculateDeliveryEta(prepTimeMin: number, distanceKm: number): number {
  const clampedDistance = Math.min(Math.max(distanceKm, 0.5), 25);
  const travelMinutes = Math.max(8, Math.round(clampedDistance * 3.8 + 4));
  return Math.round(prepTimeMin + travelMinutes);
}

export function calculateDeliveryFee(subtotal: number, distanceKm: number): number {
  if (subtotal <= 0) return 0;
  if (subtotal >= CONFIG.FREE_DELIVERY_THRESHOLD) return 0;
  const fee = CONFIG.BASE_DELIVERY_FEE + Math.round(Math.min(distanceKm, 12) * CONFIG.PER_KM_DELIVERY_FEE);
  return Math.min(fee, 79);
}

function safeJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function safeNullableJsonArray(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str || str.toLowerCase() === 'null') return null;
  try {
    const parsed = JSON.parse(str);
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

function mapRestaurantRow(
  row: Record<string, unknown>,
  userCoords: { lat: number; lng: number }
): RestaurantDTO {
  const lat = Number(row.latitude);
  const lng = Number(row.longitude);
  const distanceKm = haversineDistanceKm(userCoords.lat, userCoords.lng, lat, lng);
  const avgPrep = Number(row.avg_prep_time_min);
  const rawDesc = String(row.description || '');
  const { sanitized, flaggedInjection } = sanitizeUntrustedText(rawDesc);

  return {
    id: String(row.id),
    name: String(row.name),
    cuisine: String(row.cuisine),
    cuisines: safeJsonArray(String(row.cuisines_json || '[]')),
    description: sanitized,
    city: String(row.city),
    area: String(row.area || ''),
    address: String(row.address || ''),
    latitude: lat,
    longitude: lng,
    rating: Number(row.rating),
    reviewCount: Number(row.review_count || 0),
    avgPrepTimeMin: avgPrep,
    priceForTwo: Number(row.price_for_two || 400),
    isVegOnly: Number(row.is_veg_only) === 1,
    hasJainOptions: Number(row.has_jain_options) === 1,
    isOpen: Number(row.is_open) === 1,
    imageKey: String(row.image_key || 'hero'),
    distanceKm,
    etaMinutes: calculateDeliveryEta(avgPrep, distanceKm),
    dataSource: String(row.data_source || 'seed_dev'),
    injectionFlagged: flaggedInjection,
  };
}

function mapDishRow(row: Record<string, unknown>): DishDTO {
  const rawDesc = String(row.description || '');
  const { sanitized, flaggedInjection } = sanitizeUntrustedText(rawDesc);
  const jainRaw = row.is_jain_friendly;
  return {
    id: String(row.id),
    restaurantId: String(row.restaurant_id),
    restaurantName: row.restaurant_name ? String(row.restaurant_name) : undefined,
    name: String(row.name),
    description: sanitized,
    category: String(row.category || 'Mains'),
    cuisine: String(row.cuisine || 'Indian'),
    price: Number(row.price),
    dietType: String(row.diet_type || 'unknown') as DishDTO['dietType'],
    isJainFriendly: jainRaw === null || jainRaw === undefined ? null : Number(jainRaw) === 1,
    spiceLevel: String(row.spice_level || 'medium') as DishDTO['spiceLevel'],
    allergens: safeNullableJsonArray(row.allergens_json),
    prepTimeMin: Number(row.prep_time_min || 18),
    rating: Number(row.rating || 4.2),
    isAvailable: Number(row.is_available) === 1,
    isBestseller: Number(row.is_bestseller) === 1,
    imageKey: String(row.image_key || 'paneer'),
    injectionFlagged: flaggedInjection,
  };
}

function getReferenceCoords(user?: UserProfile, city?: string): { lat: number; lng: number } {
  if (user && !city) return { lat: user.latitude, lng: user.longitude };
  if (user && city && city.trim().toLowerCase() === user.city.toLowerCase()) {
    return { lat: user.latitude, lng: user.longitude };
  }
  const key = (city || user?.city || 'bangalore').trim().toLowerCase();
  return CITY_COORDINATES[key] || CITY_COORDINATES.bangalore;
}

// ---------- Restaurant & Menu APIs ----------

export interface RestaurantSearchFilters {
  query?: string;
  city?: string;
  cuisine?: string;
  vegOnly?: boolean;
  jainOnly?: boolean;
  minRating?: number;
  maxPrice?: number;
  maxEta?: number;
  openOnly?: boolean;
  spiceLevel?: string;
  sortBy?: 'rating' | 'eta' | 'price_asc';
}

export async function getCatalogMeta(db?: DbClient): Promise<{ cities: string[]; cuisines: string[] }> {
  const client = db ?? (await getDb());
  const cityRows = await client.all<{ city: string }>(
    "SELECT DISTINCT city FROM restaurants WHERE city IS NOT NULL AND TRIM(city) != '' ORDER BY city ASC"
  );
  const cuisineRows = await client.all<{ cuisine: string }>(
    "SELECT DISTINCT cuisine FROM restaurants WHERE cuisine IS NOT NULL AND TRIM(cuisine) != '' ORDER BY cuisine ASC"
  );
  return {
    cities: cityRows.map((r) => String(r.city)),
    cuisines: cuisineRows.map((r) => String(r.cuisine)),
  };
}

function cityQueryVariants(city: string): string[] {
  const norm = city.trim().toLowerCase();
  if (norm === 'bangalore' || norm === 'bengaluru') return ['bangalore', 'bengaluru'];
  if (norm === 'delhi' || norm === 'new delhi') return ['delhi', 'new delhi'];
  return [norm];
}

export async function searchRestaurants(
  filters: RestaurantSearchFilters,
  user?: UserProfile,
  db?: DbClient
): Promise<RestaurantDTO[]> {
  const client = db ?? (await getDb());
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (filters.city && filters.city.trim()) {
    const variants = cityQueryVariants(filters.city);
    if (variants.length === 1) {
      conditions.push('LOWER(r.city) = @city0');
      params.city0 = variants[0];
    } else {
      const placeholders = variants.map((v, idx) => {
        params[`city${idx}`] = v;
        return `@city${idx}`;
      });
      conditions.push(`LOWER(r.city) IN (${placeholders.join(', ')})`);
    }
  }
  if (filters.cuisine && filters.cuisine.trim()) {
    conditions.push('(LOWER(r.cuisine) LIKE @cuisine OR LOWER(r.cuisines_json) LIKE @cuisine)');
    params.cuisine = `%${filters.cuisine.trim().toLowerCase()}%`;
  }
  if (filters.vegOnly) {
    conditions.push('r.is_veg_only = 1');
  }
  if (filters.jainOnly || user?.diet === 'jain') {
    conditions.push('r.has_jain_options = 1');
  }
  if (typeof filters.minRating === 'number' && Number.isFinite(filters.minRating)) {
    conditions.push('r.rating >= @minRating');
    params.minRating = filters.minRating;
  }
  if (typeof filters.maxPrice === 'number' && Number.isFinite(filters.maxPrice)) {
    conditions.push(
      'EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.is_available = 1 AND d.price <= @maxPrice)'
    );
    params.maxPrice = filters.maxPrice;
  }
  if (filters.openOnly) {
    conditions.push('r.is_open = 1');
  }
  if (filters.query && filters.query.trim()) {
    const q = filters.query.trim().toLowerCase();
    const tokens = q
      .split(/\s+/)
      .filter(
        (t) =>
          t.length >= 3 &&
          !['food', 'near', 'under', 'with', 'find', 'order', 'show', 'want', 'some', 'something', 'for', 'the', 'and'].includes(t)
      );

    if (tokens.length > 0) {
      const tokenClauses = tokens.map((tok, i) => {
        params[`q${i}`] = `%${tok}%`;
        return `(LOWER(r.name) LIKE @q${i} OR LOWER(r.cuisine) LIKE @q${i} OR LOWER(r.cuisines_json) LIKE @q${i} OR LOWER(r.area) LIKE @q${i} OR EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND (LOWER(d.name) LIKE @q${i} OR LOWER(d.description) LIKE @q${i} OR LOWER(d.cuisine) LIKE @q${i} OR LOWER(d.spice_level) LIKE @q${i})))`;
      });
      conditions.push(`(${tokenClauses.join(' OR ')})`);
    }
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await client.all<Record<string, unknown>>(
    `SELECT r.* FROM restaurants r ${whereSql} ORDER BY r.is_open DESC, r.rating DESC`,
    params
  );

  const coords = getReferenceCoords(user, filters.city);
  let results = rows.map((row) => mapRestaurantRow(row, coords));

  if (typeof filters.maxEta === 'number' && Number.isFinite(filters.maxEta)) {
    results = results.filter((r) => r.etaMinutes <= filters.maxEta!);
  }

  if (filters.sortBy === 'eta') {
    results.sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || a.etaMinutes - b.etaMinutes || b.rating - a.rating);
  } else if (filters.sortBy === 'price_asc') {
    results.sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || a.priceForTwo - b.priceForTwo || b.rating - a.rating);
  } else if (filters.sortBy === 'rating') {
    results.sort((a, b) => Number(b.isOpen) - Number(a.isOpen) || b.rating - a.rating || a.etaMinutes - b.etaMinutes);
  }

  return results;
}

export async function getRestaurantDetails(
  restaurantId: string,
  user?: UserProfile,
  db?: DbExecutor
): Promise<RestaurantDTO> {
  const client = db ?? (await getDb());
  const row = await client.get<Record<string, unknown>>(
    'SELECT * FROM restaurants WHERE id = ?',
    [restaurantId]
  );
  if (!row) {
    throw new CommerceError(`Restaurant "${restaurantId}" not found.`, 404, 'RESTAURANT_NOT_FOUND');
  }
  const coords = getReferenceCoords(user, String(row.city));
  return mapRestaurantRow(row, coords);
}

export async function getMenu(
  restaurantId: string,
  options: {
    user?: UserProfile;
    spiceLevel?: string;
    maxPrice?: number;
    dietOnly?: boolean;
    query?: string;
  } = {},
  db?: DbClient
): Promise<{ restaurant: RestaurantDTO; dishes: DishDTO[]; filteredOutCount: number }> {
  const client = db ?? (await getDb());
  const restaurant = await getRestaurantDetails(restaurantId, options.user, client);
  const rows = await client.all<Record<string, unknown>>(
    `SELECT d.*, r.name as restaurant_name
     FROM dishes d
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE d.restaurant_id = ?
     ORDER BY d.is_bestseller DESC, d.rating DESC, d.price ASC`,
    [restaurantId]
  );

  let dishes = rows.map(mapDishRow);
  let filteredOutCount = 0;

  if (options.query && options.query.trim()) {
    const q = options.query.trim().toLowerCase();
    dishes = dishes.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.description.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        d.cuisine.toLowerCase().includes(q)
    );
  }
  if (options.spiceLevel && options.spiceLevel.trim()) {
    const sp = options.spiceLevel.trim().toLowerCase();
    if (sp === 'spicy') {
      dishes = dishes.filter((d) => d.spiceLevel === 'spicy' || d.spiceLevel === 'extra_spicy');
    } else if (sp === 'mild' || sp === 'less_spicy') {
      dishes = dishes.filter((d) => d.spiceLevel === 'mild' || d.spiceLevel === 'medium');
    } else {
      dishes = dishes.filter((d) => d.spiceLevel === sp);
    }
  }
  if (typeof options.maxPrice === 'number' && Number.isFinite(options.maxPrice)) {
    dishes = dishes.filter((d) => d.price <= options.maxPrice!);
  }
  if (options.dietOnly && options.user) {
    const safe: DishDTO[] = [];
    for (const d of dishes) {
      const check = validateDishSafety(
        {
          diet: options.user.diet,
          allergens: options.user.allergens,
          defaultBudget: options.user.defaultBudget,
        },
        {
          id: d.id,
          name: d.name,
          dietType: d.dietType,
          isJainFriendly: d.isJainFriendly,
          allergens: d.allergens,
          price: d.price,
          isAvailable: d.isAvailable,
          restaurantIsVegOnly: restaurant.isVegOnly,
        }
      );
      if (check.allowed) safe.push(d);
      else filteredOutCount++;
    }
    dishes = safe;
  }

  return { restaurant, dishes, filteredOutCount };
}

export async function getDishDetails(dishId: string, db?: DbExecutor): Promise<DishDTO> {
  const client = db ?? (await getDb());
  const row = await client.get<Record<string, unknown>>(
    `SELECT d.*, r.name as restaurant_name
     FROM dishes d
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE d.id = ?`,
    [dishId]
  );
  if (!row) {
    throw new CommerceError(`Dish "${dishId}" not found.`, 404, 'DISH_NOT_FOUND');
  }
  return mapDishRow(row);
}

// ---------- Cart Helpers ----------

async function ensureCart(
  userId: string,
  db: DbExecutor
): Promise<{ id: string; restaurant_id: string | null; version: number }> {
  let cart = await db.get<{ id: string; restaurant_id: string | null; version: number }>(
    'SELECT id, restaurant_id, version FROM carts WHERE user_id = ?',
    [userId]
  );

  if (!cart) {
    const cartId = `cart_${crypto.randomUUID()}`;
    await db.run('INSERT INTO carts (id, user_id, version) VALUES (?, ?, 1)', [cartId, userId]);
    cart = { id: cartId, restaurant_id: null, version: 1 };
  }
  return {
    id: String(cart.id),
    restaurant_id: cart.restaurant_id ? String(cart.restaurant_id) : null,
    version: Number(cart.version),
  };
}

async function invalidatePendingConfirmations(db: DbExecutor, cartId: string, userId: string): Promise<void> {
  await db.run(
    `UPDATE order_confirmations
     SET invalidated_at = datetime('now')
     WHERE (cart_id = ? OR user_id = ?) AND used_at IS NULL AND invalidated_at IS NULL`,
    [cartId, userId]
  );
}

function computeCartSnapshotHash(
  restaurantId: string | null,
  items: Array<{ dishId: string; quantity: number; unitPrice: number }>
): string {
  const canonical = JSON.stringify({
    restaurantId,
    items: [...items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPrice: i.unitPrice })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

async function viewCartInternal(userId: string, db: DbExecutor): Promise<CartDTO> {
  const user = await getUserProfile(userId, db);
  const cart = await ensureCart(userId, db);

  const rows = await db.all<Record<string, unknown>>(
    `SELECT ci.id, ci.dish_id, ci.quantity, ci.unit_price, ci.notes,
            d.name as dish_name, d.price as live_price, d.diet_type, d.is_jain_friendly, d.spice_level,
            d.allergens_json, d.prep_time_min, d.restaurant_id,
            r.name as restaurant_name, r.is_open as restaurant_open,
            r.latitude as r_lat, r.longitude as r_lng, r.avg_prep_time_min
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE ci.cart_id = ?
     ORDER BY ci.added_at ASC`,
    [cart.id]
  );

  const items: CartItemDTO[] = rows.map((r) => {
    const livePrice = Number(r.live_price ?? r.unit_price);
    return {
      id: String(r.id),
      dishId: String(r.dish_id),
      dishName: String(r.dish_name),
      restaurantId: String(r.restaurant_id),
      restaurantName: String(r.restaurant_name),
      dietType: String(r.diet_type) as CartItemDTO['dietType'],
      isJainFriendly: r.is_jain_friendly === null || r.is_jain_friendly === undefined ? null : Number(r.is_jain_friendly) === 1,
      spiceLevel: String(r.spice_level),
      allergens: safeNullableJsonArray(r.allergens_json),
      quantity: Number(r.quantity),
      unitPrice: livePrice,
      lineTotal: Math.round(livePrice * Number(r.quantity) * 100) / 100,
      notes: String(r.notes || ''),
    };
  });

  const subtotal = Math.round(items.reduce((sum, i) => sum + i.lineTotal, 0) * 100) / 100;
  let distanceKm = 0;
  let etaMinutes = 0;
  let restaurantName: string | null = null;
  let restaurantOpen: boolean | null = null;

  if (rows.length > 0) {
    const first = rows[0];
    restaurantName = String(first.restaurant_name);
    restaurantOpen = Number(first.restaurant_open) === 1;
    distanceKm = haversineDistanceKm(user.latitude, user.longitude, Number(first.r_lat), Number(first.r_lng));
    const maxPrep = Math.max(...rows.map((r) => Number(r.prep_time_min || first.avg_prep_time_min || 18)));
    etaMinutes = calculateDeliveryEta(maxPrep, distanceKm);
  }

  const taxes = Math.round(subtotal * CONFIG.TAX_RATE * 100) / 100;
  const deliveryFee = calculateDeliveryFee(subtotal, distanceKm);
  const total = Math.round((subtotal + taxes + deliveryFee) * 100) / 100;
  const budgetEval = evaluateBudget(total, user.defaultBudget);

  return {
    cartId: cart.id,
    userId,
    restaurantId: rows.length > 0 ? String(rows[0].restaurant_id) : null,
    restaurantName,
    restaurantOpen,
    version: cart.version,
    items,
    itemCount: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    taxes,
    deliveryFee,
    total,
    distanceKm,
    etaMinutes,
    budgetExceeded: budgetEval.budgetExceeded,
    requiresHighValueAck: budgetEval.requiresHighValueAck,
    freeDeliveryThreshold: CONFIG.FREE_DELIVERY_THRESHOLD,
  };
}

export async function viewCart(userId: string, db?: DbClient): Promise<CartDTO> {
  const client = db ?? (await getDb());
  return viewCartInternal(userId, client);
}

export async function addToCart(
  userId: string,
  input: {
    dishId: string;
    quantity?: number;
    notes?: string;
    replaceCart?: boolean;
  },
  db?: DbClient
): Promise<CartDTO> {
  const rawQty = Number(input.quantity ?? 1);
  if (!Number.isFinite(rawQty) || rawQty < 1) {
    throw new CommerceError('Quantity must be a positive integer between 1 and 20.', 400, 'INVALID_QUANTITY');
  }
  const quantity = Math.max(1, Math.min(20, Math.floor(rawQty)));
  const client = db ?? (await getDb());
  const user = await getUserProfile(userId, client);

  const dishRow = await client.get<Record<string, unknown>>(
    `SELECT d.*, r.is_open as restaurant_open, r.name as restaurant_name, r.is_veg_only as restaurant_is_veg_only
     FROM dishes d
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE d.id = ?`,
    [input.dishId]
  );

  if (!dishRow) {
    throw new CommerceError(`Dish "${input.dishId}" not found.`, 404, 'DISH_NOT_FOUND');
  }

  if (Number(dishRow.restaurant_open) !== 1) {
    throw new CommerceError(
      `Cannot add items from "${dishRow.restaurant_name}" because the restaurant is currently closed.`,
      400,
      'RESTAURANT_CLOSED'
    );
  }

  const dish = mapDishRow(dishRow);

  const safety = validateDishSafety(
    {
      diet: user.diet,
      allergens: user.allergens,
      defaultBudget: user.defaultBudget,
    },
    {
      id: dish.id,
      name: dish.name,
      dietType: dish.dietType,
      isJainFriendly: dish.isJainFriendly,
      allergens: dish.allergens,
      price: dish.price,
      isAvailable: dish.isAvailable,
      restaurantIsVegOnly: Number(dishRow.restaurant_is_veg_only) === 1,
    }
  );

  if (!safety.allowed) {
    throw new CommerceError(safety.message, 400, safety.code, {
      dishId: dish.id,
      dishName: dish.name,
      matchedAllergens: safety.matchedAllergens,
    });
  }

  await client.transaction(async (tx) => {
    const cart = await ensureCart(userId, tx);

    if (input.replaceCart) {
      await tx.run('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
    } else if (cart.restaurant_id && cart.restaurant_id !== dish.restaurantId) {
      throw new CommerceError(
        'Your cart already contains items from another restaurant. Clear the cart or set replaceCart=true to switch.',
        409,
        'DIFFERENT_RESTAURANT'
      );
    }

    const existingItem = await tx.get<{ id: string; quantity: number }>(
      'SELECT id, quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?',
      [cart.id, dish.id]
    );

    if (existingItem) {
      const nextQty = Math.min(20, Number(existingItem.quantity) + quantity);
      await tx.run('UPDATE cart_items SET quantity = ?, unit_price = ?, notes = COALESCE(?, notes) WHERE id = ?', [
        nextQty,
        dish.price,
        input.notes ?? null,
        existingItem.id,
      ]);
    } else {
      await tx.run(
        `INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [`ci_${crypto.randomUUID()}`, cart.id, dish.id, quantity, dish.price, input.notes || '']
      );
    }

    await tx.run("UPDATE carts SET restaurant_id = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?", [
      dish.restaurantId,
      cart.id,
    ]);

    await invalidatePendingConfirmations(tx, cart.id, userId);
  });

  return viewCartInternal(userId, client);
}

export async function updateCartItemQuantity(
  userId: string,
  dishId: string,
  quantity: number,
  db?: DbClient
): Promise<CartDTO> {
  const client = db ?? (await getDb());
  const cart = await ensureCart(userId, client);
  const existing = await client.get<{ id: string }>(
    'SELECT id FROM cart_items WHERE cart_id = ? AND dish_id = ?',
    [cart.id, dishId]
  );

  if (!existing) {
    throw new CommerceError('Dish is not in your cart.', 404, 'ITEM_NOT_IN_CART');
  }

  if (!Number.isFinite(quantity)) {
    throw new CommerceError('Quantity must be a valid number.', 400, 'INVALID_QUANTITY');
  }

  let liveDishPrice: number | null = null;
  if (quantity > 0) {
    const user = await getUserProfile(userId, client);
    const dishRow = await client.get<Record<string, unknown>>(
      `SELECT d.*, r.is_open as restaurant_open, r.name as restaurant_name, r.is_veg_only as restaurant_is_veg_only
       FROM dishes d
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.id = ?`,
      [dishId]
    );
    if (!dishRow) {
      throw new CommerceError(`Dish "${dishId}" not found.`, 404, 'DISH_NOT_FOUND');
    }
    if (Number(dishRow.restaurant_open) !== 1) {
      throw new CommerceError(
        `Cannot update items from "${dishRow.restaurant_name}" because the restaurant is currently closed.`,
        400,
        'RESTAURANT_CLOSED'
      );
    }
    const dish = mapDishRow(dishRow);
    const check = validateDishSafety(
      { diet: user.diet, allergens: user.allergens, defaultBudget: user.defaultBudget },
      {
        id: dish.id,
        name: dish.name,
        dietType: dish.dietType,
        isJainFriendly: dish.isJainFriendly,
        allergens: dish.allergens,
        price: dish.price,
        isAvailable: dish.isAvailable,
        restaurantIsVegOnly: Number(dishRow.restaurant_is_veg_only) === 1,
      }
    );
    if (!check.allowed) {
      throw new CommerceError(check.message, 400, check.code, { dishId: dish.id });
    }
    liveDishPrice = dish.price;
  }

  await client.transaction(async (tx) => {
    if (quantity <= 0) {
      await tx.run('DELETE FROM cart_items WHERE id = ?', [existing.id]);
    } else {
      await tx.run('UPDATE cart_items SET quantity = ?, unit_price = ? WHERE id = ?', [
        Math.min(20, Math.floor(quantity)),
        liveDishPrice,
        existing.id,
      ]);
    }
    const remaining = Number(
      (await tx.get<{ c: number }>('SELECT COUNT(*) as c FROM cart_items WHERE cart_id = ?', [cart.id]))?.c ?? 0
    );
    await tx.run(
      "UPDATE carts SET restaurant_id = CASE WHEN ? = 0 THEN NULL ELSE restaurant_id END, version = version + 1, updated_at = datetime('now') WHERE id = ?",
      [remaining, cart.id]
    );
    await invalidatePendingConfirmations(tx, cart.id, userId);
  });

  return viewCartInternal(userId, client);
}

export async function removeCartItem(userId: string, dishId: string, db?: DbClient): Promise<CartDTO> {
  return updateCartItemQuantity(userId, dishId, 0, db);
}

export async function clearCart(userId: string, db?: DbClient): Promise<CartDTO> {
  const client = db ?? (await getDb());
  const cart = await ensureCart(userId, client);
  await client.transaction(async (tx) => {
    await tx.run('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
    await tx.run("UPDATE carts SET restaurant_id = NULL, version = version + 1, updated_at = datetime('now') WHERE id = ?", [
      cart.id,
    ]);
    await invalidatePendingConfirmations(tx, cart.id, userId);
  });
  return viewCartInternal(userId, client);
}

// ---------- Preview & Order Placement (Confirmation ID Security) ----------

export async function previewOrder(userId: string, db?: DbClient): Promise<OrderPreviewDTO> {
  const client = db ?? (await getDb());
  const user = await getUserProfile(userId, client);
  const cart = await viewCartInternal(userId, client);

  if (cart.items.length === 0 || !cart.restaurantId) {
    throw new CommerceError('Your cart is empty. Add dishes before previewing an order.', 400, 'EMPTY_CART');
  }

  const restaurant = await getRestaurantDetails(cart.restaurantId, user, client);
  if (!restaurant.isOpen) {
    throw new CommerceError(
      `"${restaurant.name}" is currently closed and cannot accept orders.`,
      400,
      'RESTAURANT_CLOSED'
    );
  }

  for (const item of cart.items) {
    const dish = await getDishDetails(item.dishId, client);
    const check = validateDishSafety(
      {
        diet: user.diet,
        allergens: user.allergens,
        defaultBudget: user.defaultBudget,
      },
      {
        id: dish.id,
        name: dish.name,
        dietType: dish.dietType,
        isJainFriendly: dish.isJainFriendly,
        allergens: dish.allergens,
        price: dish.price,
        isAvailable: dish.isAvailable,
        restaurantIsVegOnly: restaurant.isVegOnly,
      }
    );
    if (!check.allowed) {
      throw new CommerceError(check.message, 400, check.code, { dishId: dish.id });
    }
  }

  const budgetEval = evaluateBudget(cart.total, user.defaultBudget);
  const warnings: string[] = [];
  if (budgetEval.budgetExceeded) {
    warnings.push(`Total ₹${cart.total.toFixed(2)} exceeds your default budget of ₹${user.defaultBudget.toFixed(2)}.`);
  }
  if (budgetEval.requiresHighValueAck) {
    warnings.push(
      `High-value order (> ₹${CONFIG.HIGH_VALUE_ORDER_THRESHOLD}): explicit additional confirmation is required before placing.`
    );
  }

  const confirmationId = `conf_${crypto.randomBytes(16).toString('hex')}`;
  const expiresAt = new Date(Date.now() + CONFIG.CONFIRMATION_TTL_MINUTES * 60 * 1000).toISOString();
  const snapshotHash = computeCartSnapshotHash(cart.restaurantId, cart.items);

  await client.transaction(async (tx) => {
    await invalidatePendingConfirmations(tx, cart.cartId, userId);
    await tx.run(
      `INSERT INTO order_confirmations (
         id, user_id, cart_id, cart_snapshot_hash, cart_version,
         subtotal, taxes, delivery_fee, total,
         requires_high_value_ack, budget_exceeded, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        confirmationId,
        userId,
        cart.cartId,
        snapshotHash,
        cart.version,
        cart.subtotal,
        cart.taxes,
        cart.deliveryFee,
        cart.total,
        budgetEval.requiresHighValueAck ? 1 : 0,
        budgetEval.budgetExceeded ? 1 : 0,
        expiresAt,
      ]
    );
  });

  return {
    ...cart,
    confirmationId,
    expiresAt,
    safetyChecksPassed: true,
    warnings,
  };
}

export async function placeOrder(
  userId: string,
  input: {
    confirmationId?: string;
    paymentMethod?: string;
    specialInstructions?: string;
    acknowledgeHighValue?: boolean;
    acknowledgeBudgetExceeded?: boolean;
  },
  db?: DbClient
): Promise<OrderDTO> {
  const confirmationId = (input.confirmationId || '').trim();
  if (!confirmationId) {
    throw new CommerceError(
      'Missing confirmation ID. Call preview_order first and obtain explicit user confirmation.',
      400,
      'MISSING_CONFIRMATION_ID'
    );
  }

  const client = db ?? (await getDb());
  const user = await getUserProfile(userId, client);

  let createdOrderId = '';
  let invalidatedError: CommerceError | null = null;

  // All reads and writes run strictly through `tx` to guarantee atomic BEGIN IMMEDIATE
  // isolation and prevent Turso write-lock deadlocks.
  await client.transaction(async (tx) => {
    const conf = await tx.get<Record<string, unknown>>(
      'SELECT * FROM order_confirmations WHERE id = ?',
      [confirmationId]
    );

    if (!conf) {
      throw new CommerceError('Invalid confirmation ID.', 400, 'INVALID_CONFIRMATION_ID');
    }
    if (String(conf.user_id) !== userId) {
      throw new CommerceError(
        'This confirmation ID does not belong to the authenticated user.',
        403,
        'CONFIRMATION_USER_MISMATCH'
      );
    }
    if (conf.used_at) {
      throw new CommerceError(
        'This confirmation ID has already been used. Single-use confirmation IDs cannot be reused.',
        409,
        'CONFIRMATION_ALREADY_USED'
      );
    }
    if (conf.invalidated_at) {
      throw new CommerceError(
        'This confirmation ID was invalidated because your cart or profile changed. Please call preview_order again.',
        409,
        'CONFIRMATION_INVALIDATED'
      );
    }
    if (parseUtcMs(String(conf.expires_at)) <= Date.now()) {
      throw new CommerceError(
        'This confirmation ID has expired. Please call preview_order again to generate a fresh confirmation.',
        400,
        'CONFIRMATION_EXPIRED'
      );
    }

    const cart = await viewCartInternal(userId, tx);
    if (cart.items.length === 0 || !cart.restaurantId) {
      throw new CommerceError('Your cart is empty.', 400, 'EMPTY_CART');
    }

    const currentSnapshotHash = computeCartSnapshotHash(cart.restaurantId, cart.items);
    if (Number(conf.cart_version) !== cart.version) {
      // Persist invalidation on commit rather than rolling it back!
      await tx.run("UPDATE order_confirmations SET invalidated_at = datetime('now') WHERE id = ?", [confirmationId]);
      invalidatedError = new CommerceError(
        'Cart contents changed after preview_order. Confirmation ID invalidated; please preview again.',
        409,
        'CART_CHANGED_AFTER_PREVIEW'
      );
      return;
    }
    if (
      String(conf.cart_snapshot_hash) !== currentSnapshotHash ||
      Math.abs(Number(conf.total) - cart.total) > 0.001 ||
      Math.abs(Number(conf.subtotal) - cart.subtotal) > 0.001
    ) {
      await tx.run("UPDATE order_confirmations SET invalidated_at = datetime('now') WHERE id = ?", [confirmationId]);
      invalidatedError = new CommerceError(
        'Dish prices or cart total changed after preview_order. Confirmation ID invalidated; please preview again.',
        409,
        'PRICE_CHANGED_AFTER_PREVIEW'
      );
      return;
    }

    const restaurant = await getRestaurantDetails(cart.restaurantId, user, tx);
    if (!restaurant.isOpen) {
      throw new CommerceError(
        `"${restaurant.name}" is currently closed. Orders are rejected while closed.`,
        400,
        'RESTAURANT_CLOSED'
      );
    }

    for (const item of cart.items) {
      const dish = await getDishDetails(item.dishId, tx);
      if (Math.abs(dish.price - item.unitPrice) > 0.001) {
        await tx.run("UPDATE order_confirmations SET invalidated_at = datetime('now') WHERE id = ?", [confirmationId]);
        invalidatedError = new CommerceError(
          `Price changed for "${dish.name}" after preview_order. Confirmation ID invalidated; please preview again.`,
          409,
          'PRICE_CHANGED_AFTER_PREVIEW'
        );
        return;
      }
      const check = validateDishSafety(
        {
          diet: user.diet,
          allergens: user.allergens,
          defaultBudget: user.defaultBudget,
        },
        {
          id: dish.id,
          name: dish.name,
          dietType: dish.dietType,
          isJainFriendly: dish.isJainFriendly,
          allergens: dish.allergens,
          price: dish.price,
          isAvailable: dish.isAvailable,
          restaurantIsVegOnly: restaurant.isVegOnly,
        }
      );
      if (!check.allowed) {
        throw new CommerceError(check.message, 400, check.code, { dishId: dish.id });
      }
    }

    if ((Number(conf.requires_high_value_ack) === 1 || cart.total > CONFIG.HIGH_VALUE_ORDER_THRESHOLD) && !input.acknowledgeHighValue) {
      throw new CommerceError(
        `Order total ₹${cart.total.toFixed(2)} exceeds ₹${CONFIG.HIGH_VALUE_ORDER_THRESHOLD}. Explicit additional high-value confirmation is required.`,
        400,
        'HIGH_VALUE_CONFIRMATION_REQUIRED'
      );
    }
    if ((Number(conf.budget_exceeded) === 1 || cart.total > user.defaultBudget) && !input.acknowledgeBudgetExceeded) {
      throw new CommerceError(
        `Order total ₹${cart.total.toFixed(2)} exceeds your default budget of ₹${user.defaultBudget.toFixed(2)}. Explicit budget override confirmation is required.`,
        400,
        'BUDGET_EXCEEDED'
      );
    }

    // Consume confirmation ID atomically (single-use & not invalidated)
    const updateConf = await tx.run(
      "UPDATE order_confirmations SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL",
      [confirmationId]
    );
    if (updateConf.changes === 0) {
      throw new CommerceError('Confirmation ID has already been consumed or invalidated.', 409, 'CONFIRMATION_ALREADY_USED');
    }

    const ALLOWED_PAYMENT_METHODS = new Set(['COD', 'UPI', 'CARD', 'WALLET']);
    const normalizedPayment = String(input.paymentMethod || 'COD').trim().toUpperCase();
    const paymentMethod = ALLOWED_PAYMENT_METHODS.has(normalizedPayment) ? normalizedPayment : 'COD';
    const specialInstructions = String(input.specialInstructions || '').slice(0, 500);

    createdOrderId = `ord_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    await tx.run(
      `INSERT INTO orders (
         id, user_id, restaurant_id, restaurant_name, confirmation_id, status,
         subtotal, taxes, delivery_fee, total, delivery_address, delivery_city,
         eta_minutes, distance_km, payment_method, special_instructions
       ) VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        createdOrderId,
        userId,
        restaurant.id,
        restaurant.name,
        confirmationId,
        cart.subtotal,
        cart.taxes,
        cart.deliveryFee,
        cart.total,
        user.address,
        user.city,
        cart.etaMinutes,
        cart.distanceKm,
        paymentMethod,
        specialInstructions,
      ]
    );

    for (const item of cart.items) {
      await tx.run(
        `INSERT INTO order_items (
           id, order_id, dish_id, dish_name, diet_type, spice_level, quantity, unit_price, line_total
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `oi_${crypto.randomUUID()}`,
          createdOrderId,
          item.dishId,
          item.dishName,
          item.dietType,
          item.spiceLevel,
          item.quantity,
          item.unitPrice,
          item.lineTotal,
        ]
      );
    }

    await tx.run(
      `INSERT INTO order_status_history (id, order_id, status, note)
       VALUES (?, ?, 'PLACED', ?)`,
      [`osh_${crypto.randomUUID()}`, createdOrderId, `Order placed with ${restaurant.name}`]
    );

    await tx.run('DELETE FROM cart_items WHERE cart_id = ?', [cart.cartId]);
    await tx.run("UPDATE carts SET restaurant_id = NULL, version = version + 1, updated_at = datetime('now') WHERE id = ?", [
      cart.cartId,
    ]);

    await tx.run(
      `INSERT INTO user_memory (id, user_id, memory_key, memory_value, updated_at)
       VALUES (?, ?, 'last_restaurant', ?, datetime('now'))
       ON CONFLICT(user_id, memory_key) DO UPDATE SET memory_value = excluded.memory_value, updated_at = datetime('now')`,
      [`mem_${crypto.randomUUID()}`, userId, restaurant.name]
    );

    const firstSpice = cart.items[0]?.spiceLevel || 'medium';
    await tx.run(
      `INSERT INTO user_memory (id, user_id, memory_key, memory_value, updated_at)
       VALUES (?, ?, 'recent_spice', ?, datetime('now'))
       ON CONFLICT(user_id, memory_key) DO UPDATE SET memory_value = excluded.memory_value, updated_at = datetime('now')`,
      [`mem_${crypto.randomUUID()}`, userId, firstSpice]
    );

    await tx.run(
      `INSERT INTO user_memory (id, user_id, memory_key, memory_value, updated_at)
       VALUES (?, ?, 'last_order_summary', ?, datetime('now'))
       ON CONFLICT(user_id, memory_key) DO UPDATE SET memory_value = excluded.memory_value, updated_at = datetime('now')`,
      [
        `mem_${crypto.randomUUID()}`,
        userId,
        `${cart.items.map((i) => `${i.quantity}x ${i.dishName}`).join(', ')} from ${restaurant.name} (₹${cart.total.toFixed(2)})`,
      ]
    );
  });

  if (invalidatedError) {
    throw invalidatedError;
  }

  const order = await getOrder(userId, createdOrderId, client);
  orderEventBus.emitOrderUpdate({
    orderId: order.id,
    userId,
    status: order.status,
    note: `Order placed with ${order.restaurantName}`,
    updatedAt: order.updatedAt,
  });
  return order;
}

async function hydrateOrder(row: Record<string, unknown>, db: DbExecutor): Promise<OrderDTO> {
  const orderId = String(row.id);
  const itemRows = await db.all<Record<string, unknown>>(
    'SELECT * FROM order_items WHERE order_id = ?',
    [orderId]
  );
  const items = itemRows.map((i) => ({
    id: String(i.id),
    dishId: String(i.dish_id),
    dishName: String(i.dish_name),
    dietType: String(i.diet_type),
    spiceLevel: String(i.spice_level),
    quantity: Number(i.quantity),
    unitPrice: Number(i.unit_price),
    lineTotal: Number(i.line_total),
  }));

  const historyRows = await db.all<Record<string, unknown>>(
    'SELECT status, note, created_at FROM order_status_history WHERE order_id = ? ORDER BY created_at ASC, rowid ASC',
    [orderId]
  );
  const history = historyRows.map((h) => ({
    status: String(h.status),
    note: String(h.note),
    createdAt: String(h.created_at),
  }));

  const status = String(row.status) as OrderStatus;
  const idx = ORDER_STATUS_SEQUENCE.indexOf(status as (typeof ORDER_STATUS_SEQUENCE)[number]);
  const nextStatus =
    idx >= 0 && idx < ORDER_STATUS_SEQUENCE.length - 1 ? ORDER_STATUS_SEQUENCE[idx + 1] : null;

  return {
    id: orderId,
    userId: String(row.user_id),
    restaurantId: String(row.restaurant_id),
    restaurantName: String(row.restaurant_name),
    confirmationId: String(row.confirmation_id),
    status,
    subtotal: Number(row.subtotal),
    taxes: Number(row.taxes),
    deliveryFee: Number(row.delivery_fee),
    total: Number(row.total),
    deliveryAddress: String(row.delivery_address),
    deliveryCity: String(row.delivery_city),
    etaMinutes: Number(row.eta_minutes),
    distanceKm: Number(row.distance_km),
    paymentMethod: String(row.payment_method),
    specialInstructions: String(row.special_instructions || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    items,
    history,
    cancellable: CANCELLABLE_STATUSES.has(status),
    nextStatus,
  };
}

export async function listOrders(userId: string, db?: DbClient): Promise<OrderDTO[]> {
  const client = db ?? (await getDb());
  const rows = await client.all<Record<string, unknown>>(
    'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC',
    [userId]
  );
  const results: OrderDTO[] = [];
  for (const r of rows) {
    results.push(await hydrateOrder(r, client));
  }
  return results;
}

export async function getOrder(userId: string, orderId: string, db?: DbExecutor): Promise<OrderDTO> {
  const client = db ?? (await getDb());
  const row = await client.get<Record<string, unknown>>(
    'SELECT * FROM orders WHERE id = ?',
    [orderId]
  );
  if (!row) {
    throw new CommerceError(`Order "${orderId}" not found.`, 404, 'ORDER_NOT_FOUND');
  }
  if (String(row.user_id) !== userId) {
    throw new CommerceError('You are not authorized to access this order.', 403, 'FORBIDDEN');
  }
  return hydrateOrder(row, client);
}

export async function trackOrder(userId: string, orderId?: string, db?: DbClient): Promise<OrderDTO> {
  const client = db ?? (await getDb());
  if (orderId && orderId.trim()) {
    return getOrder(userId, orderId.trim(), client);
  }
  const latest = await client.get<{ id: string }>(
    'SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    [userId]
  );
  if (!latest) {
    throw new CommerceError('You have no orders yet.', 404, 'NO_ORDERS');
  }
  return getOrder(userId, String(latest.id), client);
}

export async function cancelOrder(
  userId: string,
  orderId?: string,
  reason = 'Cancelled by customer',
  db?: DbClient
): Promise<OrderDTO> {
  const client = db ?? (await getDb());
  const order = await trackOrder(userId, orderId, client);
  await client.transaction(async (tx) => {
    const fresh = await tx.get<{ status: string }>(
      'SELECT status FROM orders WHERE id = ? AND user_id = ?',
      [order.id, userId]
    );
    if (!fresh) {
      throw new CommerceError(`Order "${order.id}" not found.`, 404, 'ORDER_NOT_FOUND');
    }
    if (!CANCELLABLE_STATUSES.has(fresh.status)) {
      throw new CommerceError(
        `Order ${order.id} cannot be cancelled because its status is ${fresh.status}.`,
        400,
        'ORDER_NOT_CANCELLABLE'
      );
    }
    const upd = await tx.run(
      "UPDATE orders SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ? AND user_id = ? AND status IN ('PLACED', 'ACCEPTED')",
      [order.id, userId]
    );
    if (upd.changes === 0) {
      throw new CommerceError(`Order ${order.id} cannot be cancelled in its current state.`, 400, 'ORDER_NOT_CANCELLABLE');
    }
    await tx.run(
      'INSERT INTO order_status_history (id, order_id, status, note) VALUES (?, ?, ?, ?)',
      [`osh_${crypto.randomUUID()}`, order.id, 'CANCELLED', reason]
    );
  });

  const updated = await getOrder(userId, order.id, client);
  orderEventBus.emitOrderUpdate({
    orderId: updated.id,
    userId,
    status: updated.status,
    note: reason,
    updatedAt: updated.updatedAt,
  });
  return updated;
}

const STATUS_NOTES: Record<string, string> = {
  ACCEPTED: 'Restaurant confirmed your order and started prep.',
  PREPARING: 'Chef is cooking your dishes fresh.',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order and is on the way.',
  DELIVERED: 'Order delivered. Enjoy your meal!',
};

export async function advanceOrderStatus(userId: string, orderId: string, db?: DbClient): Promise<OrderDTO> {
  const client = db ?? (await getDb());
  let next: OrderStatus = 'ACCEPTED';
  let note = '';

  await client.transaction(async (tx) => {
    const fresh = await getOrder(userId, orderId, tx);
    if (!fresh.nextStatus) {
      throw new CommerceError(`Order ${fresh.id} is already in terminal state ${fresh.status}.`, 400, 'ORDER_TERMINAL');
    }
    next = fresh.nextStatus;
    note = STATUS_NOTES[next] || `Order moved to ${next}.`;
    const upd = await tx.run(
      "UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND status = ?",
      [next, fresh.id, userId, fresh.status]
    );
    if (upd.changes === 0) {
      throw new CommerceError(`Order ${fresh.id} status changed concurrently.`, 409, 'ORDER_STATE_CONFLICT');
    }
    await tx.run(
      'INSERT INTO order_status_history (id, order_id, status, note) VALUES (?, ?, ?, ?)',
      [`osh_${crypto.randomUUID()}`, fresh.id, next, note]
    );
  });

  const updated = await getOrder(userId, orderId, client);
  orderEventBus.emitOrderUpdate({
    orderId: updated.id,
    userId,
    status: updated.status,
    note,
    updatedAt: updated.updatedAt,
  });
  return updated;
}

// ---------- Memory & Time-Based Recommendations (G2 & Bonus D) ----------

export async function getUserMemorySummary(
  userId: string,
  db?: DbClient
): Promise<{
  lastRestaurant: string | null;
  recentSpice: string | null;
  lastOrderSummary: string | null;
  totalOrders: number;
  favoriteCuisine: string | null;
}> {
  const client = db ?? (await getDb());
  const memRows = await client.all<{ memory_key: string; memory_value: string }>(
    'SELECT memory_key, memory_value FROM user_memory WHERE user_id = ?',
    [userId]
  );
  const memMap = new Map(memRows.map((r) => [r.memory_key, r.memory_value]));

  const countRow = await client.get<{ c: number }>(
    "SELECT COUNT(*) as c FROM orders WHERE user_id = ? AND status != 'CANCELLED'",
    [userId]
  );

  const favCuisineRow = await client.get<{ cuisine: string; cnt: number }>(
    `SELECT r.cuisine, COUNT(*) as cnt
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = ? AND o.status != 'CANCELLED'
     GROUP BY r.cuisine
     ORDER BY cnt DESC
     LIMIT 1`,
    [userId]
  );

  return {
    lastRestaurant: memMap.get('last_restaurant') || null,
    recentSpice: memMap.get('recent_spice') || null,
    lastOrderSummary: memMap.get('last_order_summary') || null,
    totalOrders: Number(countRow?.c ?? 0),
    favoriteCuisine: favCuisineRow?.cuisine || null,
  };
}

export async function getTimeBasedRecommendations(
  user?: UserProfile,
  localHourInput?: number,
  db?: DbClient
): Promise<{
  mealPeriod: 'Breakfast' | 'Lunch' | 'Evening Snacks' | 'Dinner';
  headline: string;
  dishes: DishDTO[];
}> {
  const client = db ?? (await getDb());
  const hour =
    typeof localHourInput === 'number' && Number.isFinite(localHourInput) ? localHourInput : new Date().getHours();
  let mealPeriod: 'Breakfast' | 'Lunch' | 'Evening Snacks' | 'Dinner' = 'Dinner';
  let headline = 'Warm dinner plates ready to order';
  let preferredCategories = ['biryani', 'paneer', 'thali', 'mains', 'noodles', 'bowls'];

  if (hour >= 6 && hour < 11) {
    mealPeriod = 'Breakfast';
    headline = 'Crisp morning tiffins and light starts';
    preferredCategories = ['dosa', 'idli', 'breakfast', 'tiffin'];
  } else if (hour >= 11 && hour < 16) {
    mealPeriod = 'Lunch';
    headline = 'Balanced midday bowls and thalis';
    preferredCategories = ['thali', 'biryani', 'bowls', 'combos', 'mains'];
  } else if (hour >= 16 && hour < 19) {
    mealPeriod = 'Evening Snacks';
    headline = 'Quick evening bites and hot snacks';
    preferredCategories = ['chaat', 'snacks', 'rolls', 'appetizers', 'idli'];
  }

  const cityFilter = user?.city || '';
  const rows = await client.all<Record<string, unknown>>(
    `SELECT d.*, r.name as restaurant_name, r.city as r_city, r.is_open as r_open, r.is_veg_only as r_is_veg_only
     FROM dishes d
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE r.is_open = 1 AND d.is_available = 1
     ${cityFilter ? 'AND LOWER(r.city) = LOWER(?)' : ''}
     ORDER BY d.is_bestseller DESC, d.rating DESC`,
    cityFilter ? [cityFilter] : []
  );

  const candidates = rows
    .filter((row) => {
      const d = mapDishRow(row);
      const isVegOnlyRest = Boolean(row.r_is_veg_only);
      if (isVegOnlyRest && d.dietType !== 'veg') return false;
      if (!user) return d.dietType !== 'unknown';
      return validateDishSafety(
        { diet: user.diet, allergens: user.allergens, defaultBudget: user.defaultBudget },
        {
          id: d.id,
          name: d.name,
          dietType: d.dietType,
          isJainFriendly: d.isJainFriendly,
          allergens: d.allergens,
          price: d.price,
          isAvailable: d.isAvailable,
          restaurantIsVegOnly: isVegOnlyRest,
        }
      ).allowed;
    })
    .map(mapDishRow);

  const prioritized = [
    ...candidates.filter((d) =>
      preferredCategories.some(
        (cat) => d.category.toLowerCase().includes(cat) || d.name.toLowerCase().includes(cat)
      )
    ),
    ...candidates.filter(
      (d) =>
        !preferredCategories.some(
          (cat) => d.category.toLowerCase().includes(cat) || d.name.toLowerCase().includes(cat)
        )
    ),
  ];

  return {
    mealPeriod,
    headline,
    dishes: prioritized.slice(0, 6),
  };
}

// ---------- Group Orders (Bonus C) ----------

export interface GroupOrderDTO {
  id: string;
  shareCode: string;
  organizerUserId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  title: string;
  status: string;
  placedOrderId: string | null;
  items: Array<{
    id: string;
    userId: string;
    memberName: string;
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  subtotal: number;
  createdAt: string;
}

export async function createGroupOrder(
  userId: string,
  title: string,
  restaurantId?: string,
  db?: DbClient
): Promise<GroupOrderDTO> {
  const client = db ?? (await getDb());
  const id = `grp_${crypto.randomUUID()}`;
  const shareCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  if (restaurantId) {
    await getRestaurantDetails(restaurantId, undefined, client);
  }
  await client.run(
    `INSERT INTO group_orders (id, share_code, organizer_user_id, restaurant_id, title, status)
     VALUES (?, ?, ?, ?, ?, 'OPEN')`,
    [id, shareCode, userId, restaurantId || null, title.trim() || 'Team Lunch Order']
  );
  return getGroupOrderByCode(shareCode, client);
}

export async function listUserGroupOrders(userId: string, db?: DbClient): Promise<GroupOrderDTO[]> {
  const client = db ?? (await getDb());
  const rows = await client.all<{ share_code: string }>(
    `SELECT DISTINCT g.share_code
     FROM group_orders g
     LEFT JOIN group_order_items gi ON gi.group_order_id = g.id
     WHERE g.organizer_user_id = ? OR gi.user_id = ?
     ORDER BY g.created_at DESC`,
    [userId, userId]
  );

  const results: GroupOrderDTO[] = [];
  for (const r of rows) {
    results.push(await getGroupOrderByCode(r.share_code, client));
  }
  return results;
}

export async function getGroupOrderByCode(shareCode: string, db?: DbClient): Promise<GroupOrderDTO> {
  const client = db ?? (await getDb());
  const row = await client.get<Record<string, unknown>>(
    `SELECT g.*, r.name as restaurant_name
     FROM group_orders g
     LEFT JOIN restaurants r ON r.id = g.restaurant_id
     WHERE UPPER(g.share_code) = UPPER(?)`,
    [shareCode.trim()]
  );

  if (!row) {
    throw new CommerceError(`Group order "${shareCode}" not found.`, 404, 'GROUP_NOT_FOUND');
  }

  const itemRows = await client.all<Record<string, unknown>>(
    `SELECT gi.*, d.name as dish_name
     FROM group_order_items gi
     JOIN dishes d ON d.id = gi.dish_id
     WHERE gi.group_order_id = ?
     ORDER BY gi.added_at ASC`,
    [String(row.id)]
  );
  const items = itemRows.map((i) => ({
    id: String(i.id),
    userId: String(i.user_id),
    memberName: String(i.member_name),
    dishId: String(i.dish_id),
    dishName: String(i.dish_name),
    quantity: Number(i.quantity),
    unitPrice: Number(i.unit_price),
    lineTotal: Math.round(Number(i.unit_price) * Number(i.quantity) * 100) / 100,
  }));

  return {
    id: String(row.id),
    shareCode: String(row.share_code),
    organizerUserId: String(row.organizer_user_id),
    restaurantId: row.restaurant_id ? String(row.restaurant_id) : null,
    restaurantName: row.restaurant_name ? String(row.restaurant_name) : null,
    title: String(row.title),
    status: String(row.status),
    placedOrderId: row.placed_order_id ? String(row.placed_order_id) : null,
    items,
    subtotal: Math.round(items.reduce((s, i) => s + i.lineTotal, 0) * 100) / 100,
    createdAt: String(row.created_at),
  };
}

export async function addGroupOrderItem(
  userId: string,
  shareCode: string,
  dishId: string,
  quantity = 1,
  db?: DbClient
): Promise<GroupOrderDTO> {
  const client = db ?? (await getDb());
  const user = await getUserProfile(userId, client);
  const group = await getGroupOrderByCode(shareCode, client);
  if (group.status !== 'OPEN') {
    throw new CommerceError('This group order is no longer open.', 400, 'GROUP_CLOSED');
  }
  const dish = await getDishDetails(dishId, client);
  const restaurant = await getRestaurantDetails(dish.restaurantId, user, client);
  if (!restaurant.isOpen) {
    throw new CommerceError(`"${restaurant.name}" is currently closed.`, 400, 'RESTAURANT_CLOSED');
  }
  if (group.restaurantId && group.restaurantId !== dish.restaurantId) {
    throw new CommerceError(
      `This group order is locked to ${group.restaurantName}. Please pick a dish from the same restaurant.`,
      409,
      'GROUP_RESTAURANT_MISMATCH'
    );
  }

  const safety = validateDishSafety(
    { diet: user.diet, allergens: user.allergens, defaultBudget: user.defaultBudget },
    {
      id: dish.id,
      name: dish.name,
      dietType: dish.dietType,
      isJainFriendly: dish.isJainFriendly,
      allergens: dish.allergens,
      price: dish.price,
      isAvailable: dish.isAvailable,
      restaurantIsVegOnly: restaurant.isVegOnly,
    }
  );
  if (!safety.allowed) {
    throw new CommerceError(safety.message, 400, safety.code);
  }

  await client.transaction(async (tx) => {
    if (!group.restaurantId) {
      await tx.run("UPDATE group_orders SET restaurant_id = ?, updated_at = datetime('now') WHERE id = ?", [
        dish.restaurantId,
        group.id,
      ]);
    }
    const safeQty = Number.isFinite(quantity) ? Math.max(1, Math.min(20, Math.floor(quantity))) : 1;
    await tx.run(
      `INSERT INTO group_order_items (id, group_order_id, user_id, member_name, dish_id, quantity, unit_price)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [`goi_${crypto.randomUUID()}`, group.id, userId, user.name, dish.id, safeQty, dish.price]
    );
  });

  return getGroupOrderByCode(shareCode, client);
}

export async function loadGroupOrderIntoOrganizerCart(
  organizerUserId: string,
  shareCode: string,
  db?: DbClient
): Promise<CartDTO> {
  const client = db ?? (await getDb());
  const group = await getGroupOrderByCode(shareCode, client);
  if (group.organizerUserId !== organizerUserId) {
    throw new CommerceError('Only the group organizer can move this shared order to checkout.', 403, 'FORBIDDEN');
  }
  if (group.items.length === 0) {
    throw new CommerceError('Group order has no items yet.', 400, 'EMPTY_GROUP');
  }

  await clearCart(organizerUserId, client);
  const qtyByDish = new Map<string, number>();
  for (const item of group.items) {
    qtyByDish.set(item.dishId, (qtyByDish.get(item.dishId) || 0) + item.quantity);
  }
  for (const [dishId, qty] of qtyByDish.entries()) {
    await addToCart(
      organizerUserId,
      { dishId, quantity: qty, notes: `Group order ${group.shareCode}`, replaceCart: false },
      client
    );
  }

  return viewCartInternal(organizerUserId, client);
}

export async function removeGroupOrderItem(
  userId: string,
  shareCode: string,
  itemId: string,
  db?: DbClient
): Promise<GroupOrderDTO> {
  const client = db ?? (await getDb());
  const group = await getGroupOrderByCode(shareCode, client);
  if (group.status !== 'OPEN') {
    throw new CommerceError('This group order is no longer open.', 400, 'GROUP_CLOSED');
  }
  const item = group.items.find((i) => i.id === itemId);
  if (!item) {
    throw new CommerceError('Group order item not found.', 404, 'GROUP_ITEM_NOT_FOUND');
  }
  if (item.userId !== userId && group.organizerUserId !== userId) {
    throw new CommerceError('You can only remove your own items from this group order.', 403, 'FORBIDDEN');
  }
  await client.run('DELETE FROM group_order_items WHERE id = ? AND group_order_id = ?', [itemId, group.id]);
  return getGroupOrderByCode(shareCode, client);
}

export async function reorderPastOrder(
  userId: string,
  orderId: string,
  db?: DbClient
): Promise<{ cart: CartDTO; addedCount: number; skippedItems: Array<{ dishName: string; reason: string }> }> {
  const client = db ?? (await getDb());
  const order = await getOrder(userId, orderId, client);
  const restaurant = await getRestaurantDetails(order.restaurantId, undefined, client);
  if (!restaurant.isOpen) {
    throw new CommerceError(`"${restaurant.name}" is currently closed and cannot be reordered.`, 400, 'RESTAURANT_CLOSED');
  }

  await clearCart(userId, client);
  let addedCount = 0;
  const skippedItems: Array<{ dishName: string; reason: string }> = [];

  for (const item of order.items) {
    try {
      await addToCart(
        userId,
        { dishId: item.dishId, quantity: item.quantity, notes: `Reorder of ${order.id}`, replaceCart: false },
        client
      );
      addedCount += item.quantity;
    } catch (err) {
      skippedItems.push({
        dishName: item.dishName,
        reason: err instanceof Error ? err.message : 'Item unavailable or unsafe under your current profile.',
      });
    }
  }

  if (addedCount === 0) {
    throw new CommerceError(
      'None of the items from this past order can be safely added right now.',
      400,
      'REORDER_EMPTY'
    );
  }

  const cart = await viewCartInternal(userId, client);
  return { cart, addedCount, skippedItems };
}
