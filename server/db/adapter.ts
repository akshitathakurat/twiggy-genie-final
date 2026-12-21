import Database from 'better-sqlite3';
import { Client as LibsqlClient, createClient, InArgs, InStatement, Transaction } from '@libsql/client';
import fs from 'fs';
import path from 'path';

export type SqlParams = unknown[] | Record<string, unknown>;

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface BatchStatement {
  sql: string;
  params?: SqlParams;
}

export interface DbExecutor {
  get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]>;
  run(sql: string, params?: SqlParams): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  batch(statements: BatchStatement[]): Promise<RunResult[]>;
}

export type DbBackendKind = 'turso' | 'libsql' | 'sqlite';

export interface DbClient extends DbExecutor {
  readonly backend: DbBackendKind;
  readonly isRemote: boolean;
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class DbConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DbConfigError';
  }
}

function normalizeValue(val: unknown): string | number | bigint | Uint8Array | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'bigint') return val;
  if (val instanceof Uint8Array) return val;
  if (Buffer.isBuffer(val)) return new Uint8Array(val);
  return String(val);
}

function toLibsqlArgs(params?: SqlParams): InArgs | undefined {
  if (params === undefined) return undefined;
  if (Array.isArray(params)) {
    return params.map(normalizeValue);
  }
  const out: Record<string, string | number | bigint | Uint8Array | null> = {};
  for (const [k, v] of Object.entries(params)) {
    out[k] = normalizeValue(v);
  }
  return out;
}

function toSqliteArgs(params?: SqlParams): unknown[] {
  if (params === undefined) return [];
  if (Array.isArray(params)) {
    return params.map(normalizeValue);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    out[k] = normalizeValue(v);
  }
  return [out];
}

function isBusyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /SQLITE_BUSY|database is locked|BUSY/i.test(msg);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function clonePlainRow<T>(row: unknown): T {
  return { ...(row as Record<string, unknown>) } as T;
}

/**
 * Wraps the official @libsql/client SDK for Turso cloud (`libsql://` / `https://`)
 * and local libSQL (`file:` / `:memory:`) databases.
 */
export class LibsqlDbClient implements DbClient {
  readonly backend: DbBackendKind;
  readonly isRemote: boolean;
  private client: LibsqlClient;
  private closed = false;

  constructor(options: { url: string; authToken?: string; backend?: DbBackendKind; isRemote?: boolean }) {
    this.isRemote = options.isRemote ?? /^libsqls?:\/\/|^https?:\/\//i.test(options.url);
    this.backend = options.backend ?? (this.isRemote ? 'turso' : 'libsql');
    this.client = createClient({
      url: options.url,
      ...(options.authToken ? { authToken: options.authToken } : {}),
    });
  }

  private toStatement(sql: string, params?: SqlParams): InStatement {
    const args = toLibsqlArgs(params);
    return args !== undefined ? { sql, args } : { sql };
  }

  async get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined> {
    const res = await this.client.execute(this.toStatement(sql, params));
    if (!res.rows.length) return undefined;
    return clonePlainRow<T>(res.rows[0]);
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    const res = await this.client.execute(this.toStatement(sql, params));
    return res.rows.map((row) => clonePlainRow<T>(row));
  }

  async run(sql: string, params?: SqlParams): Promise<RunResult> {
    const res = await this.client.execute(this.toStatement(sql, params));
    return {
      changes: Number(res.rowsAffected ?? 0),
      lastInsertRowid: res.lastInsertRowid ?? 0,
    };
  }

  async exec(sql: string): Promise<void> {
    await this.client.executeMultiple(sql);
  }

  async batch(statements: BatchStatement[]): Promise<RunResult[]> {
    if (statements.length === 0) return [];
    const results: RunResult[] = [];
    const CHUNK_SIZE = 200;
    for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
      const chunk = statements.slice(i, i + CHUNK_SIZE).map((s) => this.toStatement(s.sql, s.params));
      const resList = await this.client.batch(chunk, 'write');
      for (const r of resList) {
        results.push({
          changes: Number(r.rowsAffected ?? 0),
          lastInsertRowid: r.lastInsertRowid ?? 0,
        });
      }
    }
    return results;
  }

  private createTxExecutor(tx: Transaction): DbExecutor {
    const toStmt = (sql: string, params?: SqlParams): InStatement => this.toStatement(sql, params);
    return {
      async get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined> {
        const res = await tx.execute(toStmt(sql, params));
        if (!res.rows.length) return undefined;
        return clonePlainRow<T>(res.rows[0]);
      },
      async all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
        const res = await tx.execute(toStmt(sql, params));
        return res.rows.map((row) => clonePlainRow<T>(row));
      },
      async run(sql: string, params?: SqlParams): Promise<RunResult> {
        const res = await tx.execute(toStmt(sql, params));
        return {
          changes: Number(res.rowsAffected ?? 0),
          lastInsertRowid: res.lastInsertRowid ?? 0,
        };
      },
      async exec(sql: string): Promise<void> {
        const statements = sql
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean);
        for (const stmt of statements) {
          await tx.execute(stmt);
        }
      },
      async batch(statements: BatchStatement[]): Promise<RunResult[]> {
        const results: RunResult[] = [];
        for (const s of statements) {
          const res = await tx.execute(toStmt(s.sql, s.params));
          results.push({
            changes: Number(res.rowsAffected ?? 0),
            lastInsertRowid: res.lastInsertRowid ?? 0,
          });
        }
        return results;
      },
    };
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let tx: Transaction | null = null;
      try {
        tx = await this.client.transaction('write');
      } catch (err) {
        if (isBusyError(err) && attempt < maxAttempts) {
          await sleep(15 * attempt + Math.floor(Math.random() * 20));
          continue;
        }
        throw err;
      }

      try {
        const result = await fn(this.createTxExecutor(tx));
        await tx.commit();
        return result;
      } catch (err) {
        try {
          if (!tx.closed) await tx.rollback();
        } catch {
          // ignore rollback error after failure
        }
        if (isBusyError(err) && attempt < maxAttempts) {
          await sleep(15 * attempt + Math.floor(Math.random() * 20));
          continue;
        }
        throw err;
      } finally {
        try {
          if (tx && !tx.closed) tx.close();
        } catch {
          // ignore close error
        }
      }
    }
    throw new Error('Transaction failed after retries due to database lock contention.');
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.client.close();
    }
  }
}

/**
 * Local development SQLite adapter using better-sqlite3.
 * Serializes async transactions through an internal promise queue so concurrent
 * requests execute atomically under BEGIN IMMEDIATE without interleaving.
 */
export class SqliteDbClient implements DbClient {
  readonly backend: DbBackendKind = 'sqlite';
  readonly isRemote = false;
  private db: Database.Database;
  private txChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    }
    this.db = new Database(databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');
  }

  async get<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T | undefined> {
    const stmt = this.db.prepare(sql);
    const args = toSqliteArgs(params);
    const row = stmt.get(...args);
    return row ? clonePlainRow<T>(row) : undefined;
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    const args = toSqliteArgs(params);
    return (stmt.all(...args) as unknown[]).map((row) => clonePlainRow<T>(row));
  }

  async run(sql: string, params?: SqlParams): Promise<RunResult> {
    const stmt = this.db.prepare(sql);
    const args = toSqliteArgs(params);
    const info = stmt.run(...args);
    return {
      changes: info.changes,
      lastInsertRowid: info.lastInsertRowid,
    };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async batch(statements: BatchStatement[]): Promise<RunResult[]> {
    if (statements.length === 0) return [];
    const execBatch = this.db.transaction((items: BatchStatement[]) => {
      const results: RunResult[] = [];
      for (const s of items) {
        const info = this.db.prepare(s.sql).run(...toSqliteArgs(s.params));
        results.push({
          changes: info.changes,
          lastInsertRowid: info.lastInsertRowid,
        });
      }
      return results;
    });
    return execBatch(statements);
  }

  private createDirectExecutor(): DbExecutor {
    return {
      get: async <T = Record<string, unknown>>(sql: string, params?: SqlParams) => this.get<T>(sql, params),
      all: async <T = Record<string, unknown>>(sql: string, params?: SqlParams) => this.all<T>(sql, params),
      run: async (sql: string, params?: SqlParams) => this.run(sql, params),
      exec: async (sql: string) => this.exec(sql),
      batch: async (statements: BatchStatement[]) => {
        const results: RunResult[] = [];
        for (const s of statements) {
          results.push(await this.run(s.sql, s.params));
        }
        return results;
      },
    };
  }

  async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.txChain;
    this.txChain = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this.createDirectExecutor());
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          if (this.db.inTransaction) this.db.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

export function isRemoteLibsqlUrl(url: string): boolean {
  return /^libsqls?:\/\/|^https?:\/\//i.test(url.trim()) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url.trim());
}

export function validateTursoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!/^(libsqls?:\/\/|https?:\/\/|file:)/i.test(trimmed)) {
    throw new DbConfigError(
      'Invalid TURSO_DATABASE_URL scheme. Expected libsql://, libsqls://, https://, or file: URL.'
    );
  }
  return trimmed;
}
