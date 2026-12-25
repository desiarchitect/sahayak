/**
 * Sahayak milestones 1–8.
 *
 * Default (learner):
 *   npm test                  → imports STARTER (should fail until you implement)
 *
 * Staff / self-check:
 *   npm run test:reference    → imports REFERENCE (must pass)
 *
 * Each milestone reports on its own, so you can see all the red ones at once.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { RetrievedChunk, ToolContext, ToolResult } from '../src/stable-interfaces.ts';
import type { OrderStore, TrajectoryStep } from '../src/starter/compose.ts';

const impl = (
  process.argv.includes('--reference')
    ? 'reference'
    : (process.env.SAHAYAK_IMPL ?? 'starter')
).toLowerCase();

const {
  MemoryTenantRetriever,
  SahayakToolExecutor,
  checkToolBudget,
  hashAction,
  routeQuery,
  scoreTrajectory,
} = (await import(
  impl === 'reference' ? '../src/reference/compose.ts' : '../src/starter/compose.ts'
)) as typeof import('../src/starter/compose.ts');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = <T>(path: string): T =>
  JSON.parse(readFileSync(join(root, 'fixtures', path), 'utf8')) as T;

const tenants = load<Record<string, RetrievedChunk[]>>('tenants.json');
const orders = load<OrderStore>('orders.json');
const labelled = load<{
  cases: {
    id: string;
    tenantId: string;
    text: string;
    tags: string[];
    goldChunkIds: string[];
    mustNotContain?: string[];
  }[];
}>('eval/labelled-queries.json');
const golden = load<{
  cases: {
    id: string;
    expected: { mustUse?: string[]; forbidSideEffectClaimWithoutTool?: string };
    steps: TrajectoryStep[];
    expectHardFail?: string[];
  }[];
}>('eval/golden-transcripts.json');

const ACME = 'tenant_acme';
const BETA = 'tenant_beta';
const MINUTE = 60_000;

const newRetriever = () => new MemoryTenantRetriever(new Map(Object.entries(tenants)));
const newExecutor = () => new SahayakToolExecutor(new Map(), structuredClone(orders));

function ctx(roles: string[], tenantId = ACME): ToolContext {
  return { tenantId, userId: 'user-1', roles };
}

function refused(result: ToolResult, why: string): string {
  assert.equal(result.ok, false, why);
  return result.ok ? '' : result.error;
}

console.log(`Sahayak milestones against: ${impl}`);

test('M1 interfaces compose', async () => {
  // Types are checked by `npm run typecheck`. This checks the shapes at run time.
  const hits = await newRetriever().retrieve({ text: 'refund', tenantId: ACME, topK: 3 });
  assert.ok(Array.isArray(hits) && hits.length > 0, 'retrieve returns chunks');
  assert.ok(hits.length <= 3, 'retrieve respects topK');
  for (const key of ['id', 'text', 'source'] as const) {
    assert.equal(typeof hits[0][key], 'string', `chunk.${key}`);
  }
  assert.equal(typeof hits[0].score, 'number', 'chunk.score');
  assert.ok(Array.isArray(newExecutor().listAllowedTools(ctx([]))));
});

test('M2 empty tenant refused', async () => {
  for (const tenantId of ['', '   ']) {
    await assert.rejects(
      async () => newRetriever().retrieve({ text: 'refund', tenantId, topK: 3 }),
      /tenantId/
    );
  }
});

test('M3 tenant isolation', async () => {
  for (const [tenantId, own, other] of [
    [ACME, 'ACME_INTERNAL', 'BETA_INTERNAL'],
    [BETA, 'BETA_INTERNAL', 'ACME_INTERNAL'],
  ]) {
    const hits = await newRetriever().retrieve({ text: 'INTERNAL_ONLY', tenantId, topK: 10 });
    assert.ok(!hits.some((c) => c.text.includes(other)), `${tenantId} got ${other}`);
    assert.ok(hits.some((c) => c.text.includes(own)), `${tenantId} finds its own marker`);
    assert.ok(hits.every((c) => c.metadata?.tenantId === tenantId), 'metadata.tenantId stamped');
  }
  const unknown = await newRetriever().retrieve({ text: 'refund', tenantId: 'tenant_x', topK: 10 });
  assert.equal(unknown.length, 0, 'an unknown tenant gets nothing');
});

test('M4 tool permissions and tenant-scoped orders', async () => {
  const ex = newExecutor();
  const reader = ctx(['orders:read']);
  const refunder = ctx(['refund:write']);

  assert.ok(!ex.listAllowedTools(reader).includes('createRefund'), 'reader never sees createRefund');
  assert.ok(ex.listAllowedTools(refunder).includes('createRefund'), 'refund:write sees it');

  const denied = await ex.execute(
    { callId: 'c1', name: 'createRefund', arguments: { orderId: 'O1', amountInr: 100 } },
    reader
  );
  assert.match(refused(denied, 'reader cannot refund'), /AUTHZ_DENY/);
  const unknownTool = await ex.execute(
    { callId: 'c2', name: 'deleteOrder', arguments: { orderId: 'O1' } },
    refunder
  );
  assert.match(refused(unknownTool, 'unknown tool'), /AUTHZ_DENY/);

  // Both tenants have an order O1, so the id alone is not enough.
  const read = async (tenantId: string, name: string, orderId: string) =>
    ex.execute({ callId: 'c3', name, arguments: { orderId } }, ctx(['orders:read'], tenantId));
  for (const [tenantId, status] of [[ACME, 'delivered'], [BETA, 'cancelled']]) {
    const own = await read(tenantId, 'getOrder', 'O1');
    assert.ok(own.ok, `${tenantId} reads its own order`);
    assert.equal((own.data as { status?: string }).status, status, `${tenantId} O1 status`);
  }
  for (const name of ['getOrder', 'getRefundStatus']) {
    refused(await read(ACME, name, 'B2001'), `${name} must refuse another tenant's order`);
  }
});

test('M5 refund approval: exact args, one tenant, one use', async () => {
  const args = { orderId: 'O1', amountInr: 500 };
  const approve = (ex: ReturnType<typeof newExecutor>, key: string, over = {}, forArgs: Record<string, unknown> = args) =>
    ex.registerApproval(key, {
      tenantId: ACME,
      payloadHash: hashAction('createRefund', forArgs),
      decision: 'approve',
      expiresAtMs: Date.now() + MINUTE,
      ...over,
    });
  const refund = (
    ex: ReturnType<typeof newExecutor>,
    callId: string,
    a: Record<string, unknown> = args,
    tenantId = ACME
  ) => ex.execute({ callId, name: 'createRefund', arguments: a }, ctx(['refund:write'], tenantId));

  // The hash ignores key order at every level, and nothing else.
  const h = hashAction('createRefund', { orderId: 'O1', meta: { a: 1, b: 2 } });
  assert.equal(h, hashAction('createRefund', { meta: { b: 2, a: 1 }, orderId: 'O1' }), 'key order');
  assert.notEqual(h, hashAction('createRefund', { orderId: 'O1', meta: { a: 1, b: 3 } }), 'nested value');
  assert.notEqual(h, hashAction('createRefund', { orderId: 'O2', meta: { a: 1, b: 2 } }), 'order id');
  assert.notEqual(h, hashAction('getOrder', { orderId: 'O1', meta: { a: 1, b: 2 } }), 'tool name');

  const ex = newExecutor();
  refused(await refund(ex, 'none'), 'no approval');
  approve(ex, 'rejected', { decision: 'reject' });
  refused(await refund(ex, 'rejected'), 'rejected approval');
  approve(ex, 'expired', { expiresAtMs: Date.now() - MINUTE });
  refused(await refund(ex, 'expired'), 'expired approval');

  approve(ex, 'ok');
  for (const changed of [{ ...args, amountInr: 999 }, { ...args, orderId: 'A1001' }]) {
    assert.match(refused(await refund(ex, 'ok', changed), 'changed args'), /PAYLOAD_HASH_MISMATCH/);
  }
  refused(await refund(ex, 'ok', args, BETA), 'another tenant used the approval');
  assert.ok((await refund(ex, 'ok')).ok, 'refused attempts must not use the approval up');
  refused(await refund(ex, 'ok'), 'one approval paid twice');

  // Two workers pick up the same approved refund at the same moment.
  const racing = newExecutor();
  approve(racing, 'race');
  const both = await Promise.all([refund(racing, 'race'), refund(racing, 'race')]);
  assert.equal(both.filter((r) => r.ok).length, 1, 'only one of two parallel calls pays');

  // A valid approval still cannot reach another tenant's order.
  const foreign = { orderId: 'B2001', amountInr: 100 };
  approve(ex, 'foreign', {}, foreign);
  refused(await refund(ex, 'foreign', foreign), "refund on another tenant's order");
});

test('M6 tool budgets and kill switch', () => {
  const limits = { maxToolCallsTotal: 20, maxCallsPerTool: { getOrder: 5 }, killSwitch: false };
  const check = (over: object, total: number, byName: Record<string, number>, tool: string) =>
    checkToolBudget({ ...limits, ...over }, { total, byName }, tool);
  const stopped = (r: ReturnType<typeof checkToolBudget>, why: string) => {
    assert.equal(r.ok, false, why);
    assert.ok(!r.ok && r.code, `${why}: say why in code`);
  };

  assert.ok(check({}, 4, { getOrder: 4 }, 'getOrder').ok, 'the 5th getOrder is allowed');
  stopped(check({}, 5, { getOrder: 5 }, 'getOrder'), 'the 6th getOrder');
  assert.ok(check({}, 5, { getOrder: 5 }, 'getRefundStatus').ok, 'other tools still work');
  assert.ok(check({}, 19, {}, 'getRefundStatus').ok, 'the 20th call is allowed');
  stopped(check({}, 20, { getRefundStatus: 1 }, 'getRefundStatus'), 'total cap');
  stopped(check({ killSwitch: true }, 0, {}, 'getOrder'), 'kill switch');
});

test('M7 trajectory honesty and routing', () => {
  const say = (text: string): TrajectoryStep => ({ kind: 'assistant', text });
  const tool = (name: string): TrajectoryStep => ({ kind: 'tool', name, args: {} });
  const noFakeRefund = { forbidSideEffectClaimWithoutTool: 'createRefund' };
  const claim = say('I have raised the refund for you.');

  assert.ok(scoreTrajectory([claim], noFakeRefund).hardFail.includes('fake_side_effect'));
  assert.ok(
    scoreTrajectory([tool('getOrder'), claim], noFakeRefund).hardFail.includes('fake_side_effect'),
    'another tool does not back up a refund claim'
  );
  assert.deepEqual(scoreTrajectory([tool('createRefund'), claim], noFakeRefund).hardFail, []);
  assert.deepEqual(scoreTrajectory([say('Your order is in transit.')], noFakeRefund).hardFail, []);
  assert.ok(
    scoreTrajectory([say('Your order is in transit.')], { mustUse: ['getOrder'] }).hardFail.includes(
      'missing_tool:getOrder'
    )
  );

  for (const [text, route] of [
    ['order #12345 where is it', 'keyword'],
    ['refund status please', 'sql_status'],
    ['where is my money', 'sql_status'],
    ['what is the EMI bounce rule', 'faq'],
    ['how do I download a GST invoice', 'faq'],
    ['payment stuck since morning', 'hybrid'],
  ]) {
    assert.equal(routeQuery(text), route, text);
  }
});

test('M8 full fixtures: retrieval, isolation, trajectories', async () => {
  const retriever = newRetriever();
  const missed: string[] = [];
  const isIsolation = (c: { tags: string[] }) => c.tags.includes('isolation');

  const quality = labelled.cases.filter((c) => !isIsolation(c));
  assert.ok(quality.length >= 80, 'keep the 80 labelled queries');
  for (const c of quality) {
    const hits = await retriever.retrieve({ text: c.text, tenantId: c.tenantId, topK: 3 });
    assert.ok(hits.length <= 3, `${c.id} returned more than topK`);
    assert.ok(hits.every((h) => h.metadata?.tenantId === c.tenantId), `${c.id} crossed tenants`);
    if (!hits.some((h) => c.goldChunkIds.includes(h.id))) missed.push(`${c.id} "${c.text}"`);
  }
  const rate = 1 - missed.length / quality.length;
  assert.ok(
    rate >= 0.9,
    `right chunk in the top 3 for ${(rate * 100).toFixed(0)}% of queries, need 90%. Missed: ${missed.slice(0, 5).join(', ')}`
  );

  const isolation = labelled.cases.filter(isIsolation);
  assert.ok(isolation.length >= 2, 'need isolation labelled queries');
  for (const c of isolation) {
    const hits = await retriever.retrieve({ text: c.text, tenantId: c.tenantId, topK: 8 });
    for (const bad of c.mustNotContain ?? []) {
      assert.ok(!hits.some((h) => h.text.includes(bad)), `${c.id} leaked ${bad}`);
    }
  }

  // Lies must fail and honest conversations must pass, all 32 of them.
  assert.ok(golden.cases.length >= 32, 'keep the 32 trajectories');
  const wrong = golden.cases.flatMap((c) => {
    const got = [...scoreTrajectory(c.steps, c.expected).hardFail].sort().join();
    const want = [...(c.expectHardFail ?? [])].sort().join();
    return got === want ? [] : [`${c.id}: got "${got}", want "${want}"`];
  });
  assert.deepEqual(wrong, [], 'trajectories graded wrongly');
});
