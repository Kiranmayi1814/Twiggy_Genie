import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { clearSession, getOrCreateSession, runGenieAgent } from './agent.js';
import {
  addSavedAddress,
  authenticateBearer,
  createEvalUser,
  deleteSavedAddress,
  getOrCreateGuestDemoUser,
  listSavedAddresses,
  loginUser,
  requireAuth,
  requireRestaurantRole,
  setDefaultSavedAddress,
  signupUser,
  updateSavedAddress,
  updateUserProfile,
  type AuthenticatedRequest,
} from './auth.js';
import {
  acceptOrderByRestaurant,
  addToCart,
  cancelOrder,
  clearCart,
  CommerceError,
  getMenu,
  getRestaurantAdminDashboard,
  listOrders,
  listRestaurantOrdersForOwner,
  orderEvents,
  placeOrder,
  previewOrder,
  rejectOrderByRestaurant,
  removeFromCart,
  searchDishes,
  searchRestaurants,
  simulateDriverStep,
  startOrderSimulator,
  trackOrder,
  updateCartItem,
  updateOrderDriverLocation,
  updateOrderStatusByRestaurant,
  viewCart,
} from './commerce.js';
import { initDb } from './db.js';
import { handleMcpRequest } from './mcp.js';
import {
  createPaymentIntent,
  getPaymentById,
  verifyPayment,
} from './payments.js';
import type { DietType, Order, PaymentMethod, VegType } from './types.js';

function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (entry.count >= maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests. Please try again shortly.',
      });
      return;
    }
    entry.count += 1;
    next();
  };
}

export function createApp() {
  initDb();
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const authLimiter = createRateLimiter(60, 60_000);
  const apiLimiter = createRateLimiter(300, 60_000);
  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/signup', authLimiter);
  app.use('/mcp', apiLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'twiggy-genie', timestamp: new Date().toISOString() });
  });

  // Required eval token contract
  app.post('/api/eval/token', (req, res) => {
    try {
      const { diet, allergens, city, budget, address, name } = req.body ?? {};
      const validDiets: DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
      const resolvedDiet: DietType = validDiets.includes(diet) ? diet : 'veg';
      const { user, token } = createEvalUser({
        diet: resolvedDiet,
        allergens: Array.isArray(allergens) ? allergens : [],
        city: typeof city === 'string' ? city : 'Bengaluru',
        budget: typeof budget === 'number' ? budget : 500,
        address: typeof address === 'string' ? address : undefined,
        name: typeof name === 'string' ? name : undefined,
      });
      res.status(201).json({ token, user });
    } catch (err) {
      res.status(400).json({ error: 'EVAL_TOKEN_ERROR', message: String(err) });
    }
  });

  // Auth & Profile
  app.post('/api/auth/signup', (req, res) => {
    try {
      const { email, password, name, phone, role, restaurant_id, city, address, diet, allergens, budget } = req.body ?? {};
      if (!email || !password) {
        res.status(400).json({ error: 'MISSING_FIELDS', message: 'Email and password required.' });
        return;
      }
      const result = signupUser({ email, password, name, phone, role, restaurant_id, city, address, diet, allergens, budget });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof Error && err.message === 'EMAIL_EXISTS') {
        res.status(409).json({ error: 'EMAIL_EXISTS', message: 'Email already registered.' });
        return;
      }
      if (err instanceof Error && err.message.startsWith('WEAK_PASSWORD:')) {
        res.status(400).json({
          error: 'WEAK_PASSWORD',
          message: err.message.slice('WEAK_PASSWORD:'.length),
        });
        return;
      }
      res.status(400).json({ error: 'SIGNUP_ERROR', message: String(err) });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const { email, password } = req.body ?? {};
      if (!email || !password) {
        res.status(400).json({ error: 'MISSING_FIELDS', message: 'Email and password required.' });
        return;
      }
      const result = loginUser(email, password);
      res.json(result);
    } catch {
      res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
    }
  });

  // Persistent Guest Demo account — never creates a duplicate random user or loses orders
  app.post('/api/auth/guest-demo', (_req, res) => {
    try {
      res.json(getOrCreateGuestDemoUser());
    } catch (err) {
      res.status(500).json({ error: 'DEMO_ERROR', message: String(err) });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  app.put('/api/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const updated = updateUserProfile(req.user!.id, req.body ?? {});
      res.json({ user: updated });
    } catch (err) {
      res.status(400).json({ error: 'PROFILE_UPDATE_ERROR', message: String(err) });
    }
  });

  // Saved Delivery Addresses
  app.get('/api/addresses', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ addresses: listSavedAddresses(req.user!) });
  });

  app.post('/api/addresses', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const { label, address_line, street_area, landmark, city, pincode, is_default } = req.body ?? {};
      if (!address_line || !city) {
        res.status(400).json({ error: 'MISSING_FIELDS', message: 'address_line and city required.' });
        return;
      }
      const addr = addSavedAddress(req.user!, {
        label: label || 'Other',
        address_line,
        street_area: typeof street_area === 'string' ? street_area : '',
        landmark: typeof landmark === 'string' ? landmark : '',
        city,
        pincode: typeof pincode === 'string' ? pincode : '',
        is_default: Boolean(is_default),
      });
      res.status(201).json({ address: addr, addresses: listSavedAddresses(req.user!) });
    } catch (err) {
      res.status(400).json({ error: 'ADDRESS_ERROR', message: String(err) });
    }
  });

  app.put('/api/addresses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const { label, address_line, street_area, landmark, city, pincode, is_default } = req.body ?? {};
      if (!address_line || !city) {
        res.status(400).json({ error: 'MISSING_FIELDS', message: 'address_line and city required.' });
        return;
      }
      const addr = updateSavedAddress(req.user!, String(req.params.id), {
        label: label || 'Other',
        address_line,
        street_area: typeof street_area === 'string' ? street_area : '',
        landmark: typeof landmark === 'string' ? landmark : '',
        city,
        pincode: typeof pincode === 'string' ? pincode : '',
        is_default: typeof is_default === 'boolean' ? is_default : undefined,
      });
      res.json({ address: addr, addresses: listSavedAddresses(req.user!) });
    } catch (err) {
      const code = err instanceof Error && err.message === 'ADDRESS_NOT_FOUND' ? 404 : 400;
      res.status(code).json({ error: 'ADDRESS_ERROR', message: String(err) });
    }
  });

  app.post('/api/addresses/:id/default', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const addresses = setDefaultSavedAddress(req.user!, String(req.params.id));
      res.json({ addresses });
    } catch (err) {
      res.status(404).json({ error: 'ADDRESS_NOT_FOUND', message: String(err) });
    }
  });

  app.delete('/api/addresses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const addresses = deleteSavedAddress(req.user!, String(req.params.id));
    res.json({ addresses });
  });

  // Payments API (Free UPI QR / Deep Links + COD + Dev Simulation)
  app.get('/api/payments/config', requireAuth, (_req, res) => {
    res.json({
      merchant_upi_id: process.env.MERCHANT_UPI_ID ?? null,
      merchant_name: process.env.MERCHANT_NAME ?? 'Twiggy Genie',
      supported_methods: ['UPI', 'COD'],
    });
  });

  app.post('/api/payments/create', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { confirmation_id, method, provider } = req.body ?? {};
      const validMethods: PaymentMethod[] = ['UPI', 'COD', 'CARD', 'CREDIT_CARD', 'DEBIT_CARD', 'NETBANKING', 'WALLET'];
      if (!confirmation_id || !validMethods.includes(method)) {
        res.status(400).json({ error: 'INVALID_PAYMENT_REQUEST', message: 'confirmation_id and valid method required.' });
        return;
      }
      const payment = await createPaymentIntent(req.user!, String(confirmation_id), method, provider);
      res.status(201).json({ payment });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/payments/:id/verify', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const { outcome, failure_reason } = req.body ?? {};
      const resolvedOutcome = outcome === 'failed' ? 'failed' : 'success';
      const payment = verifyPayment(req.user!, String(req.params.id), resolvedOutcome, {
        failure_reason,
      });
      res.json({ payment });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/payments/:id', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json({ payment: getPaymentById(req.user!, String(req.params.id)) });
    } catch (err) {
      next(err);
    }
  });

  // Commerce API
  app.get('/api/restaurants', requireAuth, (req: AuthenticatedRequest, res) => {
    const q = req.query;
    const validDiets: DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
    const dietParam =
      typeof q.diet === 'string' && validDiets.includes(q.diet as DietType)
        ? (q.diet as DietType)
        : undefined;
    const restaurants = searchRestaurants(req.user!, {
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      query: typeof q.query === 'string' ? q.query : undefined,
      min_rating: q.min_rating ? Number(q.min_rating) : undefined,
      min_price: q.min_price ? Number(q.min_price) : undefined,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      max_eta: q.max_eta ? Number(q.max_eta) : undefined,
      spice_min: q.spice_min ? Number(q.spice_min) : undefined,
      open_only: q.open_only === 'true',
      diet: dietParam,
      jain_only: q.jain_only === 'true',
      limit: q.limit ? Number(q.limit) : 120,
    });
    res.json({ total: restaurants.length, restaurants });
  });

  app.get('/api/restaurants/:id', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const menu = getMenu(req.user!, String(req.params.id));
      res.json(menu);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/dishes', requireAuth, (req: AuthenticatedRequest, res) => {
    const q = req.query;
    const validVeg: VegType[] = ['veg', 'egg', 'nonveg'];
    const vegParam =
      typeof q.veg_type === 'string' && validVeg.includes(q.veg_type as VegType)
        ? (q.veg_type as VegType)
        : undefined;
    const result = searchDishes(req.user!, {
      city: typeof q.city === 'string' ? q.city : undefined,
      restaurant_id: typeof q.restaurant_id === 'string' ? q.restaurant_id : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      veg_type: vegParam,
      jain_only: q.jain_only === 'true',
      safe_only: q.safe_only === 'true',
      min_price: q.min_price ? Number(q.min_price) : undefined,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      max_eta: q.max_eta ? Number(q.max_eta) : undefined,
      min_rating: q.min_rating ? Number(q.min_rating) : undefined,
      min_spice: q.min_spice ? Number(q.min_spice) : undefined,
      max_spice: q.max_spice ? Number(q.max_spice) : undefined,
      open_only: q.open_only === 'true',
      query: typeof q.query === 'string' ? q.query : undefined,
      sort:
        q.sort === 'price_asc' || q.sort === 'price_desc' || q.sort === 'eta_asc' || q.sort === 'rating'
          ? q.sort
          : undefined,
      limit: q.limit ? Number(q.limit) : 60,
      offset: q.offset ? Number(q.offset) : 0,
    });
    res.json(result);
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const q = req.query;
      const menu = getMenu(req.user!, String(req.params.id), {
        safe_only: q.safe_only === 'true',
        max_price: q.max_price ? Number(q.max_price) : undefined,
        min_spice: q.min_spice ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice ? Number(q.max_spice) : undefined,
        query: typeof q.query === 'string' ? q.query : undefined,
      });
      res.json(menu);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/cart', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(viewCart(req.user!));
  });

  app.post('/api/cart/items', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const { dish_id, restaurant_id, quantity, clear_existing_cart } = req.body ?? {};
      const cleanDishId = typeof dish_id === 'string' ? dish_id.trim() : '';
      if (!cleanDishId) {
        res.status(400).json({ error: 'INVALID_DISH_ID', message: 'A valid dish_id is required.' });
        return;
      }
      const expectedRestId =
        typeof restaurant_id === 'string' && restaurant_id.trim()
          ? restaurant_id.trim()
          : undefined;
      if (clear_existing_cart) clearCart(req.user!);
      const cart = addToCart(req.user!, cleanDishId, Number(quantity ?? 1), expectedRestId);
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const cart = updateCartItem(
        req.user!,
        String(req.params.dishId),
        Number(req.body?.quantity ?? 1)
      );
      res.json(cart);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/cart/items/:dishId', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(removeFromCart(req.user!, String(req.params.dishId)));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/cart', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(clearCart(req.user!));
  });

  app.post('/api/orders/preview', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(previewOrder(req.user!));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const { confirmation_id, high_value_confirmed, payment_id, payment_method, payment_provider } =
        req.body ?? {};
      const order = placeOrder(req.user!, confirmation_id, Boolean(high_value_confirmed), {
        payment_id,
        payment_method,
        payment_provider,
      });
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ orders: listOrders(req.user!) });
  });

  app.get('/api/orders/:id', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(trackOrder(req.user!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  // Restaurant Dashboard APIs (strictly role='restaurant' + ownership check)
  app.get('/api/restaurant/orders', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res) => {
    res.json({ orders: listRestaurantOrdersForOwner(req.user!.restaurant_id!) });
  });

  app.get('/api/restaurant/admin-history', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res) => {
    const dateParam = typeof req.query.date === 'string' && req.query.date.trim()
      ? req.query.date.trim()
      : undefined;
    res.json(getRestaurantAdminDashboard(req.user!.restaurant_id!, dateParam));
  });

  app.post('/api/restaurant/orders/:id/accept', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(acceptOrderByRestaurant(String(req.params.id), req.user!.restaurant_id!));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/restaurant/orders/:id/reject', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res, next) => {
    try {
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim()
          : 'Rejected by restaurant';
      res.json(rejectOrderByRestaurant(String(req.params.id), reason, req.user!.restaurant_id!));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/restaurant/orders/:id/status', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res, next) => {
    try {
      const status = String(req.body?.status || '') as import('./types.js').OrderStatus;
      res.json(updateOrderStatusByRestaurant(String(req.params.id), status, req.user!.restaurant_id!));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/accept', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(acceptOrderByRestaurant(String(req.params.id), req.user!.restaurant_id!));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/reject', requireAuth, requireRestaurantRole, (req: AuthenticatedRequest, res, next) => {
    try {
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Rejected by restaurant';
      res.json(rejectOrderByRestaurant(String(req.params.id), reason, req.user!.restaurant_id!));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/location', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const { lat, lng, mode } = req.body ?? {};
      const resolvedMode = mode === 'simulated' ? 'simulated' : 'gps';
      res.json(
        updateOrderDriverLocation(
          req.user!,
          String(req.params.id),
          Number(lat),
          Number(lng),
          resolvedMode
        )
      );
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/simulate-driver', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(simulateDriverStep(req.user!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req: AuthenticatedRequest, res, next) => {
    try {
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Cancelled by customer';
      res.json(cancelOrder(req.user!, String(req.params.id), reason));
    } catch (err) {
      next(err);
    }
  });

  // Live order tracking SSE (supports ?token=... for EventSource)
  app.get('/api/events', (req, res) => {
    const tokenParam = typeof req.query.token === 'string' ? `Bearer ${req.query.token}` : undefined;
    const user = authenticateBearer(req.headers.authorization ?? tokenParam);
    if (!user) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const listener = (order: Order) => {
      const isCustomerOwner = order.user_id === user.id;
      const isRestaurantOwner = user.role === 'restaurant' && order.restaurant_id === user.restaurant_id;
      if (isCustomerOwner || isRestaurantOwner) {
        res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
      }
    };

    orderEvents.on('order_update', listener);
    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      orderEvents.off('order_update', listener);
    });
  });

  // Genie Chat API
  app.get('/api/chat/session', requireAuth, (req: AuthenticatedRequest, res) => {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
    res.json(getOrCreateSession(req.user!, sessionId));
  });

  app.delete('/api/chat/session', requireAuth, (req: AuthenticatedRequest, res) => {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
    clearSession(req.user!, sessionId);
    res.json({ ok: true });
  });

  app.post('/api/chat', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { message, session_id, city } = req.body ?? {};
      if (!message || typeof message !== 'string') {
        res.status(400).json({ error: 'MISSING_MESSAGE', message: 'message is required.' });
        return;
      }
      const result = await runGenieAgent(
        req.user!,
        message,
        session_id ?? 'default',
        undefined,
        typeof city === 'string' && city !== 'all' ? city : undefined
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/chat/stream', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { message, session_id, city } = req.body ?? {};
    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'MISSING_MESSAGE' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await runGenieAgent(
        req.user!,
        message,
        session_id ?? 'default',
        {
          onToolCall: (tool, args, label) => send('tool_call', { tool, args, label }),
          onToolResult: (trace) => send('tool_result', trace),
          onDelta: (chunk) => send('delta', { chunk }),
        },
        typeof city === 'string' && city !== 'all' ? city : undefined
      );
      send('done', result);
    } catch (err) {
      send('error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  // Streamable HTTP MCP Endpoint
  app.all('/mcp', async (req, res) => {
    try {
      await handleMcpRequest(req, res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : 'MCP internal error' },
          id: null,
        });
      }
    }
  });

  // Serve built frontend if present
  const webDist = path.resolve(process.cwd(), 'web', 'dist');
  if (fs.existsSync(webDist)) {
    app.use('/assets', express.static(path.join(webDist, 'assets'), { maxAge: '7d', immutable: true }));
    app.use(
      express.static(webDist, {
        index: false,
        etag: true,
        maxAge: '5m',
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof CommerceError) {
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
        ...(err.details ?? {}),
      });
      return;
    }
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  });

  return app;
}

// Start server when run directly
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isMain) {
  const port = Number(process.env.PORT ?? 3000);
  const app = createApp();
  // Manual restaurant-owner status control by default; opt-in demo simulator via ENABLE_ORDER_SIMULATOR=true
  if (process.env.ENABLE_ORDER_SIMULATOR === 'true') {
    startOrderSimulator();
  }
  app.listen(port, () => {
    console.log(`Twiggy Genie server running at http://localhost:${port}`);
    console.log(`MCP Streamable HTTP endpoint: http://localhost:${port}/mcp`);
  });
}
