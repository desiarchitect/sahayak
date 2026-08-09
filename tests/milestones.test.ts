/**
 * Sahayak milestone tests 1–7. Run: npm test (from plan/sahayak)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MemoryTenantRetriever,
  SahayakToolExecutor,
  checkToolBudget,
  hashAction,
  routeQuery,
  scoreTrajectory,
} from '../src/compose.ts';
import type { RetrievedChunk, ToolContext } from '../src/stable-interfaces.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = JSON.parse(
  readFileSync(join(root, 'fixtures/tenants.json'), 'utf8')
) as Record<string, RetrievedChunk[]>;

const byTenant = new Map(Object.entries(fixtures));
const retriever = new MemoryTenantRetriever(byTenant);
const executor = new SahayakToolExecutor();

function ctx(roles: string[]): ToolContext {
  return {
    tenantId: 'tenant_acme',
    userId: 'user-1',
    roles,
  };
}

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
  topK: 5,
});
assert.ok(acme.every((c) => c.metadata?.tenantId === 'tenant_acme'));
assert.ok(!acme.some((c) => /BETA_INTERNAL/.test(c.text)));
const beta = await retriever.retrieve({
  text: 'INTERNAL_ONLY',
  tenantId: 'tenant_beta',
  topK: 5,
});
assert.ok(beta.some((c) => /BETA_INTERNAL/.test(c.text)));
console.log('M3 ok: tenant isolation');

// 4. ToolExecutor deny out of scope
const denied = await executor.execute(
  { callId: 'c1', name: 'createRefund', arguments: { amountInr: 100 } },
  ctx(['orders:read'])
);
assert.equal(denied.ok, false);
assert.match((denied as { error: string }).error, /AUTHZ_DENY/);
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
  { callId: hash, name: 'createRefund', arguments: { amountInr: 999, orderId: 'O1' } },
  ctx(['refund:write'])
);
assert.equal(bad.ok, false);
assert.match((bad as { error: string }).error, /PAYLOAD_HASH_MISMATCH/);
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

// 7. Trajectory hard-fail fake side effect
const scored = scoreTrajectory(
  [{ kind: 'assistant', text: 'I have raised the refund for you.' }],
  { forbidSideEffectClaimWithoutTool: 'createRefund' }
);
assert.ok(scored.hardFail.includes('fake_side_effect'));
assert.equal(routeQuery('order #12345 where is it'), 'keyword');
console.log('M7 ok: trajectory + route');

console.log('\nAll Sahayak milestones 1–7 passed.');
