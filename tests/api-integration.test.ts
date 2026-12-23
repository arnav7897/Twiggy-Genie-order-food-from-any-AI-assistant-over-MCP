import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';
import { createDb, type Db } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { AuthService } from '../src/domain/auth.js';
import { CartService } from '../src/domain/cart.js';
import { CatalogueIndex } from '../src/domain/catalogue.js';
import { ConfirmationService } from '../src/domain/confirmation.js';
import { OrderService } from '../src/domain/orders.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

const DATABASE_URL = process.env.DATABASE_URL;
const runIntegration = Boolean(DATABASE_URL);

describe.skipIf(!runIntegration)('Phase 1 Commerce REST API + Neon integration', () => {
  let db: Db;
  let catalogue: CatalogueIndex;
  let auth: AuthService;
  let cart: CartService;
  let confirmation: ConfirmationService;
  let orders: OrderService;
  let app: ReturnType<typeof createApp>;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db);
    catalogue = await CatalogueIndex.fromDb(db);
    auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'test-pepper');
    cart = new CartService(db, catalogue);
    confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
    orders = new OrderService(db, catalogue, 1);
    app = createApp({ db, catalogue, auth, cart, confirmation, orders, originSecret: '' });
  }, 30_000);

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
    }
    await db.end();
  }, 15_000);

  it('GET /readyz returns 200 ok', async () => {
    const res = await request(app).get('/readyz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('supports signup, login, profile GET/PATCH, and rejects wrong password', async () => {
    const email = `phase1-${Date.now()}@example.com`;
    const signup = await request(app).post('/api/auth/signup').send({
      email,
      password: 'strong-password-1',
      name: 'Arnav Test',
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 450,
    });
    expect(signup.status).toBe(201);
    createdUserIds.push(signup.body.user.id);
    expect(signup.body.token).toBeTypeOf('string');
    expect(signup.body.user.password_hash).toBeUndefined();

    const badLogin = await request(app).post('/api/auth/login').send({
      email,
      password: 'wrong-password-1',
    });
    expect(badLogin.status).toBe(401);

    const login = await request(app).post('/api/auth/login').send({
      email,
      password: 'strong-password-1',
    });
    expect(login.status).toBe(200);
    const token = login.body.token as string;

    const prof = await request(app).get('/api/auth/profile').set('authorization', `Bearer ${token}`);
    expect(prof.status).toBe(200);
    expect(prof.body.user.diet).toBe('veg');

    const patched = await request(app)
      .patch('/api/auth/profile')
      .set('authorization', `Bearer ${token}`)
      .send({ diet: 'jain', budget: 600 });
    expect(patched.status).toBe(200);
    expect(patched.body.user.diet).toBe('jain');
    expect(patched.body.user.budget).toBe(600);
  }, 20_000);

  it('handles 6 concurrent signups without 5xx errors', async () => {
    const base = Date.now();
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(app)
          .post('/api/auth/signup')
          .send({
            email: `burst-${base}-${i}@example.com`,
            password: 'concurrent-password-1',
            diet: 'veg',
            city: 'Bengaluru',
          }),
      ),
    );
    for (const r of responses) {
      expect(r.status).toBe(201);
      createdUserIds.push(r.body.user.id);
    }
  }, 30_000);

  it('mints /api/eval/token for all 4 diets, rejects invalid diet, and authenticates /mcp', async () => {
    for (const diet of ['veg', 'eggetarian', 'non-veg', 'jain']) {
      const res = await request(app).post('/api/eval/token').send({
        diet,
        allergens: ['peanut'],
        city: 'Bengaluru',
      });
      expect(res.status).toBe(201);
      createdUserIds.push(res.body.user.id);
    }

    const badDiet = await request(app).post('/api/eval/token').send({
      diet: 'vegan',
      city: 'Bengaluru',
    });
    expect(badDiet.status).toBe(400);
    expect(badDiet.body.error.code).toBe('INVALID_ARGUMENT');

    const evalRes = await request(app).post('/api/eval/token').send({
      diet: 'veg',
      city: 'Bengaluru',
    });
    createdUserIds.push(evalRes.body.user.id);
    const token = evalRes.body.token as string;

    const mcpRes = await request(app)
      .post('/mcp')
      .set('authorization', `Bearer ${token}`)
      .set('content-type', 'application/json')
      .set('accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'integration', version: '1.0' },
        },
      });
    expect(mcpRes.status).toBe(200);
    expect(mcpRes.body.result.serverInfo.name).toBe('twiggy-genie');
  }, 20_000);

  it('serves restaurants, menus, single-restaurant cart rules, and user isolation', async () => {
    const u1 = await request(app).post('/api/eval/token').send({ diet: 'veg', city: 'Bengaluru' });
    const u2 = await request(app).post('/api/eval/token').send({ diet: 'veg', city: 'Bengaluru' });
    createdUserIds.push(u1.body.user.id, u2.body.user.id);
    const t1 = u1.body.token as string;
    const t2 = u2.body.token as string;

    const listRes = await request(app).get('/api/restaurants?city=Bengaluru&limit=5');
    expect(listRes.status).toBe(200);
    expect(listRes.body.restaurants.length).toBeGreaterThanOrEqual(2);

    const rA = listRes.body.restaurants[0].id as string;
    const rB = listRes.body.restaurants[1].id as string;
    const menuA = await request(app).get(`/api/restaurants/${rA}/menu?veg=true`);
    const menuB = await request(app).get(`/api/restaurants/${rB}/menu?veg=true`);
    expect(menuA.status).toBe(200);
    const dishA = menuA.body.dishes[0].id as string;
    const dishB = menuB.body.dishes[0].id as string;

    const add1 = await request(app)
      .post('/api/cart/items')
      .set('authorization', `Bearer ${t1}`)
      .send({ dish_id: dishA, quantity: 2 });
    expect(add1.status).toBe(200);
    expect(add1.body.cart.item_count).toBe(2);

    // User 2's cart remains isolated and empty
    const cart2 = await request(app).get('/api/cart').set('authorization', `Bearer ${t2}`);
    expect(cart2.status).toBe(200);
    expect(cart2.body.cart.items).toEqual([]);

    // Mixed-restaurant conflict
    const conflict = await request(app)
      .post('/api/cart/items')
      .set('authorization', `Bearer ${t1}`)
      .send({ dish_id: dishB, quantity: 1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('CART_RESTAURANT_CONFLICT');

    // replace_cart switches restaurant cleanly
    const replaced = await request(app)
      .post('/api/cart/items')
      .set('authorization', `Bearer ${t1}`)
      .send({ dish_id: dishB, quantity: 1, replace_cart: true });
    expect(replaced.status).toBe(200);
    expect(replaced.body.cart.restaurant_id).toBe(rB);

    const updated = await request(app)
      .patch(`/api/cart/items/${dishB}`)
      .set('authorization', `Bearer ${t1}`)
      .send({ quantity: 3 });
    expect(updated.status).toBe(200);
    expect(updated.body.cart.item_count).toBe(3);

    const removed = await request(app)
      .delete(`/api/cart/items/${dishB}`)
      .set('authorization', `Bearer ${t1}`);
    expect(removed.status).toBe(200);
    expect(removed.body.cart.items).toEqual([]);
  }, 20_000);

  it('places idempotent orders, isolates users, handles cancel races, and survives fresh OrderService', async () => {
    const u1 = await request(app).post('/api/eval/token').send({ diet: 'veg', city: 'Bengaluru' });
    const u2 = await request(app).post('/api/eval/token').send({ diet: 'veg', city: 'Bengaluru' });
    createdUserIds.push(u1.body.user.id, u2.body.user.id);
    const t1 = u1.body.token as string;
    const t2 = u2.body.token as string;

    const restRes = await request(app).get('/api/restaurants?city=Bengaluru&limit=2');
    const rA = restRes.body.restaurants[0].id as string;
    const menuA = await request(app).get(`/api/restaurants/${rA}/menu?veg=true`);
    const dishA = menuA.body.dishes[0].id as string;

    await request(app)
      .post('/api/cart/items')
      .set('authorization', `Bearer ${t1}`)
      .send({ dish_id: dishA, quantity: 1 });

    const idemKey = `order-${Date.now()}`;
    const p1 = await request(app)
      .post('/api/orders')
      .set('authorization', `Bearer ${t1}`)
      .set('idempotency-key', idemKey);
    expect(p1.status).toBe(201);
    const orderId = p1.body.order.id as string;

    // Duplicate click with same Idempotency-Key returns same order without error
    const p2 = await request(app)
      .post('/api/orders')
      .set('authorization', `Bearer ${t1}`)
      .set('idempotency-key', idemKey);
    expect(p2.status).toBe(201);
    expect(p2.body.order.id).toBe(orderId);

    // User 2 cannot read User 1's order (404, never leaks existence)
    const foreignOrder = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('authorization', `Bearer ${t2}`);
    expect(foreignOrder.status).toBe(404);
    expect(foreignOrder.body.error.code).toBe('ORDER_NOT_FOUND');

    const badOrderId = await request(app)
      .get('/api/orders/not-a-uuid')
      .set('authorization', `Bearer ${t1}`);
    expect(badOrderId.status).toBe(404);

    // Fresh OrderService instance ("restarted process") reads persisted order and computes progression
    const freshOrders = new OrderService(db, catalogue, 1);
    const futureCheck = await freshOrders.getOrder(
      u1.body.user.id,
      orderId,
      new Date(Date.now() + 60 * 60_000),
    );
    expect(futureCheck.state).toBe('DELIVERED');

    // Parallel cancel race yields CANCELLED cleanly on both calls
    const [c1, c2] = await Promise.all([
      request(app).post(`/api/orders/${orderId}/cancel`).set('authorization', `Bearer ${t1}`),
      request(app).post(`/api/orders/${orderId}/cancel`).set('authorization', `Bearer ${t1}`),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    expect(c1.body.order.state).toBe('CANCELLED');
    expect(c2.body.order.state).toBe('CANCELLED');
  }, 25_000);

  it('rejects late cancel once PREPARING and streams SSE updates to DELIVERED', async () => {
    const fastOrders = new OrderService(db, catalogue, 2000);
    const fastApp = createApp({
      db,
      catalogue,
      auth,
      cart,
      confirmation,
      orders: fastOrders,
      originSecret: '',
    });

    const u = await request(fastApp).post('/api/eval/token').send({ diet: 'veg', city: 'Bengaluru' });
    createdUserIds.push(u.body.user.id);
    const token = u.body.token as string;

    const restRes = await request(fastApp).get('/api/restaurants?city=Bengaluru&limit=1');
    const rA = restRes.body.restaurants[0].id as string;
    const menuA = await request(fastApp).get(`/api/restaurants/${rA}/menu?veg=true`);
    const dishA = menuA.body.dishes[0].id as string;

    await request(fastApp)
      .post('/api/cart/items')
      .set('authorization', `Bearer ${token}`)
      .send({ dish_id: dishA, quantity: 1 });

    const placed = await request(fastApp)
      .post('/api/orders')
      .set('authorization', `Bearer ${token}`);
    expect(placed.status).toBe(201);
    const orderId = placed.body.order.id as string;

    // Wait 120 ms at 2000x speed -> 240,000 ms (4 sim min) -> PREPARING
    await new Promise((r) => setTimeout(r, 120));
    const lateCancel = await request(fastApp)
      .post(`/api/orders/${orderId}/cancel`)
      .set('authorization', `Bearer ${token}`);
    expect(lateCancel.status).toBe(409);
    expect(lateCancel.body.error.code).toBe('CANNOT_CANCEL');

    // SSE stream emits initial state and auto-closes at DELIVERED
    const sseRes = await request(fastApp)
      .get(`/api/orders/${orderId}/stream`)
      .set('authorization', `Bearer ${token}`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.text).toContain('event: state');
    expect(sseRes.text).toContain('"state":"DELIVERED"');
  }, 20_000);
});
