import { createApp } from './api/app.js';
import { createDb, type Db } from './db/client.js';
import { migrate } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { AuthService } from './domain/auth.js';
import { CartService } from './domain/cart.js';
import { CatalogueIndex } from './domain/catalogue.js';
import { ConfirmationService } from './domain/confirmation.js';
import { OrderService } from './domain/orders.js';
import { GatewayLlmClient } from './genie/llm.js';
import { loadEnv } from './shared/env.js';

loadEnv();

const port = Number(process.env.PORT ?? 8080);
const databaseUrl = process.env.DATABASE_URL;
const tokenPepper = process.env.TOKEN_PEPPER ?? 'dev-pepper-change-me';
const simSpeed = Number(process.env.SIM_SPEED ?? 1) || 1;

let db: Db | undefined;
let app;

if (databaseUrl) {
  db = createDb(databaseUrl);
  await migrate(db);

  const countRows = await db`SELECT COUNT(*)::int AS count FROM restaurants`;
  const count = (countRows[0] as { count: number } | undefined)?.count ?? 0;
  if (count === 0) {
    const seeded = await seedDatabase(db);
    console.log(`Auto-seeded ${seeded.restaurants} restaurants and ${seeded.dishes} dishes.`);
  }

  const catalogue = await CatalogueIndex.fromDb(db);
  const auth = new AuthService(db, tokenPepper);
  const cart = new CartService(db, catalogue);
  const confirmation = new ConfirmationService(db, catalogue, auth, cart, simSpeed);
  const orders = new OrderService(db, catalogue, simSpeed);
  const llm = new GatewayLlmClient();
  app = createApp({ db, catalogue, auth, cart, confirmation, orders, llm });
} else {
  app = createApp();
}

const mode = process.env.SERVICE_MODE ?? 'all';
const server = app.listen(port, () => {
  console.log(`twiggy-genie (${mode}) listening on :${port}`);
});

function shutdown(signal: string): void {
  console.log(`received ${signal}, shutting down`);
  server.close(() => {
    if (db) {
      void db.end().then(() => process.exit(0));
    } else {
      process.exit(0);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
