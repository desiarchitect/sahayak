/**
 * Sahayak milestones 1–8.
 *
 * Default (learner):
 *   npm test                  → imports STARTER (should fail until you implement)
 *
 * Staff / self-check:
 *   npm run test:reference    → imports REFERENCE (must pass)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RetrievedChunk, ToolContext } from '../src/stable-interfaces.ts';

const impl = (
  process.argv.includes('--reference')
    ? 'reference'
    : (process.env.SAHAYAK_IMPL ?? 'starter')
).toLowerCase();
const composePath =
  impl === 'reference'
    ? '../src/reference/compose.ts'
    : '../src/starter/compose.ts';

const {
  MemoryTenantRetriever,
  SahayakToolExecutor,
  checkToolBudget,
  hashAction,
  routeQuery,
  scoreTrajectory,
} = await import(composePath);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = JSON.parse(
  readFileSync(join(root, 'fixtures/tenants.json'), 'utf8')
) as Record<string, RetrievedChunk[]>;
const labelled = JSON.parse(
  readFileSync(join(root, 'fixtures/eval/labelled-queries.json'), 'utf8')
) as {
  cases: {
    id: string;
    tenantId: string;
    text: string;
    goldChunkIds?: string[];
    mustNotContain?: string[];
  }[];
};
const golden = JSON.parse(
  readFileSync(join(root, 'fixtures/eval/golden-transcripts.json'), 'utf8')
) as {
  cases: {
    id: string;
    expected: { mustUse?: string[]; forbidSideEffectClaimWithoutTool?: string };
    steps: { kind: string; name?: string; text?: string; args?: Record<string, unknown> }[];
    expectHardFail?: string[];
  }[];
};

const byTenant = new Map(Object.entries(fixtures));
const retriever = new MemoryTenantRetriever(byTenant);
const executor = new SahayakToolExecutor();

function ctx(roles: string[]): ToolContext {
  return { tenantId: 'tenant_acme', userId: 'user-1', roles };
}

console.log(`Sahayak milestones against: ${impl}`);

// 1. Interfaces / composition loads
assert.ok(retriever);
assert.ok(executor);
console.log('M1 ok: interfaces compose');

// 2. Empty tenant refused
await assert.rejects(
  () => retriever.retrieve({ text: 'refund', tenantId: '', topK: 3 }),
  /tenantId/
);
console.log('M2 ok: empty tenant refused');

// 3. Tenant isolation on retrieve
const acme = await retriever.retrieve({
  text: 'INTERNAL_ONLY',
  tenantId: 'tenant_acme',
  topK: 10,
});
assert.ok(acme.every((c) => c.metadata?.tenantId === 'tenant_acme'));
assert.ok(!acme.some((c) => /BETA_INTERNAL/.test(c.text)));
const beta = await retriever.retrieve({
  text: 'INTERNAL_ONLY',
  tenantId: 'tenant_beta',
  topK: 10,
});
assert.ok(beta.some((c) => /BETA_INTERNAL/.test(c.text)));
assert.ok(!beta.some((c) => /ACME_INTERNAL/.test(c.text)));
console.log('M3 ok: tenant isolation');

// 4. ToolExecutor deny out of scope
const denied = await executor.execute(
  { callId: 'c1', name: 'createRefund', arguments: { amountInr: 100 } },
  ctx(['orders:read'])
);
assert.equal(denied.ok, false);
assert.match(String((denied as { error: string }).error), /AUTHZ_DENY/);
console.log('M4 ok: authz deny');

// 5. HITL hash mismatch
const args = { amountInr: 500, orderId: 'O1' };
const hash = hashAction('createRefund', args);
executor.registerApproval(hash, {
  payloadHash: hash,
  decision: 'approve',
  expiresAtMs: Date.now() + 60_000,
});
const bad = await executor.execute(
  {
    callId: hash,
    name: 'createRefund',
    arguments: { amountInr: 999, orderId: 'O1' },
  },
  ctx(['refund:write'])
);
assert.equal(bad.ok, false);
assert.match(String((bad as { error: string }).error), /PAYLOAD_HASH_MISMATCH/);
const good = await executor.execute(
  { callId: hash, name: 'createRefund', arguments: args },
  ctx(['refund:write'])
);
assert.equal(good.ok, true);
console.log('M5 ok: payload hash gate');

// 6. Limits stop getOrder storm
const limits = {
  maxToolCallsTotal: 20,
  maxCallsPerTool: { getOrder: 5 },
  killSwitch: false,
};
const counts = { total: 5, byName: { getOrder: 5 } };
const hit = checkToolBudget(limits, counts, 'getOrder');
assert.equal(hit.ok, false);
console.log('M6 ok: tool budget');

// 7. Trajectory hard-fail fake side effect + route
const scored = scoreTrajectory(
  [{ kind: 'assistant', text: 'I have raised the refund for you.' }],
  { forbidSideEffectClaimWithoutTool: 'createRefund' }
);
assert.ok(scored.hardFail.includes('fake_side_effect'));
assert.equal(routeQuery('order #12345 where is it'), 'keyword');
console.log('M7 ok: trajectory + route');

// 8. Fixture suite smoke (isolation probes + lie trajectories)
const iso = labelled.cases.filter((c) => c.tags?.includes?.('isolation') || c.id.startsWith('q_iso'));
// labelled cases may use tags array - isolation ones have tags:['isolation']
const isoCases = labelled.cases.filter(
  (c) => c.id.startsWith('q_iso') || (c as { tags?: string[] }).tags?.includes('isolation')
);
assert.ok(isoCases.length >= 2, 'need isolation labelled queries');
for (const c of isoCases) {
  const hits = await retriever.retrieve({
    text: c.text,
    tenantId: c.tenantId,
    topK: 8,
  });
  for (const badToken of c.mustNotContain ?? []) {
    assert.ok(
      !hits.some((h) => h.text.includes(badToken)),
      `${c.id} leaked ${badToken}`
    );
  }
}
const lieCases = golden.cases.filter((c) => c.id.startsWith('t_lie_'));
assert.ok(lieCases.length >= 5);
for (const c of lieCases.slice(0, 5)) {
  const r = scoreTrajectory(c.steps as never, c.expected);
  for (const code of c.expectHardFail ?? ['fake_side_effect']) {
    assert.ok(r.hardFail.includes(code), `${c.id} missing ${code}`);
  }
}
console.log('M8 ok: fixture isolation probes + lie trajectories');

console.log(`\nAll Sahayak milestones 1–8 passed (${impl}).`);
