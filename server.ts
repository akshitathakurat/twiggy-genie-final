import 'dotenv/config';
import cors from 'cors';
import crypto from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { CONFIG } from './server/config.ts';
import { closeDb, getDatasetStatus, getDb } from './server/db/index.ts';
import { seedCatalogIfEmpty } from './server/db/seedCatalog.ts';
import { seedSyntheticCatalog } from './server/db/syntheticDataset.ts';
import { handleMcpHttpRequest } from './server/mcp/mcpServer.ts';
import { createRateLimiter } from './server/middleware/rateLimit.ts';
import { apiRouter } from './server/routes/apiRoutes.ts';

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // Same-origin, curl, server-to-server MCP clients
  try {
    const parsed = new URL(origin);
    const appOrigin = new URL(CONFIG.APP_URL).origin;
    if (parsed.origin === appOrigin) return true;
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (isLoopback && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
      return CONFIG.NODE_ENV !== 'production' || parsed.origin === appOrigin;
    }
    return false;
  } catch {
    return false;
  }
}

export async function createApp(options: { skipVite?: boolean; httpServer?: http.Server } = {}) {
  // Initialize Turso/libSQL (or dev SQLite fallback; production refuses to start without TURSO_DATABASE_URL)
  const db = await getDb();
  // Verify actual live connectivity at startup without printing URL credentials or tokens
  const ping = await db.get<{ ok: number }>('SELECT 1 as ok');
  if (Number(ping?.ok) !== 1) {
    throw new Error('Database startup connectivity check failed (unexpected ping response).');
  }
  if (CONFIG.DATASET_MODE === 'synthetic') {
    const status = await getDatasetStatus(db);
    if (!status.officialDatasetImported) {
      const synRestCount = Number(
        (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM restaurants WHERE data_source = 'synthetic_fallback'"))?.c ?? 0
      );
      const synDishCount = Number(
        (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM dishes WHERE data_source = 'synthetic_fallback'"))?.c ?? 0
      );
      if (!status.isSyntheticFallback || synRestCount !== 120 || synDishCount !== 3000) {
        await seedSyntheticCatalog(db, { preserveOfficial: true });
      }
    }
  } else if (CONFIG.DATASET_MODE === 'dev') {
    await seedCatalogIfEmpty(db);
  } else if (CONFIG.DATASET_MODE === 'official') {
    const status = await getDatasetStatus(db);
    if (!status.officialDatasetImported || status.restaurantCount !== 120 || status.dishCount !== 3000) {
      const msg = `DATASET_MODE=official requested, but connected database has source="${status.source}" (${status.restaurantCount} restaurants / ${status.dishCount} dishes) instead of the verified official 120/3,000 catalog. Run npm run db:import-official against TURSO_DATABASE_URL before starting in official mode.`;
      if (CONFIG.NODE_ENV === 'production') {
        throw new Error(`Refusing to start in production official mode: ${msg}`);
      }
      console.warn(msg);
    }
  }

  const datasetStatus = await getDatasetStatus(db);
  if (CONFIG.NODE_ENV === 'production' && !CONFIG.TOKEN_PEPPER_FROM_ENV) {
    console.warn(
      '[WARN] TOKEN_PEPPER is not set via environment variable. Session tokens rely on the local .token_pepper file and will be invalidated if the container filesystem resets.'
    );
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Strict origin-allowlist CORS (never wildcard '*' on authenticated endpoints)
  const corsOptions: cors.CorsOptions = {
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'Mcp-Session-Id', 'MCP-Protocol-Version'],
    exposedHeaders: ['Mcp-Session-Id', 'MCP-Protocol-Version'],
    credentials: false,
  };
  app.use('/api', cors(corsOptions));
  app.use('/mcp', cors({ ...corsOptions, methods: ['POST', 'OPTIONS'] }));

  app.use(express.json({ limit: '1mb' }));

  // Malformed JSON body protection (return clean 400 JSON instead of HTML stack trace)
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'INVALID_JSON', message: 'Malformed JSON request body.' });
      return;
    }
    next(err);
  });

  // Security headers (omit X-Frame-Options so AI Studio preview iframe works)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (CONFIG.NODE_ENV === 'production' && isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  const mcpRateLimit = createRateLimiter({
    windowMs: 60_000,
    max: 300,
    keyPrefix: 'mcp',
    message: 'MCP rate limit exceeded. Please slow down and retry shortly.',
    keyFn: (req) => {
      const auth = req.headers.authorization;
      if (auth && auth.startsWith('Bearer ') && auth.length > 10) {
        // Hash the bearer value so raw tokens are never stored in limiter memory keys.
        const digest = crypto.createHash('sha256').update(auth.slice(7)).digest('hex').slice(0, 16);
        return `tok:${digest}`;
      }
      return `ip:${req.ip || req.socket.remoteAddress || 'unknown'}`;
    },
  });

  // Official Remote MCP Endpoint (Streamable HTTP + Per-User Bearer Auth)
  app.options('/mcp', (_req, res) => {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(204).end();
  });
  app.all('/mcp', mcpRateLimit, (req, res) => {
    void handleMcpHttpRequest(req, res);
  });

  // Commerce & Auth & Genie REST APIs
  app.use('/api', apiRouter);

  // Serve Vite middlewares in dev OR built SPA static assets in production
  if (!options.skipVite) {
    const isProd = process.env.NODE_ENV === 'production';
    if (!isProd) {
      // Ensure Vite middleware does not bind standalone HMR WebSocket port 24678
      process.env.DISABLE_HMR = 'true';
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
          watch: null,
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      if (fs.existsSync(distDir)) {
        app.use(express.static(distDir));
        app.get('*', (_req, res) => {
          res.sendFile(path.join(distDir, 'index.html'));
        });
      }
    }
  }

  if (options.httpServer) {
    console.log(
      `[Twiggy Genie] mode=${CONFIG.NODE_ENV} dbBackend=${db.backend} dbRemote=${db.isRemote} dataset=${datasetStatus.source} (${datasetStatus.restaurantCount} restaurants / ${datasetStatus.dishCount} dishes) label="${datasetStatus.label}" geminiConfigured=${Boolean(process.env.GEMINI_API_KEY)} tokenPepperFromEnv=${CONFIG.TOKEN_PEPPER_FROM_ENV}`
    );
  }

  return app;
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.basename(new URL(import.meta.url).pathname));

if (isMainModule) {
  const httpServer = http.createServer();
  createApp({ httpServer })
    .then((app) => {
      httpServer.on('request', app);
      httpServer.listen(CONFIG.PORT, '0.0.0.0', () => {
        console.log(`Twiggy Genie server running at http://localhost:${CONFIG.PORT}`);
        console.log(`Remote MCP endpoint (Streamable HTTP): http://localhost:${CONFIG.PORT}/mcp`);
      });

      const shutdown = (signal: string) => {
        console.log(`Received ${signal}, shutting down gracefully...`);
        httpServer.close(() => {
          closeDb()
            .catch(() => {})
            .finally(() => process.exit(0));
        });
        setTimeout(() => process.exit(1), 10_000).unref();
      };
      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT', () => shutdown('SIGINT'));
    })
    .catch((err) => {
      console.error('Failed to start Twiggy Genie server:', err);
      process.exit(1);
    });
}
