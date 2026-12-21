import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

function loadOrCreateTokenPepper(databasePath: string): string {
  if (process.env.TOKEN_PEPPER && process.env.TOKEN_PEPPER.trim()) {
    return process.env.TOKEN_PEPPER.trim();
  }
  if (databasePath === ':memory:') {
    return crypto.randomBytes(32).toString('hex');
  }
  try {
    const pepperFile = path.join(path.dirname(databasePath), '.token_pepper');
    if (fs.existsSync(pepperFile)) {
      const existing = fs.readFileSync(pepperFile, 'utf-8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    fs.mkdirSync(path.dirname(pepperFile), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(pepperFile, generated, { encoding: 'utf-8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const resolvedDatabasePath = process.env.DATABASE_PATH
  ? path.resolve(process.env.DATABASE_PATH)
  : path.resolve(process.cwd(), 'data', 'twiggy.db');

export type DatasetMode = 'dev' | 'synthetic' | 'official';

function resolveDatasetMode(raw: string | undefined): DatasetMode {
  const val = (raw || 'dev').trim().toLowerCase();
  if (val === 'synthetic' || val === 'synthetic_fallback') return 'synthetic';
  if (val === 'official' || val === 'official_import') return 'official';
  return 'dev';
}

const tokenPepperFromEnv = Boolean(process.env.TOKEN_PEPPER && process.env.TOKEN_PEPPER.trim());
const tursoDatabaseUrl = (process.env.TURSO_DATABASE_URL || '').trim();
const tursoAuthToken = (process.env.TURSO_AUTH_TOKEN || '').trim();

export const CONFIG = {
  PORT: Number(process.env.PORT || 3000),
  NODE_ENV: process.env.NODE_ENV || 'development',
  APP_URL: (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
  DATABASE_PATH: resolvedDatabasePath,
  TURSO_DATABASE_URL: tursoDatabaseUrl,
  TURSO_AUTH_TOKEN: tursoAuthToken,
  TURSO_CONFIGURED: Boolean(tursoDatabaseUrl),
  TURSO_TOKEN_CONFIGURED: Boolean(tursoAuthToken),
  DATASET_MODE: resolveDatasetMode(process.env.DATASET_MODE),
  CONFIRMATION_TTL_MINUTES: Number(process.env.CONFIRMATION_TTL_MINUTES || 10),
  HIGH_VALUE_ORDER_THRESHOLD: Number(process.env.HIGH_VALUE_ORDER_THRESHOLD || 2000),
  TAX_RATE: 0.05, // 5% GST for restaurant food delivery in India
  BASE_DELIVERY_FEE: 29,
  PER_KM_DELIVERY_FEE: 6,
  FREE_DELIVERY_THRESHOLD: 499,
  SESSION_TTL_DAYS: 14,
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  MCP_SERVER_NAME: 'twiggy-genie-mcp',
  MCP_SERVER_VERSION: '1.0.0',
  TOKEN_PEPPER: loadOrCreateTokenPepper(resolvedDatabasePath),
  TOKEN_PEPPER_FROM_ENV: tokenPepperFromEnv,
} as const;

export const CITY_COORDINATES: Record<string, { lat: number; lng: number }> = {
  bangalore: { lat: 12.9716, lng: 77.5946 },
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  'new delhi': { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  pune: { lat: 18.5204, lng: 73.8567 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  kolkata: { lat: 22.5726, lng: 88.3639 },
  ahmedabad: { lat: 23.0225, lng: 72.5714 },
  jaipur: { lat: 26.9124, lng: 75.7873 },
};

export const SUPPORTED_DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type DietPreference = (typeof SUPPORTED_DIETS)[number];

export const ORDER_STATUS_SEQUENCE = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;
export type OrderStatus = (typeof ORDER_STATUS_SEQUENCE)[number] | 'CANCELLED';

export const CANCELLABLE_STATUSES: ReadonlySet<string> = new Set(['PLACED', 'ACCEPTED']);
