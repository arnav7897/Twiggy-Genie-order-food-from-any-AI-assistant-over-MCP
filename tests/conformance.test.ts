import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';
import { createDb, type Db } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { loadSanitisedCatalogue } from '../src/db/seed.js';
import { AuthService } from '../src/domain/auth.js';
import { CartService } from '../src/domain/cart.js';
import { CatalogueIndex } from '../src/domain/catalogue.js';
import { ConfirmationService } from '../src/domain/confirmation.js';
import { OrderService } from '../src/domain/orders.js';
import { runConformanceSuite } from '../src/mcp/conformance-suite.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

const DATABASE_URL = process.env.DATABASE_URL;
const runIntegration = Boolean(DATABASE_URL);

describe.skipIf(!runIntegration)('Genie-free MCP conformance suite (R5)', () => {
  let db: Db;
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    db = createDb(DATABASE_URL!);
    await migrate(db);
    const catalogue = await CatalogueIndex.fromDb(db);
    const auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'test-pepper');
    const cart = new CartService(db, catalogue);
    const confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
    const orders = new OrderService(db, catalogue, 1);
    const app = createApp({ db, catalogue, auth, cart, confirmation, orders, originSecret: '' });

    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
  }, 30_000);

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
    }
    await closeServer();
    await db.end();
  }, 20_000);

  it('passes full MCP conformance, 30+ negative cases, and 200 fuzz payloads with 0 HTTP 500s', async () => {
    const catalogueData = loadSanitisedCatalogue();
    const report = await runConformanceSuite(baseUrl, catalogueData);
    createdUserIds.push(...report.createdUserIds);
    expect(report.toolsChecked).toBe(8);
    expect(report.negativeCases).toBeGreaterThanOrEqual(30);
    expect(report.fuzzPayloads).toBe(200);
  }, 60_000);
});
