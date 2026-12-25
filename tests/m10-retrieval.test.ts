/**
 * Milestone 10: retrieval in Postgres that cannot cross tenants.
 * Runs on PGlite by default. Add --docker to use the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import type { RetrievedChunk, Retriever } from '../src/stable-interfaces.ts';
import { openDb } from '../src/kit/db.ts';
import type { Db } from '../src/kit/db.ts';
import { hashingEmbedder } from '../src/kit/embed.ts';
import { implName, load } from '../src/kit/impl.ts';

const { MemoryTenantRetriever } = await load('compose');
const { PgRetriever } = await load('pg-retriever');

const json = <T>(path: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8')) as T;
const tenants = json<Record<string, RetrievedChunk[]>>('tenants.json');
const labelled = json<{
  cases: { id: string; tenantId: string; text: string; tags: string[]; goldChunkIds: string[] }[];
}>('eval/labelled-queries.json');

const db = await openDb({ docker: process.argv.includes('--docker'), rules: implName });
after(() => db.close());
const retriever = new PgRetriever(db.app, hashingEmbedder);

const ACME = 'tenant_acme';
const BETA = 'tenant_beta';
const tenantsSeen = (d: Db, tenantId?: string) =>
  d.tx(async (sql) => {
    if (tenantId !== undefined) await sql(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    // No WHERE clause on purpose: only the database can stop this one.
    const rows = await sql('SELECT DISTINCT tenant_id FROM sahayak_chunk');
    return rows.map((r) => r.tenant_id);
  });

console.log(`Sahayak milestone 10 against: ${implName}, on ${db.engine}`);

test('M10 the app role is an ordinary role', async () => {
  const [role] = await db.app.tx((sql) =>
    sql(`SELECT r.rolname, r.rolsuper, r.rolbypassrls,
                (SELECT tableowner FROM pg_tables WHERE tablename = 'sahayak_chunk') = r.rolname AS owns
         FROM pg_roles r WHERE r.rolname = current_user`)
  );
  assert.deepEqual(role, { rolname: 'sahayak_app', rolsuper: false, rolbypassrls: false, owns: false });
});

test('M10 the database itself hides other tenants', async () => {
  assert.deepEqual(await tenantsSeen(db.app), [], 'no tenant set, no rows');
  assert.deepEqual(await tenantsSeen(db.app, ''), [], 'an empty tenant, no rows');
  assert.deepEqual(await tenantsSeen(db.app, ACME), [ACME]);
  assert.deepEqual(await tenantsSeen(db.app, BETA), [BETA]);
  const [table] = await db.owner.tx((sql) =>
    sql(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'sahayak_chunk'`)
  );
  assert.deepEqual(table, { relrowsecurity: true, relforcerowsecurity: true });
});

test('M10 the app can read and nothing else', async () => {
  for (const change of [
    `UPDATE sahayak_chunk SET tenant_id = '${ACME}'`,
    'DELETE FROM sahayak_chunk',
    `INSERT INTO sahayak_chunk (chunk_id, tenant_id, body, source_uri, search_text, embedding)
     SELECT 'planted', '${BETA}', 'x', 'x', 'x', array_fill(1, ARRAY[256])::vector`,
  ]) {
    await assert.rejects(
      db.app.tx(async (sql) => {
        await sql(`SELECT set_config('app.tenant_id', $1, true)`, [BETA]);
        await sql(change);
      }),
      /permission denied/
    );
  }
});

test('M10 retrieve returns one tenant, ranked, and refuses an empty one', async () => {
  for (const tenantId of ['', '  ']) {
    await assert.rejects(async () => retriever.retrieve({ text: 'refund', tenantId, topK: 3 }), /tenantId/);
  }
  for (const [tenantId, own, other] of [
    [ACME, 'ACME_INTERNAL', 'BETA_INTERNAL'],
    [BETA, 'BETA_INTERNAL', 'ACME_INTERNAL'],
  ]) {
    const hits = await retriever.retrieve({ text: `INTERNAL_ONLY ${other}`, tenantId, topK: 10 });
    assert.equal(hits.length, 10);
    assert.ok(hits.some((h) => h.text.includes(own)));
    assert.ok(hits.every((h) => !h.text.includes(other) && h.metadata.tenantId === tenantId));
    assert.ok(hits.every((h, i) => i === 0 || hits[i - 1].score >= h.score), 'best first');
    assert.ok(hits[0].score > 0);
  }
  assert.equal((await retriever.retrieve({ text: 'refund', tenantId: 'tenant_x', topK: 3 })).length, 0);
});

test('M10 the SQL filters by tenant even if RLS is off', async () => {
  // The owner bypasses RLS, so only your WHERE clause is left.
  const unguarded: Retriever = new PgRetriever(db.owner, hashingEmbedder);
  const hits = await unguarded.retrieve({ text: 'refund policy', tenantId: ACME, topK: 42 });
  assert.ok(hits.length > 0 && hits.every((h) => h.id.startsWith('acme-')));
});

test('M10 a tenant does not stay behind on a pooled connection', async () => {
  const texts = Array.from({ length: 12 }, (_, i) => (i % 2 ? BETA : ACME));
  const results = await Promise.all(
    texts.map((tenantId) => retriever.retrieve({ text: 'refund', tenantId, topK: 5 }))
  );
  results.forEach((hits, i) => {
    assert.ok(hits.length > 0 && hits.every((h) => h.metadata.tenantId === texts[i]));
  });
  const leftovers = await Promise.all([tenantsSeen(db.app), tenantsSeen(db.app)]);
  assert.deepEqual(leftovers, [[], []]);
});

test('M10 hybrid: exact words and misspelt ones both work', async () => {
  const top = async (text: string) =>
    (await retriever.retrieve({ text, tenantId: ACME, topK: 3 })).map((h) => h.id).join();
  assert.match(await top('GSTIN'), /acme-gst/, 'one exact word');
  assert.match(await top('please tell me quickly about UTR number'), /acme-hinglish/, 'one word among many');
  assert.match(await top('refnd revrse dayz'), /acme-refund/, 'no exact word matches this');
  assert.match(await top('kya emi bounce charge lagega'), /acme-emi/);
  for (const text of ["'; DROP TABLE sahayak_chunk; --", 'a & | ! ( ) <-> :*', '₹₹₹', '']) {
    await assert.doesNotReject(async () => retriever.retrieve({ text, tenantId: ACME, topK: 3 }), text);
  }
});

test('M10 finds the right chunk at least as often as in memory', async () => {
  const score = async (r: Retriever) => {
    const cases = labelled.cases.filter((c) => !c.tags.includes('isolation'));
    let found = 0;
    for (const c of cases) {
      const hits = await r.retrieve({ text: c.text, tenantId: c.tenantId, topK: 3 });
      if (hits.some((h) => c.goldChunkIds.includes(h.id))) found += 1;
    }
    return found;
  };
  const memory = await score(new MemoryTenantRetriever(new Map(Object.entries(tenants))));
  const postgres = await score(retriever);
  console.log(`  right chunk in the top 3 of 80: memory ${memory}, Postgres ${postgres}`);
  assert.ok(postgres >= Math.max(memory, 72), `Postgres ${postgres}, memory ${memory}`);
});
