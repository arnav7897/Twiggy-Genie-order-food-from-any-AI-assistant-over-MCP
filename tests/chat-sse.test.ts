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
import { type LlmClient } from '../src/genie/llm.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

const DATABASE_URL = process.env.DATABASE_URL;
const runIntegration = Boolean(DATABASE_URL);

describe.skipIf(!runIntegration)('POST /api/chat SSE endpoint', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;
  let token = '';
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db);
    const catalogue = await CatalogueIndex.fromDb(db);
    const auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'test-pepper');
    const cart = new CartService(db, catalogue);
    const confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
    const orders = new OrderService(db, catalogue, 1);
    const stubLlm: LlmClient = {
      async generateJson() {
        return JSON.stringify({ intent: 'search', confidence: 0.95, actions: [{ city: 'Bengaluru' }] });
      },
      async narrate() {
        return 'Here are the top safe spots in Bengaluru!';
      },
    };
    app = createApp({ db, catalogue, auth, cart, confirmation, orders, llm: stubLlm, originSecret: '' });

    const evalRes = await auth.createEvalToken({ diet: 'veg', city: 'Bengaluru' });
    createdUserIds.push(evalRes.user.id);
    token = evalRes.token;
  }, 30_000);

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
    }
    await db.end();
  }, 15_000);

  it('rejects unauthenticated and empty messages cleanly', async () => {
    expect((await request(app).post('/api/chat').send({ message: 'hi' })).status).toBe(401);
    const empty = await request(app)
      .post('/api/chat')
      .set('authorization', `Bearer ${token}`)
      .send({ message: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('streams SSE events for a planner turn and resets session', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set('authorization', `Bearer ${token}`)
      .send({ message: 'show veg restaurants' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.text).toContain('event: status');
    expect(res.text).toContain('event: tool_start');
    expect(res.text).toContain('event: card');
    expect(res.text).toContain('event: done');

    const del = await request(app)
      .delete('/api/chat/session')
      .set('authorization', `Bearer ${token}`);
    expect(del.status).toBe(200);
    expect(del.body.state).toBe('IDLE');
  }, 20_000);
});
