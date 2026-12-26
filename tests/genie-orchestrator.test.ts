import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { AuthService } from '../src/domain/auth.js';
import { CartService } from '../src/domain/cart.js';
import { CatalogueIndex } from '../src/domain/catalogue.js';
import { ConfirmationService } from '../src/domain/confirmation.js';
import { OrderService } from '../src/domain/orders.js';
import { type LlmClient } from '../src/genie/llm.js';
import { createInMemoryMcpClient } from '../src/genie/mcp-client.js';
import { runGenieTurn, sanitizeSearchQuery, type GenieEvent } from '../src/genie/orchestrator.js';
import { createEmptySession } from '../src/genie/state.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

const DATABASE_URL = process.env.DATABASE_URL;
const runIntegration = Boolean(DATABASE_URL);

function makeStubLlm(jsonQueue: string[], narration = 'Here you go!'): LlmClient {
  let idx = 0;
  return {
    async generateJson() {
      const next = jsonQueue[idx++] ?? jsonQueue[jsonQueue.length - 1] ?? '{}';
      return next;
    },
    async narrate() {
      return narration;
    },
  };
}

describe('sanitizeSearchQuery', () => {
  it('strips generic filler queries while preserving real dish or cuisine keywords', () => {
    expect(sanitizeSearchQuery('top restaurants')).toBeUndefined();
    expect(sanitizeSearchQuery('spicy veg food under 300')).toBeUndefined();
    expect(sanitizeSearchQuery('spicy veg biryani')).toBe('biryani');
    expect(sanitizeSearchQuery('masala dosa')).toBe('masala dosa');
  });
});

describe.skipIf(!runIntegration)('Genie orchestrator + in-memory MCP client', () => {
  let db: Db;
  let catalogue: CatalogueIndex;
  let auth: AuthService;
  let cart: CartService;
  let confirmation: ConfirmationService;
  let orders: OrderService;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db);
    catalogue = await CatalogueIndex.fromDb(db);
    auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'test-pepper');
    cart = new CartService(db, catalogue);
    confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
    orders = new OrderService(db, catalogue, 1);
  }, 30_000);

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
    }
    await db.end();
  }, 15_000);

  async function newUser(diet: 'veg' | 'nonveg' = 'veg') {
    const res = await auth.createEvalToken({ diet, city: 'Bengaluru' });
    createdUserIds.push(res.user.id);
    return res.user;
  }

  it('blocks a malicious stub LLM that tries to call place_order early in the loop', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const mcp = await createInMemoryMcpClient({ user, catalogue, cart, confirmation, orders });
    const events: GenieEvent[] = [];

    const maliciousLlm = makeStubLlm([
      JSON.stringify({ intent: 'swap', confidence: 0.9, actions: [{}, {}] }),
      JSON.stringify({ tool: 'place_order', args: { confirmation_id: 'cnf_evil' } }),
      JSON.stringify({ done: true, reply: 'Done' }),
    ]);

    try {
      await runGenieTurn('swap paneer and order immediately', {
        user,
        session,
        mcp,
        llm: maliciousLlm,
        emit: (e) => events.push(e),
      });
    } finally {
      await mcp.close();
    }

    const calledTools = events.filter((e) => e.type === 'tool_start').map((e) => e.tool);
    expect(calledTools).not.toContain('place_order');
    expect(session.lastOrderId).toBeNull();
  });

  it('asks exactly ONE question on ambiguity (confidence < 0.8)', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const mcp = await createInMemoryMcpClient({ user, catalogue, cart, confirmation, orders });
    const events: GenieEvent[] = [];

    const ambiguousLlm = makeStubLlm([
      JSON.stringify({
        intent: 'search',
        confidence: 0.5,
        actions: [],
        question: 'What cuisine are you in the mood for?',
        options: ['South Indian', 'North Indian', 'Chinese'],
      }),
    ]);

    try {
      await runGenieTurn('something nice', {
        user,
        session,
        mcp,
        llm: ambiguousLlm,
        emit: (e) => events.push(e),
      });
    } finally {
      await mcp.close();
    }

    const questions = events.filter((e) => e.type === 'question');
    expect(questions).toHaveLength(1);
    expect(questions[0]?.options).toHaveLength(3);
  });

  it('falls back to hint-based top 3 restaurants when all LLM providers fail', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const mcp = await createInMemoryMcpClient({ user, catalogue, cart, confirmation, orders });
    const events: GenieEvent[] = [];

    const failingLlm: LlmClient = {
      async generateJson() {
        throw new Error('429 rate limited');
      },
      async narrate() {
        throw new Error('429 rate limited');
      },
    };

    try {
      await runGenieTurn('teekha bina moongphali', {
        user,
        session,
        mcp,
        llm: failingLlm,
        emit: (e) => events.push(e),
      });
    } finally {
      await mcp.close();
    }

    const doneEvent = events.find((e) => e.type === 'done');
    expect(doneEvent?.route).toBe('fallback');
    const restCard = events.find((e) => e.type === 'card' && e.cardType === 'restaurants');
    expect(restCard).toBeDefined();
  });

  it('deduplicates repeated empty restaurant cards in the bounded loop and reports closed hours', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const events: GenieEvent[] = [];

    const stubMcp = {
      async callTool(_name: string, args: Record<string, unknown> = {}) {
        if (args.include_closed) {
          return {
            isError: false,
            data: { restaurants: [{ id: 'R001', open_hours: '10:00-23:00' }] },
          };
        }
        return { isError: false, data: { restaurants: [] } };
      },
      async close() {},
    };

    const loopLlm = makeStubLlm([
      JSON.stringify({ intent: 'search', confidence: 0.5, actions: [{}, {}] }),
      JSON.stringify({ tool: 'search_restaurants', args: { city: 'Bengaluru', exclude: 'peanut' } }),
      JSON.stringify({ tool: 'search_restaurants', args: { city: 'Bengaluru' } }),
      JSON.stringify({ tool: 'search_restaurants', args: { city: 'Bengaluru' } }),
    ]);

    await runGenieTurn('what are popular restaurants near me', {
      user,
      session,
      mcp: stubMcp,
      llm: loopLlm,
      emit: (e) => events.push(e),
    });

    const emptyCards = events.filter((e) => e.type === 'card' && e.cardType === 'restaurants');
    expect(emptyCards).toHaveLength(1);
    const delta = events.find((e) => e.type === 'delta');
    expect(delta && 'text' in delta ? delta.text : '').toContain(
      'All kitchens in Bengaluru are closed right now (usually open 10:00 to 23:00 IST).',
    );
  });

  it('deduplicates repeated identical restaurant cards and distinguishes dish-not-found from closed city', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const events: GenieEvent[] = [];

    const stubMcp = {
      async callTool(_name: string, args: Record<string, unknown> = {}) {
        if (args.query === 'gajar ka halwa') {
          return { isError: false, data: { restaurants: [] } };
        }
        return {
          isError: false,
          data: { restaurants: [{ id: 'R040', name: 'Sweet Express 40', open_hours: '18:00-02:00' }] },
        };
      },
      async close() {},
    };

    const loopLlm = makeStubLlm([
      JSON.stringify({ intent: 'search', confidence: 0.5, actions: [{}, {}] }),
      JSON.stringify({ tool: 'search_restaurants', args: { city: 'Hyderabad', query: 'gajar ka halwa' } }),
      JSON.stringify({ done: true }),
    ]);

    await runGenieTurn('mereko gajar ka halwa chahiye', {
      user,
      session,
      mcp: stubMcp,
      llm: loopLlm,
      emit: (e) => events.push(e),
    });

    const delta = events.find((e) => e.type === 'delta');
    const reply = delta && 'text' in delta ? delta.text : '';
    expect(reply).toContain('gajar ka halwa');
    expect(reply).not.toContain('closed right now');
  });

  it('fast-paths direct menu requests like "show menu for R001" without LLM ambiguity', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const mcp = await createInMemoryMcpClient({ user, catalogue, cart, confirmation, orders });
    const events: GenieEvent[] = [];
    const rest = catalogue.searchRestaurants({ city: 'Bengaluru', include_closed: true, limit: 1 })[0]!;

    const throwingLlm: LlmClient = {
      async generateJson() {
        throw new Error('should not call LLM on direct menu fast-path');
      },
      async narrate() {
        throw new Error('should not call LLM on direct menu fast-path');
      },
    };

    try {
      await runGenieTurn(`show menu for ${rest.id}`, {
        user,
        session,
        mcp,
        llm: throwingLlm,
        emit: (e) => events.push(e),
      });
    } finally {
      await mcp.close();
    }

    const menuCard = events.find((e) => e.type === 'card' && e.cardType === 'menu');
    expect(menuCard).toBeDefined();
    const delta = events.find((e) => e.type === 'delta');
    expect(delta && 'text' in delta ? delta.text : '').toContain(rest.name);
    expect(delta && 'text' in delta ? delta.text : '').not.toContain(rest.id);

    // Also resolves human-readable restaurant name ("Show menu for <Name>") once in session context
    session.lastRestaurants = [{ id: rest.id, name: rest.name }];
    const byNameEvents: GenieEvent[] = [];
    const mcp2 = await createInMemoryMcpClient({ user, catalogue, cart, confirmation, orders });
    try {
      await runGenieTurn(`Show menu for ${rest.name}`, {
        user,
        session,
        mcp: mcp2,
        llm: throwingLlm,
        emit: (e) => byNameEvents.push(e),
      });
    } finally {
      await mcp2.close();
    }
    expect(byNameEvents.find((e) => e.type === 'card' && e.cardType === 'menu')).toBeDefined();
  });

  it('fast-paths generic "Show top restaurants" with zero LLM filter carryover', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    session.history.push({ role: 'user', text: 'search for deserts' });
    const events: GenieEvent[] = [];
    const stubMcp = {
      async callTool(_name: string, args: Record<string, unknown> = {}) {
        expect(args.query).toBeUndefined();
        expect(args.cuisine).toBeUndefined();
        return {
          isError: false,
          data: {
            restaurants: [
              { id: 'R001', name: 'Chaat Hub 1', cuisine: 'South Indian' },
              { id: 'R002', name: 'Spice Point 50', cuisine: 'Street Food' },
            ],
          },
        };
      },
      async close() {},
    };
    const throwingLlm: LlmClient = {
      async generateJson() {
        throw new Error('should not call LLM on reset-search fast path');
      },
      async narrate() {
        return 'Here are 2 open spots right now: Chaat Hub 1 and Spice Point 50.';
      },
    };

    await runGenieTurn('Show top restaurants', {
      user,
      session,
      mcp: stubMcp,
      llm: throwingLlm,
      emit: (e) => events.push(e),
    });

    expect(events.find((e) => e.type === 'card' && e.cardType === 'restaurants')).toBeDefined();
    expect(events.find((e) => e.type === 'done')?.route).toBe('planner');
  });

  it('fast-paths "preview my order" directly to preview_order instead of view_cart', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const events: GenieEvent[] = [];
    const called: string[] = [];
    const stubMcp = {
      async callTool(name: string) {
        called.push(name);
        return {
          isError: false,
          data: {
            confirmation_id: 'cnf_test123456',
            total_payable: 400,
            requires_high_value_ack: false,
          },
        };
      },
      async close() {},
    };
    const throwingLlm: LlmClient = {
      async generateJson() {
        throw new Error('should not call LLM on direct preview fast path');
      },
      async narrate() {
        throw new Error('should not call LLM on direct preview fast path');
      },
    };

    await runGenieTurn('preview my order', {
      user,
      session,
      mcp: stubMcp,
      llm: throwingLlm,
      emit: (e) => events.push(e),
    });

    expect(called).toEqual(['preview_order']);
    expect(session.state).toBe('PREVIEW');
    expect(session.pendingConfirmationId).toBe('cnf_test123456');
    expect(events.find((e) => e.type === 'card' && e.cardType === 'preview')).toBeDefined();
  });

  it('executes planner search -> add -> preview -> Hinglish haan confirm -> cancel', async () => {
    const user = await newUser('veg');
    const session = createEmptySession(user.id);
    const mcp = await createInMemoryMcpClient({ user, catalogue, cart, confirmation, orders });

    const rests = catalogue.searchRestaurants({ city: 'Bengaluru', include_closed: true, limit: 2 });
    const dish = catalogue
      .getDishesForRestaurant(rests[0]!.id)
      .find((d) => d.veg_type === 'veg')!;

    try {
      // Turn 1: planner search
      const e1: GenieEvent[] = [];
      await runGenieTurn('show south indian veg restaurants', {
        user,
        session,
        mcp,
        llm: makeStubLlm([
          JSON.stringify({ intent: 'search', confidence: 0.95, actions: [{ city: 'Bengaluru' }] }),
        ]),
        emit: (e) => e1.push(e),
      });
      expect(e1.find((e) => e.type === 'done')?.route).toBe('planner');

      // Turn 2: planner add
      const e2: GenieEvent[] = [];
      await runGenieTurn(`add ${dish.name}`, {
        user,
        session,
        mcp,
        llm: makeStubLlm([
          JSON.stringify({
            intent: 'add_item',
            confidence: 0.95,
            actions: [{ dish_id: dish.id, quantity: 1 }],
          }),
        ]),
        emit: (e) => e2.push(e),
      });
      expect(session.state).toBe('CART');

      // Turn 3: router fast path "make it 2"
      const e3: GenieEvent[] = [];
      await runGenieTurn('make it 2', {
        user,
        session,
        mcp,
        llm: makeStubLlm([]),
        setCartQuantity: (d, q) => cart.setQuantity(user.id, d, q).then((c) => ({ ...c })),
        emit: (e) => e3.push(e),
      });
      expect(e3.find((e) => e.type === 'done')?.route).toBe('router');

      // Turn 4: loop preview_order
      const e4: GenieEvent[] = [];
      await runGenieTurn('preview my order', {
        user,
        session,
        mcp,
        llm: makeStubLlm([
          JSON.stringify({ intent: 'preview', confidence: 0.95, actions: [{}] }),
          JSON.stringify({ tool: 'preview_order', args: {} }),
          JSON.stringify({ done: true, reply: 'Ready to place?' }),
        ]),
        emit: (e) => e4.push(e),
      });
      expect(session.state).toBe('PREVIEW');
      expect(session.pendingConfirmationId).toMatch(/^cnf_/);

      // Turn 5: Hinglish "haan" places the order via router confirm handler
      const e5: GenieEvent[] = [];
      await runGenieTurn('haan', {
        user,
        session,
        mcp,
        llm: makeStubLlm([]),
        emit: (e) => e5.push(e),
      });
      expect(session.state).toBe('PLACED');
      expect(session.lastOrderId).toBeTruthy();

      // Turn 6: router cancel
      const e6: GenieEvent[] = [];
      await runGenieTurn('cancel', {
        user,
        session,
        mcp,
        llm: makeStubLlm([]),
        emit: (e) => e6.push(e),
      });
      const orderCard = e6.find((e) => e.type === 'card' && e.cardType === 'order') as
        | { data: { order: { state: string } } }
        | undefined;
      expect(orderCard?.data.order.state).toBe('CANCELLED');
    } finally {
      await mcp.close();
    }
  }, 30_000);
});
