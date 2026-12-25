/**
 * Postgres two ways, same SQL:
 * - default: PGlite, real Postgres compiled to run inside Node. No Docker needed.
 * - --docker: the pgvector container from docker-compose.yml.
 */
import { readFileSync } from 'node:fs';
import type { RetrievedChunk } from '../stable-interfaces.ts';
import { hashingEmbedder } from './embed.ts';

export type Row = Record<string, unknown>;
export type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;

export type Db = {
  /** One transaction on one connection. Rolls back when `work` throws. */
  tx<T>(work: (query: Query) => Promise<T>): Promise<T>;
};

export type OpenDb = {
  engine: string;
  /** Signed in as sahayak_app. Your code uses only this one. */
  app: Db;
  /** Signed in as the superuser. For setup and tests, never for the app. */
  owner: Db;
  close(): Promise<void>;
};

const OWNER_URL =
  process.env.SAHAYAK_OWNER_DATABASE_URL ??
  'postgres://postgres:local_owner_only@127.0.0.1:54329/sahayak';
const APP_URL =
  process.env.SAHAYAK_DATABASE_URL ??
  'postgres://sahayak_app:local_app_only@127.0.0.1:54329/sahayak';

const file = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** Opens the database, rebuilds sahayak_chunk and loads the fixtures. */
export async function openDb(options: {
  docker: boolean;
  rules: 'starter' | 'reference';
}): Promise<OpenDb> {
  const schema = file('db/schema.sql');
  const rules = file(`db/${options.rules}-rules.sql`);
  const db = options.docker ? await openPostgres(schema) : await openPglite(schema);
  await db.owner.tx(async (query) => {
    const tenants = JSON.parse(file('fixtures/tenants.json')) as Record<string, RetrievedChunk[]>;
    for (const [tenantId, chunks] of Object.entries(tenants)) {
      for (const c of chunks) {
        const searchText = `${c.text} ${c.source.replace(/\.\w+$/, '').replace(/[^\w]+/g, ' ')}`;
        await query(
          `INSERT INTO sahayak_chunk (chunk_id, tenant_id, body, source_uri, search_text, embedding)
           VALUES ($1, $2, $3, $4, $5, $6::vector)`,
          [c.id, tenantId, c.text, c.source, searchText, JSON.stringify(hashingEmbedder(searchText))]
        );
      }
    }
  });
  await db.runScript(rules);
  return db;
}

type Opened = OpenDb & { runScript(sql: string): Promise<void> };

async function openPglite(schema: string): Promise<Opened> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const lite = await PGlite.create({ extensions: { vector } });
  await lite.exec(schema);
  const as = (role: string | null): Db => ({
    tx: (work) =>
      lite.transaction(async (t) => {
        // One connection serves both roles here, so switch for each transaction.
        if (role) await t.exec(`SET LOCAL ROLE ${role}`);
        return work(async (sql, params) => (await t.query<Row>(sql, params)).rows);
      }),
  });
  return {
    engine: 'PGlite (in process)',
    app: as('sahayak_app'),
    owner: as(null),
    runScript: async (sql) => void (await lite.exec(sql)),
    close: () => lite.close(),
  };
}

async function openPostgres(schema: string): Promise<Opened> {
  const { default: pg } = await import('pg');
  const owner = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  try {
    await owner.query(schema);
  } catch (e) {
    await owner.end();
    const code = (e as { code?: string }).code;
    if (code === 'ECONNREFUSED') {
      throw new Error('No Postgres on that address. Run `npm run db:up`, or drop --docker.');
    }
    throw e;
  }
  // Two connections, so tests can catch a tenant that stays behind on a reused one.
  const app = new pg.Pool({ connectionString: APP_URL, max: 2 });
  const on = (pool: typeof app): Db => ({
    async tx(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(async (sql, params) => (await client.query<Row>(sql, params)).rows);
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
  });
  return {
    engine: 'Postgres in Docker',
    app: on(app),
    owner: on(owner),
    runScript: async (sql) => void (await owner.query(sql)),
    close: async () => void (await Promise.all([app.end(), owner.end()])),
  };
}
