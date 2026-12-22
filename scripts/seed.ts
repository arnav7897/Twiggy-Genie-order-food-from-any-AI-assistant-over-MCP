import { createDb } from '../src/db/client.js';
import { seedDatabase } from '../src/db/seed.js';
import { loadEnv } from '../src/shared/env.js';

loadEnv();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const db = createDb(databaseUrl);
try {
  const result = await seedDatabase(db);
  console.log(
    `Seeded ${result.restaurants} restaurants (${result.rewritten} descriptions sanitised) and ${result.dishes} dishes.`,
  );
} finally {
  await db.end();
}
