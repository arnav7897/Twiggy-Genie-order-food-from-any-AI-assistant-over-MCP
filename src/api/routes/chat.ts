import express, { Router } from 'express';
import { z } from 'zod';
import type { AuthService } from '../../domain/auth.js';
import type { CartService } from '../../domain/cart.js';
import type { CatalogueIndex } from '../../domain/catalogue.js';
import type { ConfirmationService } from '../../domain/confirmation.js';
import type { OrderService } from '../../domain/orders.js';
import { type LlmClient } from '../../genie/llm.js';
import { createInMemoryMcpClient } from '../../genie/mcp-client.js';
import { runGenieTurn, type GenieEvent } from '../../genie/orchestrator.js';
import { SessionStore } from '../../genie/state.js';
import { AppError, toEnvelope } from '../../shared/errors.js';
import { getAuthUser, requireUserAuth } from '../middleware/auth.js';

const ChatBodySchema = z.object({
  message: z.string().trim().min(1).max(500),
  active_restaurant_id: z.string().trim().regex(/^R\d{3}$/).optional(),
});

export interface ChatRouterDeps {
  auth: AuthService;
  catalogue: CatalogueIndex;
  cart: CartService;
  confirmation: ConfirmationService;
  orders: OrderService;
  llm: LlmClient;
  sessions?: SessionStore;
}

export function createChatRouter(deps: ChatRouterDeps): Router {
  const { auth, catalogue, cart, confirmation, orders, llm } = deps;
  const sessions = deps.sessions ?? new SessionStore();
  const router = Router();

  router.use(express.json({ limit: '100kb' }));

  router.get('/chat/session', requireUserAuth(auth), (_req, res) => {
    const s = sessions.get(getAuthUser(res).id);
    res.status(200).json({
      state: s.state,
      history: s.history,
      lastOrderId: s.lastOrderId,
      pendingConfirmationId: s.pendingConfirmationId,
      requiresHighValueAck: s.requiresHighValueAck,
    });
  });

  router.delete('/chat/session', requireUserAuth(auth), (_req, res) => {
    const s = sessions.reset(getAuthUser(res).id);
    res.status(200).json({ state: s.state, history: s.history });
  });

  router.post('/chat', requireUserAuth(auth), async (req, res, next) => {
    const parsed = ChatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      next(
        new AppError('INVALID_ARGUMENT', 'Message must be a non-empty string up to 500 characters', {
          hint: 'Send {"message": "..."}',
          details: { field: 'message' },
        }),
      );
      return;
    }

    const user = getAuthUser(res);
    const session = sessions.get(user.id);
    if (
      parsed.data.active_restaurant_id &&
      parsed.data.active_restaurant_id !== session.lastRestaurantId
    ) {
      session.lastRestaurantId = parsed.data.active_restaurant_id;
      session.lastDishes = [];
      session.lastDishIds = [];
      session.lastDishId = null;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    const emit = (event: GenieEvent) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    const mcp = await createInMemoryMcpClient({
      user,
      catalogue,
      cart,
      confirmation,
      orders,
    });

    try {
      await runGenieTurn(parsed.data.message, {
        user,
        session,
        mcp,
        llm,
        setCartQuantity: async (dishId, qty) => ({ ...(await cart.setQuantity(user.id, dishId, qty)) }),
        removeCartItem: async (dishId) => ({ ...(await cart.removeItem(user.id, dishId)) }),
        emit,
      });
    } catch (err) {
      if (!closed && !res.writableEnded) {
        const env = toEnvelope(err);
        res.write(`event: error\ndata: ${JSON.stringify(env)}\n\n`);
      }
    } finally {
      await mcp.close();
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}
