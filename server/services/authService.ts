import crypto from 'crypto';
import { CITY_COORDINATES, CONFIG, DietPreference, SUPPORTED_DIETS } from '../config.ts';
import { DbClient, DbExecutor, getDb } from '../db/index.ts';
import { parseUtcMs } from './guardrails.ts';

export interface UserProfile {
  userId: string;
  email: string;
  name: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  diet: DietPreference;
  allergens: string[];
  defaultBudget: number;
  spicePreference: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
}

export interface AuthResult {
  token: string;
  user: UserProfile;
}

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 401, code = 'UNAUTHORIZED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) {
      resolve(false);
      return;
    }
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) {
        resolve(false);
        return;
      }
      const keyBuf = Buffer.from(keyHex, 'hex');
      if (keyBuf.length !== derivedKey.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(keyBuf, derivedKey));
    });
  });
}

function hashToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', CONFIG.TOKEN_PEPPER)
    .update(rawToken)
    .digest('hex');
}

function lookupCityCoords(city: string): { lat: number; lng: number } {
  const key = city.trim().toLowerCase();
  return CITY_COORDINATES[key] || CITY_COORDINATES.bangalore;
}

export function normalizeAllergens(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const cleaned = new Set<string>();
  for (const item of input) {
    const val = String(item ?? '').trim().toLowerCase();
    if (val) cleaned.add(val);
  }
  return Array.from(cleaned);
}

async function createSessionToken(db: DbExecutor, userId: string, label = 'web'): Promise<string> {
  const rawToken = `tg_${crypto.randomBytes(32).toString('base64url')}`;
  const tokenHash = hashToken(rawToken);
  const id = `sess_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + CONFIG.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  await db.run(
    `INSERT INTO sessions (id, user_id, token_hash, label, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, userId, tokenHash, label, expiresAt]
  );

  return rawToken;
}

export async function getUserProfile(userId: string, db?: DbExecutor): Promise<UserProfile> {
  const client = db ?? (await getDb());
  const row = await client.get<{
    id: string;
    email: string;
    name: string;
    address: string;
    city: string;
    latitude: number;
    longitude: number;
    diet: DietPreference;
    allergens_json: string;
    default_budget: number;
    spice_preference: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
  }>(
    `SELECT u.id, u.email, u.name, p.address, p.city, p.latitude, p.longitude,
            p.diet, p.allergens_json, p.default_budget, p.spice_preference
     FROM users u
     JOIN user_profiles p ON p.user_id = u.id
     WHERE u.id = ?`,
    [userId]
  );

  if (!row) {
    throw new AuthError('User profile not found', 404, 'NOT_FOUND');
  }

  let allergens: string[] = [];
  try {
    const parsed = JSON.parse(row.allergens_json);
    if (Array.isArray(parsed)) allergens = parsed.map(String);
  } catch {
    allergens = [];
  }

  return {
    userId: row.id,
    email: row.email,
    name: row.name,
    address: row.address,
    city: row.city,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    diet: row.diet,
    allergens,
    defaultBudget: Number(row.default_budget),
    spicePreference: row.spice_preference,
  };
}

export async function signupUser(
  input: {
    email: string;
    password: string;
    name: string;
    city?: string;
    address?: string;
    diet?: DietPreference;
    allergens?: string[];
    defaultBudget?: number;
    spicePreference?: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
  },
  db?: DbClient
): Promise<AuthResult> {
  const client = db ?? (await getDb());
  const email = input.email.trim().toLowerCase();
  if (!email.includes('@')) {
    throw new AuthError('Please provide a valid email address.', 400, 'INVALID_EMAIL');
  }
  if (!input.password || input.password.length < 6) {
    throw new AuthError('Password must be at least 6 characters.', 400, 'WEAK_PASSWORD');
  }

  const existing = await client.get('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) {
    throw new AuthError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
  }

  const diet: DietPreference = input.diet && SUPPORTED_DIETS.includes(input.diet) ? input.diet : 'veg';
  const city = (input.city || 'Bangalore').trim();
  const coords = lookupCityCoords(city);
  const passwordHash = await hashPassword(input.password);
  const userId = `usr_${crypto.randomUUID()}`;
  const cartId = `cart_${crypto.randomUUID()}`;
  const allergens = normalizeAllergens(input.allergens);
  const defaultBudget =
    Number.isFinite(input.defaultBudget) && (input.defaultBudget as number) > 0
      ? Number(input.defaultBudget)
      : 500;
  const spice = input.spicePreference || 'medium';

  await client.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO users (id, email, password_hash, name)
       VALUES (?, ?, ?, ?)`,
      [userId, email, passwordHash, input.name.trim() || email.split('@')[0]]
    );

    await tx.run(
      `INSERT INTO user_profiles (
         user_id, address, city, latitude, longitude, diet, allergens_json, default_budget, spice_preference
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        (input.address || `Central ${city}`).trim(),
        city,
        coords.lat,
        coords.lng,
        diet,
        JSON.stringify(allergens),
        defaultBudget,
        spice,
      ]
    );

    await tx.run('INSERT INTO carts (id, user_id) VALUES (?, ?)', [cartId, userId]);
  });

  const token = await createSessionToken(client, userId, 'web_signup');
  return { token, user: await getUserProfile(userId, client) };
}

export async function loginUser(
  emailRaw: string,
  password: string,
  db?: DbClient
): Promise<AuthResult> {
  const client = db ?? (await getDb());
  const email = emailRaw.trim().toLowerCase();
  const row = await client.get<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = ?',
    [email]
  );

  if (!row) {
    throw new AuthError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }
  const ok = await verifyPassword(password, row.password_hash);
  if (!ok) {
    throw new AuthError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  const token = await createSessionToken(client, row.id, 'web_login');
  return { token, user: await getUserProfile(row.id, client) };
}

export async function logoutToken(rawToken: string, db?: DbClient): Promise<void> {
  if (!rawToken) return;
  const client = db ?? (await getDb());
  const tokenHash = hashToken(rawToken);
  await client.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}

export async function authenticateBearerToken(
  rawToken: string | undefined,
  db?: DbClient
): Promise<UserProfile> {
  if (!rawToken || !rawToken.trim()) {
    throw new AuthError('Missing Bearer authentication token.', 401, 'MISSING_TOKEN');
  }
  const client = db ?? (await getDb());
  const cleaned = rawToken.trim();
  const tokenHash = hashToken(cleaned);

  const session = await client.get<{ user_id: string; expires_at: string }>(
    'SELECT user_id, expires_at FROM sessions WHERE token_hash = ?',
    [tokenHash]
  );

  if (!session) {
    throw new AuthError('Invalid or revoked authentication token.', 401, 'INVALID_TOKEN');
  }

  if (parseUtcMs(session.expires_at) <= Date.now()) {
    await client.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    throw new AuthError('Authentication token has expired.', 401, 'TOKEN_EXPIRED');
  }

  return getUserProfile(session.user_id, client);
}

export function extractBearerFromHeader(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  const match = authHeader.trim().match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : undefined;
}

export async function updateUserProfile(
  userId: string,
  patch: {
    name?: string;
    address?: string;
    city?: string;
    latitude?: number;
    longitude?: number;
    diet?: DietPreference;
    allergens?: string[];
    defaultBudget?: number;
    spicePreference?: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
  },
  db?: DbClient
): Promise<UserProfile> {
  const client = db ?? (await getDb());
  const current = await getUserProfile(userId, client);
  const nextCity = patch.city ? patch.city.trim() : current.city;
  const cityChanged = nextCity.toLowerCase() !== current.city.toLowerCase();
  const fallbackCoords = cityChanged ? lookupCityCoords(nextCity) : { lat: current.latitude, lng: current.longitude };
  const nextLat = typeof patch.latitude === 'number' && Number.isFinite(patch.latitude) ? patch.latitude : fallbackCoords.lat;
  const nextLng = typeof patch.longitude === 'number' && Number.isFinite(patch.longitude) ? patch.longitude : fallbackCoords.lng;
  const nextDiet = patch.diet && SUPPORTED_DIETS.includes(patch.diet) ? patch.diet : current.diet;
  const nextAllergens = patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : current.allergens;
  const nextBudget =
    typeof patch.defaultBudget === 'number' && Number.isFinite(patch.defaultBudget) && patch.defaultBudget > 0
      ? patch.defaultBudget
      : current.defaultBudget;
  const nextSpice = patch.spicePreference || current.spicePreference;

  await client.transaction(async (tx) => {
    if (patch.name && patch.name.trim()) {
      await tx.run("UPDATE users SET name = ?, updated_at = datetime('now') WHERE id = ?", [
        patch.name.trim(),
        userId,
      ]);
    }

    await tx.run(
      `UPDATE user_profiles
       SET address = ?, city = ?, latitude = ?, longitude = ?, diet = ?,
           allergens_json = ?, default_budget = ?, spice_preference = ?, updated_at = datetime('now')
       WHERE user_id = ?`,
      [
        patch.address !== undefined ? patch.address.trim() : current.address,
        nextCity,
        nextLat,
        nextLng,
        nextDiet,
        JSON.stringify(nextAllergens),
        nextBudget,
        nextSpice,
        userId,
      ]
    );

    // Invalidate any pending confirmation IDs whenever safety profile changes
    await tx.run(
      `UPDATE order_confirmations
       SET invalidated_at = datetime('now')
       WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL`,
      [userId]
    );
  });

  return getUserProfile(userId, client);
}

/**
 * Required evaluation endpoint helper: POST /api/eval/token
 * Provisions a fresh isolated user with the requested dietary/allergen/city/budget
 * profile and returns a bearer token usable against both REST API and /mcp.
 */
export async function createEvalUserAndToken(
  input: {
    diet: DietPreference;
    allergens?: string[];
    city?: string;
    budget?: number;
    spicePreference?: 'mild' | 'medium' | 'spicy' | 'extra_spicy';
    name?: string;
  },
  db?: DbClient
): Promise<AuthResult> {
  if (!SUPPORTED_DIETS.includes(input.diet)) {
    throw new AuthError(`Unsupported diet "${input.diet}". Allowed: ${SUPPORTED_DIETS.join(', ')}`, 400, 'INVALID_DIET');
  }
  const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const randomPassword = crypto.randomBytes(18).toString('base64url');
  const email = `eval+${uniqueSuffix}@twiggy-eval.local`;

  return signupUser(
    {
      email,
      password: randomPassword,
      name: input.name || `Eval User (${input.diet})`,
      city: input.city || 'Bangalore',
      address: `Evaluation Hub, ${input.city || 'Bangalore'}`,
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens),
      defaultBudget: input.budget && input.budget > 0 ? input.budget : 500,
      spicePreference: input.spicePreference || 'medium',
    },
    db
  );
}
