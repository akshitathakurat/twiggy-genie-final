import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { CONFIG, SUPPORTED_DIETS } from '../config.ts';
import { getDatasetStatus, getPersistenceStatus } from '../db/index.ts';
import {
  AuthError,
  authenticateBearerToken,
  createEvalUserAndToken,
  extractBearerFromHeader,
  getUserProfile,
  loginUser,
  logoutToken,
  signupUser,
  updateUserProfile,
  UserProfile,
} from '../services/authService.ts';
import {
  addGroupOrderItem,
  addToCart,
  advanceOrderStatus,
  cancelOrder,
  clearCart,
  CommerceError,
  createGroupOrder,
  getCatalogMeta,
  getDishDetails,
  getGroupOrderByCode,
  getMenu,
  getOrder,
  getRestaurantDetails,
  getTimeBasedRecommendations,
  getUserMemorySummary,
  listOrders,
  listUserGroupOrders,
  loadGroupOrderIntoOrganizerCart,
  placeOrder,
  previewOrder,
  removeCartItem,
  removeGroupOrderItem,
  reorderPastOrder,
  searchRestaurants,
  updateCartItemQuantity,
  viewCart,
} from '../services/commerceService.ts';
import {
  getConversationMessages,
  listUserConversations,
  runGenieTurnStream,
} from '../services/genieService.ts';
import { DbConfigError } from '../db/index.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { orderEventBus } from '../services/orderEvents.ts';

declare global {
  namespace Express {
    interface Request {
      authUser?: UserProfile;
      authToken?: string;
    }
  }
}

async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractBearerFromHeader(req.headers.authorization);
    req.authUser = await authenticateBearerToken(token);
    req.authToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractBearerFromHeader(req.headers.authorization);
    if (token) {
      req.authUser = await authenticateBearerToken(token);
      req.authToken = token;
    }
  } catch {
    // Public endpoint continues unauthenticated if header is invalid/missing
  }
  next();
}

export const apiRouter = Router();

const baselineRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: 300,
  keyPrefix: 'api',
});
const authRateLimit = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 25,
  keyPrefix: 'auth',
  message: 'Too many authentication attempts. Please try again later.',
});
const evalTokenRateLimit = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 40,
  keyPrefix: 'eval_token',
  message: 'Evaluation token rate limit reached. Please try again shortly.',
});
const genieRateLimit = createRateLimiter({
  windowMs: 5 * 60_000,
  max: 30,
  keyPrefix: 'genie',
  message: 'Too many Genie requests in a short window. Please wait a moment.',
});

apiRouter.use(baselineRateLimit);

// ---------- Health & Dataset Metadata ----------
apiRouter.get('/health', async (_req, res, next) => {
  try {
    const dataset = await getDatasetStatus();
    const persistence = getPersistenceStatus();
    res.json({
      ok: true,
      service: 'Twiggy Genie Commerce & Remote MCP API',
      timestamp: new Date().toISOString(),
      environment: CONFIG.NODE_ENV,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      mcpEndpoint: '/mcp',
      persistence,
      dataset,
    });
  } catch (err) {
    next(err);
  }
});

// ---------- M1: Authentication & Evaluation Token ----------
const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(100),
  city: z.string().optional(),
  address: z.string().optional(),
  diet: z.enum(SUPPORTED_DIETS).optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().positive().optional(),
  spicePreference: z.enum(['mild', 'medium', 'spicy', 'extra_spicy']).optional(),
});

apiRouter.post('/auth/signup', authRateLimit, async (req, res, next) => {
  try {
    const body = signupSchema.parse(req.body);
    const result = await signupUser(body);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

apiRouter.post('/auth/login', authRateLimit, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const result = await loginUser(body.email, body.password);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/auth/logout', async (req, res, next) => {
  try {
    const token = extractBearerFromHeader(req.headers.authorization);
    if (token) await logoutToken(token);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/auth/me', requireAuth, async (req, res, next) => {
  try {
    res.json({ user: await getUserProfile(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

// Exact required competition evaluation endpoint
const evalTokenSchema = z.object({
  diet: z.enum(SUPPORTED_DIETS),
  allergens: z.array(z.string()).optional().default([]),
  city: z.string().optional().default('Bangalore'),
  budget: z.number().positive().optional().default(500),
  spicePreference: z.enum(['mild', 'medium', 'spicy', 'extra_spicy']).optional(),
  name: z.string().optional(),
});

apiRouter.post('/eval/token', evalTokenRateLimit, async (req, res, next) => {
  try {
    const body = evalTokenSchema.parse(req.body);
    const result = await createEvalUserAndToken(body);
    res.status(201).json({
      token: result.token,
      user: result.user,
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Profile & Preference Memory ----------
apiRouter.get('/profile', requireAuth, async (req, res, next) => {
  try {
    res.json({ user: await getUserProfile(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

const profilePatchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  address: z.string().min(1).max(300).optional(),
  city: z.string().min(1).max(80).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  diet: z.enum(SUPPORTED_DIETS).optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().positive().optional(),
  spicePreference: z.enum(['mild', 'medium', 'spicy', 'extra_spicy']).optional(),
});

apiRouter.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const body = profilePatchSchema.parse(req.body);
    const updated = await updateUserProfile(req.authUser!.userId, body);
    res.json({ user: updated });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/profile/memory', requireAuth, async (req, res, next) => {
  try {
    res.json({ memory: await getUserMemorySummary(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

// ---------- Bonus D: Time-based Recommendations ----------
apiRouter.get('/recommendations', optionalAuth, async (req, res, next) => {
  try {
    const hourParam = req.query.hour !== undefined ? Number(req.query.hour) : undefined;
    const recs = await getTimeBasedRecommendations(req.authUser, hourParam);
    res.json(recs);
  } catch (err) {
    next(err);
  }
});

// ---------- M2: Restaurants & Menus ----------
apiRouter.get('/restaurants/meta', async (_req, res, next) => {
  try {
    res.json(await getCatalogMeta());
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/restaurants', optionalAuth, async (req, res, next) => {
  try {
    const rawSort = typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined;
    const sortBy =
      rawSort === 'eta' || rawSort === 'price_asc' || rawSort === 'rating' ? rawSort : undefined;
    const restaurants = await searchRestaurants(
      {
        query: typeof req.query.query === 'string' ? req.query.query : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        vegOnly: req.query.vegOnly === 'true',
        jainOnly: req.query.jainOnly === 'true',
        minRating: req.query.minRating ? Number(req.query.minRating) : undefined,
        maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
        maxEta: req.query.maxEta ? Number(req.query.maxEta) : undefined,
        openOnly: req.query.openOnly === 'true',
        sortBy,
      },
      req.authUser
    );
    res.json({ restaurants, count: restaurants.length });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/restaurants/:id', optionalAuth, async (req, res, next) => {
  try {
    const restaurant = await getRestaurantDetails(req.params.id, req.authUser);
    res.json({ restaurant });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/restaurants/:id/menu', optionalAuth, async (req, res, next) => {
  try {
    const menu = await getMenu(req.params.id, {
      user: req.authUser,
      query: typeof req.query.query === 'string' ? req.query.query : undefined,
      spiceLevel: typeof req.query.spiceLevel === 'string' ? req.query.spiceLevel : undefined,
      maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
      dietOnly: req.query.safeOnly === 'true',
    });
    res.json(menu);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/dishes/:id', async (req, res, next) => {
  try {
    res.json({ dish: await getDishDetails(req.params.id) });
  } catch (err) {
    next(err);
  }
});

// ---------- M2: Cart ----------
apiRouter.get('/cart', requireAuth, async (req, res, next) => {
  try {
    res.json({ cart: await viewCart(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

const addCartItemSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(20).optional().default(1),
  notes: z.string().max(200).optional(),
  replaceCart: z.boolean().optional().default(false),
});

apiRouter.post('/cart/items', requireAuth, async (req, res, next) => {
  try {
    const body = addCartItemSchema.parse(req.body);
    const cart = await addToCart(req.authUser!.userId, body);
    res.status(201).json({ cart });
  } catch (err) {
    next(err);
  }
});

apiRouter.patch('/cart/items/:dishId', requireAuth, async (req, res, next) => {
  try {
    const { quantity } = z.object({ quantity: z.number().int().min(0).max(20) }).parse(req.body);
    const cart = await updateCartItemQuantity(req.authUser!.userId, req.params.dishId, quantity);
    res.json({ cart });
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/cart/items/:dishId', requireAuth, async (req, res, next) => {
  try {
    const cart = await removeCartItem(req.authUser!.userId, req.params.dishId);
    res.json({ cart });
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/cart', requireAuth, async (req, res, next) => {
  try {
    res.json({ cart: await clearCart(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

// ---------- M2 & G3: Orders, Confirmation & Live Tracking SSE ----------
apiRouter.post('/orders/preview', requireAuth, async (req, res, next) => {
  try {
    const preview = await previewOrder(req.authUser!.userId);
    res.json({ preview });
  } catch (err) {
    next(err);
  }
});

const placeOrderSchema = z.object({
  confirmationId: z.string().optional(),
  paymentMethod: z.enum(['COD', 'UPI', 'CARD', 'WALLET']).optional().default('COD'),
  specialInstructions: z.string().max(500).optional(),
  acknowledgeHighValue: z.boolean().optional().default(false),
  acknowledgeBudgetExceeded: z.boolean().optional().default(false),
});

apiRouter.post('/orders', requireAuth, async (req, res, next) => {
  try {
    const body = placeOrderSchema.parse(req.body);
    const order = await placeOrder(req.authUser!.userId, body);
    res.status(201).json({ order });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/orders', requireAuth, async (req, res, next) => {
  try {
    res.json({ orders: await listOrders(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

// Live SSE stream scoped exclusively to the authenticated user
apiRouter.get('/orders/events', async (req, res, next) => {
  try {
    const headerToken = extractBearerFromHeader(req.headers.authorization);
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const user = await authenticateBearerToken(headerToken || queryToken);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(`data: ${JSON.stringify({ type: 'connected', userId: user.userId })}\n\n`);

    const unsubscribe = orderEventBus.subscribeUser(user.userId, (evt) => {
      res.write(`data: ${JSON.stringify({ type: 'order_update', event: evt })}\n\n`);
    });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/orders/:id', requireAuth, async (req, res, next) => {
  try {
    res.json({ order: await getOrder(req.authUser!.userId, req.params.id) });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/orders/:id/cancel', requireAuth, async (req, res, next) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Cancelled by user';
    res.json({ order: await cancelOrder(req.authUser!.userId, req.params.id, reason) });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/orders/:id/advance', requireAuth, async (req, res, next) => {
  try {
    res.json({ order: await advanceOrderStatus(req.authUser!.userId, req.params.id) });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/orders/:id/reorder', requireAuth, async (req, res, next) => {
  try {
    res.json(await reorderPastOrder(req.authUser!.userId, req.params.id));
  } catch (err) {
    next(err);
  }
});

// ---------- M4 & G1: Genie AI Agent (Streaming SSE + Real MCP Client) ----------
const genieChatSchema = z.object({
  message: z.string().min(1).max(2000),
  conversationId: z.string().optional(),
  localHour: z.number().int().min(0).max(23).optional(),
});

apiRouter.get('/genie/conversations', requireAuth, async (req, res, next) => {
  try {
    res.json({ conversations: await listUserConversations(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/genie/conversations/:id/messages', requireAuth, async (req, res, next) => {
  try {
    res.json({ messages: await getConversationMessages(req.authUser!.userId, req.params.id) });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/genie/chat', requireAuth, genieRateLimit, async (req, res, next) => {
  try {
    const body = genieChatSchema.parse(req.body);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (evt: unknown) => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    await runGenieTurnStream(
      {
        user: req.authUser!,
        bearerToken: req.authToken!,
        message: body.message,
        conversationId: body.conversationId,
        localHour: body.localHour,
      },
      sendEvent
    );

    res.end();
  } catch (err) {
    if (!res.headersSent) {
      next(err);
    } else {
      res.write(`data: ${JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : 'Stream failed' })}\n\n`);
      res.end();
    }
  }
});

// ---------- Bonus C: Group Orders ----------
apiRouter.get('/groups', requireAuth, async (req, res, next) => {
  try {
    res.json({ groups: await listUserGroupOrders(req.authUser!.userId) });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/groups', requireAuth, async (req, res, next) => {
  try {
    const body = z
      .object({
        title: z.string().min(1).max(120),
        restaurantId: z.string().optional(),
      })
      .parse(req.body);
    const group = await createGroupOrder(req.authUser!.userId, body.title, body.restaurantId);
    res.status(201).json({ group });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/groups/:code', requireAuth, async (req, res, next) => {
  try {
    res.json({ group: await getGroupOrderByCode(req.params.code) });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/groups/:code/items', requireAuth, async (req, res, next) => {
  try {
    const body = z
      .object({
        dishId: z.string().min(1),
        quantity: z.number().int().min(1).max(20).optional().default(1),
      })
      .parse(req.body);
    const group = await addGroupOrderItem(req.authUser!.userId, req.params.code, body.dishId, body.quantity);
    res.status(201).json({ group });
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/groups/:code/items/:itemId', requireAuth, async (req, res, next) => {
  try {
    const group = await removeGroupOrderItem(req.authUser!.userId, req.params.code, req.params.itemId);
    res.json({ group });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/groups/:code/checkout', requireAuth, async (req, res, next) => {
  try {
    const cart = await loadGroupOrderIntoOrganizerCart(req.authUser!.userId, req.params.code);
    res.json({ cart });
  } catch (err) {
    next(err);
  }
});

// ---------- JSON 404 for Unknown API Routes ----------
apiRouter.use((_req, res) => {
  res.status(404).json({ error: 'NOT_FOUND', message: 'API endpoint not found.' });
});

// ---------- Unified Error Handler ----------
apiRouter.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      issues: err.issues,
    });
    return;
  }
  if (err instanceof AuthError || err instanceof CommerceError) {
    res.status(err.status).json({
      error: err.code,
      message: err.message,
      ...(err instanceof CommerceError && err.details ? { details: err.details } : {}),
    });
    return;
  }
  if (
    err instanceof DbConfigError ||
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|SQLITE_CANTOPEN|SERVER_ERROR|DATABASE.*UNAVAILABLE/i.test(
      err instanceof Error ? err.message : ''
    )
  ) {
    console.error('[DB Unavailable]', err instanceof Error ? err.name : 'UnknownDBError');
    res.status(503).json({
      error: 'DATABASE_UNAVAILABLE',
      message: 'The database is temporarily unavailable. No data was modified — please retry shortly.',
    });
    return;
  }
  console.error('[API Error]', err);
  const message =
    CONFIG.NODE_ENV === 'production'
      ? 'An unexpected internal server error occurred.'
      : err instanceof Error
        ? err.message
        : 'Internal server error';
  res.status(500).json({ error: 'INTERNAL_ERROR', message });
});
