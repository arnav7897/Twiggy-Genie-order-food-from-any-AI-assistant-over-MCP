import postgres from 'postgres';

export type Db = postgres.Sql;

export function createDb(databaseUrl: string): Db {
  return postgres(databaseUrl, {
    max: 8,
    prepare: false, // Neon PgBouncer pooler safe
    idle_timeout: 20,
    connect_timeout: 15,
    onnotice: () => {},
  });
}

export async function pingDb(db: Db): Promise<boolean> {
  try {
    await db`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
