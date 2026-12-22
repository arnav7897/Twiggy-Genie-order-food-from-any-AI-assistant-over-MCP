import { readFileSync } from 'node:fs';
import { type Db } from './client.js';

export async function migrate(db: Db): Promise<void> {
  const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  await db.unsafe(schema);
}
