import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/api/app.js';
import { createDb } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { AuthService } from '../src/domain/auth.js';
import { CartService } from '../src/domain/cart.js';
import { CatalogueIndex } from '../src/domain/catalogue.js';
import { ConfirmationService } from '../src/domain/confirmation.js';
import { OrderService } from '../src/domain/orders.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] ?? 0);
}

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL is required for npm run loadtest');
  process.exit(1);
}

const VIRTUAL_USERS = 10;
const FLOWS_PER_USER = 5;
const CONCURRENT_SIGNUPS = 6;

const db = createDb(DATABASE_URL);
await migrate(db);
const catalogue = await CatalogueIndex.fromDb(db);
const auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'loadtest-pepper');
const cart = new CartService(db, catalogue);
const confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
const orders = new OrderService(db, catalogue, 1);
const app = createApp({ db, catalogue, auth, cart, confirmation, orders, originSecret: '' });

const server = app.listen(0);
const { port } = server.address() as AddressInfo;
const baseUrl = `http://127.0.0.1:${port}`;
const createdUserIds: string[] = [];
const orderIds = new Set<string>();
const flowLatencies: number[] = [];
let errors = 0;
let duplicateOrders = 0;
let peakRssBytes = process.memoryUsage().rss;

const rssSampler = setInterval(() => {
  peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
}, 100);

try {
  // Run 6 concurrent signups in parallel with 10 virtual users × 5 full order flows
  const signupTask = Promise.all(
    Array.from({ length: CONCURRENT_SIGNUPS }, async (_, i) => {
      const email = `load-signup-${Date.now()}-${i}@example.com`;
      const res = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          password: 'loadtest-password-1',
          diet: 'veg',
          city: 'Bengaluru',
        }),
      });
      if (res.status !== 201) {
        errors++;
        return;
      }
      const data = (await res.json()) as { user: { id: string } };
      createdUserIds.push(data.user.id);
    }),
  );

  const openRests = catalogue.searchRestaurants({ city: 'Bengaluru', limit: 5 });
  const safeVegDish = catalogue
    .getDishesForRestaurant(openRests[0]!.id)
    .find((d) => d.veg_type === 'veg')!;

  const userTasks = Promise.all(
    Array.from({ length: VIRTUAL_USERS }, async () => {
      const tokRes = await fetch(`${baseUrl}/api/eval/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', city: 'Bengaluru' }),
      });
      if (tokRes.status !== 201) {
        errors++;
        return;
      }
      const tokData = (await tokRes.json()) as { token: string; user: { id: string } };
      createdUserIds.push(tokData.user.id);

      const client = new Client({ name: 'load-vu', version: '1.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${tokData.token}` } },
      });
      await client.connect(transport);

      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await client.callTool({ name, arguments: args });
        const text =
          (res.content as Array<{ type: string; text?: string }>).find((c) => c.type === 'text')
            ?.text ?? '{}';
        return { isError: Boolean(res.isError), data: JSON.parse(text) as Record<string, unknown> };
      };

      try {
        for (let f = 0; f < FLOWS_PER_USER; f++) {
          const t0 = performance.now();
          const added = await call('add_to_cart', { dish_id: safeVegDish.id, quantity: 1 });
          if (added.isError) {
            errors++;
            continue;
          }
          const preview = await call('preview_order');
          if (preview.isError) {
            errors++;
            continue;
          }
          const cnfId = String(preview.data.confirmation_id ?? '');
          const placed = await call('place_order', { confirmation_id: cnfId });
          if (placed.isError) {
            errors++;
            continue;
          }
          const orderId = String((placed.data.order as { id?: string } | undefined)?.id ?? '');
          if (orderIds.has(orderId)) duplicateOrders++;
          orderIds.add(orderId);

          const tracked = await call('track_order', { order_id: orderId });
          const cancelled = await call('cancel_order', { order_id: orderId });
          if (tracked.isError || cancelled.isError) errors++;
          flowLatencies.push(performance.now() - t0);
        }
      } finally {
        await client.close();
      }
    }),
  );

  await Promise.all([signupTask, userTasks]);
  clearInterval(rssSampler);
  peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);

  const peakRssMb = Number((peakRssBytes / (1024 * 1024)).toFixed(1));
  console.log(
    JSON.stringify(
      {
        virtualUsers: VIRTUAL_USERS,
        flowsPerUser: FLOWS_PER_USER,
        totalOrdersPlaced: orderIds.size,
        concurrentSignups: CONCURRENT_SIGNUPS,
        errors,
        duplicateOrders,
        p50FlowMs: percentile(flowLatencies, 50),
        p95FlowMs: percentile(flowLatencies, 95),
        peakRssMb,
        within1GbBudget: peakRssMb < 1024,
      },
      null,
      2,
    ),
  );

  if (errors > 0 || duplicateOrders > 0 || peakRssMb >= 1024) {
    process.exitCode = 1;
  }
} finally {
  clearInterval(rssSampler);
  if (createdUserIds.length > 0) {
    await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
}
