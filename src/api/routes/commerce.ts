import express, { Router } from 'express';
import { z } from 'zod';
import type { AuthService, UserProfile } from '../../domain/auth.js';
import type { CartService } from '../../domain/cart.js';
import type { CatalogueIndex } from '../../domain/catalogue.js';
import type { OrderService } from '../../domain/orders.js';
import { filterMenuByPolicy } from '../../policy/engine.js';
import { AppError } from '../../shared/errors.js';
import { getAuthUser, optionalUserAuth, requireUserAuth } from '../middleware/auth.js';

const MAX_SSE_STREAMS = 30;

const OptionalPositiveInt = z.preprocess((v) => {
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return v;
}, z.number().int().positive()).optional();

const OptionalSpice = z.preprocess((v) => {
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return v;
}, z.number().int().min(0).max(5)).optional();

const OptionalBool = z.preprocess((v) => {
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}, z.boolean()).optional();

const SearchQuerySchema = z.object({
  city: z.string().trim().min(1).optional(),
  cuisine: z.string().trim().min(1).optional(),
  query: z.string().trim().min(1).optional(),
  max_price: OptionalPositiveInt,
  max_eta_minutes: OptionalPositiveInt,
  include_closed: OptionalBool,
  limit: OptionalPositiveInt,
});

const MenuQuerySchema = z.object({
  veg: OptionalBool,
  max_price: OptionalPositiveInt,
  max_spice: OptionalSpice,
  query: z.string().trim().min(1).optional(),
  limit: OptionalPositiveInt,
});

const AddCartBodySchema = z.object({
  dish_id: z.string().trim().min(1),
  quantity: z.unknown().optional(),
  replace_cart: z.boolean().optional(),
  exclude: z.array(z.string()).optional(),
});

const SetQtyBodySchema = z.object({
  quantity: z.unknown(),
});

export function createCommerceRouter(deps: {
  auth: AuthService;
  catalogue: CatalogueIndex;
  cart: CartService;
  orders: OrderService;
}): Router {
  const { auth, catalogue, cart, orders } = deps;
  const router = Router();
  let activeStreams = 0;

  router.use(express.json({ limit: '100kb' }));

  router.get('/restaurants', optionalUserAuth(auth), (req, res, next) => {
    try {
      const parsed = SearchQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError('INVALID_ARGUMENT', 'Invalid search query parameters', {
          hint: 'Check numeric filters like max_price, max_eta_minutes, and limit.',
          details: { issues: parsed.error.issues },
        });
      }
      const user = res.locals.user as UserProfile | undefined;
      const filters = {
        ...parsed.data,
        city: parsed.data.city ?? user?.city,
        user_lat: user?.lat ?? null,
        user_lng: user?.lng ?? null,
      };
      const restaurants = catalogue.searchRestaurants(filters);
      res.status(200).json({ restaurants });
    } catch (err) {
      next(err);
    }
  });

  router.get('/restaurants/:id/menu', optionalUserAuth(auth), (req, res, next) => {
    try {
      const parsed = MenuQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError('INVALID_ARGUMENT', 'Invalid menu query parameters', {
          hint: 'Check veg, max_price, max_spice, or limit.',
          details: { issues: parsed.error.issues },
        });
      }
      const restId = String(req.params.id);
      const user = res.locals.user as UserProfile | undefined;
      if (!user) {
        const menu = catalogue.getMenu(restId, parsed.data);
        res.status(200).json(menu);
        return;
      }
      // Filter the full restaurant menu by policy BEFORE applying limit, so safe dishes past index 10 aren't dropped.
      const allDishes = catalogue.getDishesForRestaurant(restId);
      const { safe: policySafeAll, hidden_by_profile } = filterMenuByPolicy(allDishes, user);
      const baseMeta = catalogue.getMenu(restId, { limit: 1 });
      const maxPrice = parsed.data.max_price;
      const maxSpice = parsed.data.max_spice;
      const queryLower = parsed.data.query?.trim().toLowerCase();
      const vegOnly = parsed.data.veg;
      const limit = Math.min(Math.max(parsed.data.limit ?? 8, 1), 25);

      const filtered = policySafeAll.filter((d) => {
        if (vegOnly && d.veg_type !== 'veg') return false;
        if (maxPrice !== undefined && d.price > maxPrice) return false;
        if (maxSpice !== undefined && d.spice_level > maxSpice) return false;
        if (queryLower && !d.name.toLowerCase().includes(queryLower)) return false;
        return true;
      });
      res.status(200).json({
        ...baseMeta,
        dishes: filtered.slice(0, limit),
        hidden_by_profile,
        total_matching: filtered.length,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/cart', requireUserAuth(auth), async (_req, res, next) => {
    try {
      const current = await cart.getCart(getAuthUser(res).id);
      res.status(200).json({ cart: current });
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/items', requireUserAuth(auth), async (req, res, next) => {
    try {
      const parsed = AddCartBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError('INVALID_ARGUMENT', 'Invalid cart item payload', {
          hint: 'Provide dish_id and optional quantity (1..10).',
          details: { issues: parsed.error.issues },
        });
      }
      const user = getAuthUser(res);
      const updated = await cart.addItem(user.id, parsed.data, new Date(), user);
      res.status(200).json({ cart: updated });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/cart/items/:dishId', requireUserAuth(auth), async (req, res, next) => {
    try {
      const parsed = SetQtyBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError('INVALID_ARGUMENT', 'Invalid quantity payload', {
          details: { issues: parsed.error.issues },
        });
      }
      const dishId = String(req.params.dishId);
      const updated = await cart.setQuantity(getAuthUser(res).id, dishId, parsed.data.quantity);
      res.status(200).json({ cart: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart/items/:dishId', requireUserAuth(auth), async (req, res, next) => {
    try {
      const dishId = String(req.params.dishId);
      const updated = await cart.removeItem(getAuthUser(res).id, dishId);
      res.status(200).json({ cart: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart', requireUserAuth(auth), async (_req, res, next) => {
    try {
      const cleared = await cart.clearCart(getAuthUser(res).id);
      res.status(200).json({ cart: cleared });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders', requireUserAuth(auth), async (req, res, next) => {
    try {
      const user = getAuthUser(res);
      const idempotencyKey = req.header('idempotency-key') ?? undefined;
      const order = await orders.placeFromCart(
        user.id,
        { city: user.city, lat: user.lat, lng: user.lng },
        { idempotencyKey },
      );
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders', requireUserAuth(auth), async (_req, res, next) => {
    try {
      const list = await orders.listOrders(getAuthUser(res).id);
      res.status(200).json({ orders: list });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id', requireUserAuth(auth), async (req, res, next) => {
    try {
      const order = await orders.getOrder(getAuthUser(res).id, String(req.params.id));
      res.status(200).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', requireUserAuth(auth), async (req, res, next) => {
    try {
      const order = await orders.cancelOrder(getAuthUser(res).id, String(req.params.id));
      res.status(200).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id/stream', requireUserAuth(auth), async (req, res, next) => {
    if (activeStreams >= MAX_SSE_STREAMS) {
      next(
        new AppError('RATE_LIMITED', 'Too many active order streams', {
          hint: 'Wait and retry.',
          details: { retry_after: 5 },
        }),
      );
      return;
    }

    const userId = getAuthUser(res).id;
    const orderId = String(req.params.id);

    try {
      const initial = await orders.getOrder(userId, orderId);
      activeStreams++;

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      let lastState = initial.state;
      res.write(`event: state\ndata: ${JSON.stringify(initial)}\n\n`);

      if (lastState === 'DELIVERED' || lastState === 'CANCELLED') {
        activeStreams--;
        res.end();
        return;
      }

      let ticks = 0;
      let closed = false;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        activeStreams--;
      };

      const timer = setInterval(() => {
        void (async () => {
          if (closed) return;
          try {
            ticks++;
            const current = await orders.getOrder(userId, orderId);
            if (current.state !== lastState) {
              lastState = current.state;
              res.write(`event: state\ndata: ${JSON.stringify(current)}\n\n`);
            } else if (ticks % 15 === 0) {
              res.write(': heartbeat\n\n');
            }
            if (current.state === 'DELIVERED' || current.state === 'CANCELLED') {
              cleanup();
              res.end();
            }
          } catch {
            cleanup();
            res.end();
          }
        })();
      }, 1000);

      req.on('close', cleanup);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
