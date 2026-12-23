import type { AddressInfo } from 'node:net';
import { createApp } from '../src/api/app.js';
import { createDb } from '../src/db/client.js';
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

const externalUrl = process.env.CONFORMANCE_URL?.replace(/\/$/, '');
const databaseUrl = process.env.DATABASE_URL;
const catalogueData = loadSanitisedCatalogue();

if (externalUrl) {
  const report = await runConformanceSuite(externalUrl, catalogueData);
  console.log(
    `Conformance passed against ${externalUrl}: ${report.toolsChecked} tools, ${report.negativeCases} negative cases, ${report.fuzzPayloads} fuzz payloads (0 HTTP 500s).`,
  );
} else {
  if (!databaseUrl) {
    console.error('Set CONFORMANCE_URL or DATABASE_URL to run conformance suite.');
    process.exit(1);
  }
  const db = createDb(databaseUrl);
  await migrate(db);
  const catalogue = await CatalogueIndex.fromDb(db);
  const auth = new AuthService(db, process.env.TOKEN_PEPPER ?? 'conformance-pepper');
  const cart = new CartService(db, catalogue);
  const confirmation = new ConfirmationService(db, catalogue, auth, cart, 1);
  const orders = new OrderService(db, catalogue, 1);
  const app = createApp({ db, catalogue, auth, cart, confirmation, orders, originSecret: '' });

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  let createdUserIds: string[] = [];

  try {
    const report = await runConformanceSuite(baseUrl, catalogueData);
    createdUserIds = report.createdUserIds;
    console.log(
      `Conformance passed (Genie-free): ${report.toolsChecked} tools, ${report.negativeCases} negative cases, ${report.fuzzPayloads} fuzz payloads (0 HTTP 500s).`,
    );
  } finally {
    if (createdUserIds.length > 0) {
      await db`DELETE FROM users WHERE id = ANY(${createdUserIds})`;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.end();
  }
}
