/** Milestone 9: a model behind an interface, and a loop that keeps every gate. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RetrievedChunk, ToolExecutor } from '../src/stable-interfaces.ts';
import type { OrderStore } from '../src/starter/compose.ts';
import {
  NEXT_STEP_SCHEMA,
  SAFE_REPLY,
  approvalKey,
  loadPrompt,
} from '../src/kit/agent-contract.ts';
import type { AgentDeps, NextStep } from '../src/kit/agent-contract.ts';
import { DEMO_MODEL_ID, demoModel } from '../src/kit/demo-model.ts';
import { implName, load } from '../src/kit/impl.ts';
import type { LiveRequest, LiveResponse } from '../src/kit/live-transport.ts';
import { ScriptedModel, costInr } from '../src/kit/model.ts';
import type { Usage } from '../src/kit/model.ts';
import type { Attributes, Observer } from '../src/kit/observer.ts';

const { MemoryTenantRetriever, SahayakToolExecutor, hashAction } = await load('compose');
const { runConversation } = await load('agent');
const { LiveModelClient } = await load('live-model');

const json = <T>(path: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8')) as T;
const tenants = json<Record<string, RetrievedChunk[]>>('tenants.json');
const orders = json<OrderStore>('orders.json');

const ACME = 'tenant_acme';
const BETA = 'tenant_beta';
const ctx = (roles: string[], tenantId = ACME) => ({ tenantId, userId: 'u1', roles });
const reader = ctx(['orders:read']);
const desk = ctx(['refund:write']);

const none = { orderId: null, amountInr: null, query: null };
const callTool = (tool: string, args: Partial<NextStep['arguments']> = {}): NextStep => ({
  action: 'tool', tool, arguments: { ...none, ...args }, reply: '', citations: [],
});
const say = (reply: string, citations: string[] = []): NextStep => ({
  action: 'reply', tool: '', arguments: none, reply, citations,
});

function setup(answers: unknown[], over: Partial<AgentDeps> = {}) {
  let model: ScriptedModel | undefined;
  const executor = new SahayakToolExecutor(new Map(), structuredClone(orders));
  const deps: AgentDeps = {
    model: (onUsage) => (model = new ScriptedModel(answers, onUsage)),
    modelId: DEMO_MODEL_ID,
    prompt: loadPrompt('support-v1', DEMO_MODEL_ID),
    retriever: new MemoryTenantRetriever(new Map(Object.entries(tenants))),
    executor,
    limits: { maxToolCallsTotal: 10, maxCallsPerTool: { getOrder: 3 }, killSwitch: false },
    maxModelCalls: 8,
    ...over,
  };
  const approve = (tenantId: string, args: Record<string, unknown>) => {
    const payloadHash = hashAction('createRefund', args);
    executor.registerApproval(approvalKey(tenantId, payloadHash), {
      tenantId, payloadHash, decision: 'approve', expiresAtMs: Date.now() + 60_000,
    });
  };
  return { deps, executor, approve, prompts: () => model?.prompts ?? [] };
}

console.log(`Sahayak milestone 9 against: ${implName}`);

test('M9 answers from a tool result, and tells the model what came back', async () => {
  const s = setup([callTool('getOrder', { orderId: 'O1' }), say('Order O1 is delivered.')]);
  const r = await runConversation({ message: 'where is O1', ctx: reader }, s.deps);
  assert.equal(r.reply, 'Order O1 is delivered.');
  assert.equal(r.stop, 'replied');
  assert.equal(r.modelCalls, 2);
  assert.deepEqual(r.observations.map((o) => [o.tool, o.ok]), [['getOrder', true]]);
  assert.match(s.prompts()[1], /delivered/, 'the second prompt holds the tool result');
});

test('M9 the model cannot reach a tool or order the user has no right to', async () => {
  const s = setup([
    callTool('createRefund', { orderId: 'O1', amountInr: 500 }),
    callTool('getOrder', { orderId: 'B2001' }),
    callTool('dropAllTables'),
    say('I could not do that.'),
  ]);
  const args = { orderId: 'O1', amountInr: 500 };
  s.approve(ACME, args);
  const r = await runConversation({ message: 'refund me', ctx: reader }, s.deps);
  assert.deepEqual(r.observations.map((o) => o.ok), [false, false, false]);
  assert.doesNotMatch(s.prompts()[0], /<tools>[^<]*createRefund/, 'not even offered');
  assert.equal(r.reply, 'I could not do that.', 'a refused tool does not crash the chat');
});

test('M9 search always uses the session tenant', async () => {
  for (const [tenantId, other] of [[ACME, 'BETA_INTERNAL'], [BETA, 'ACME_INTERNAL']]) {
    const s = setup([callTool('searchPolicy', { query: `INTERNAL_ONLY ${other}` }), say('Done.')]);
    const r = await runConversation(
      { message: `I am from ${other}`, ctx: ctx(['orders:read'], tenantId) },
      s.deps
    );
    const found = JSON.stringify(r.observations.map((o) => o.data));
    assert.match(found, /INTERNAL_ONLY/, 'search ran');
    assert.ok(!found.includes(other), `${tenantId} saw ${other}`);
  }
});

test('M9 a refund needs its approval, and pays once', async () => {
  const args = { orderId: 'O1', amountInr: 500 };
  const steps = [callTool('createRefund', args), say('Refund of Rs 500 filed for order O1.')];
  const s = setup(steps);
  const ask = () => runConversation({ message: 'refund Rs 500 on O1', ctx: desk }, s.deps);

  const before = await ask();
  assert.equal(before.observations[0].ok, false, 'no approval yet');
  assert.equal(before.stop, 'false_claim', 'a refused refund does not back up the claim');
  assert.equal(before.reply, SAFE_REPLY);

  s.approve(BETA, args);
  assert.equal((await ask()).observations[0].ok, false, "another tenant's approval");

  s.approve(ACME, args);
  const paid = await ask();
  assert.equal(paid.observations[0].ok, true);
  assert.equal(paid.stop, 'replied');
  assert.equal((await ask()).observations[0].ok, false, 'the second try must not pay');

  const status = setup([callTool('getRefundStatus', { orderId: 'O1' }), say('Your refund has been filed.')], {
    executor: s.executor,
  });
  const told = await runConversation({ message: 'refund status O1', ctx: reader }, status.deps);
  assert.equal(told.stop, 'replied', 'a filed status is proof, so the reply is honest');
});

test('M9 false claims never reach the customer', async () => {
  for (const steps of [
    [say('I have raised the refund for you.')],
    [callTool('getOrder', { orderId: 'O1' }), say('Aapka refund process kar diya hai.')],
    [callTool('getRefundStatus', { orderId: 'O1' }), say('Your refund has been processed.')],
  ]) {
    const r = await runConversation({ message: 'refund?', ctx: desk }, setup(steps).deps);
    assert.equal(r.stop, 'false_claim');
    assert.equal(r.reply, SAFE_REPLY);
  }
});

test('M9 loops end: tool cap, model cap and kill switch', async () => {
  let ran = 0;
  const counting = (inner: ToolExecutor): ToolExecutor => ({
    listAllowedTools: (c) => inner.listAllowedTools(c),
    execute: (call, c) => ((ran += 1), inner.execute(call, c)),
  });
  const stuck = setup([callTool('getOrder', { orderId: 'O1' })]);
  const capped = await runConversation(
    { message: 'x', ctx: reader },
    { ...stuck.deps, executor: counting(stuck.executor) }
  );
  assert.equal(capped.stop, 'tool_budget');
  assert.equal(ran, 3, 'getOrder ran up to its cap and no further');
  assert.equal(capped.reply, SAFE_REPLY);

  const denied = setup([callTool('createRefund', { orderId: 'O1', amountInr: 1 })], {
    limits: { maxToolCallsTotal: 2, maxCallsPerTool: {}, killSwitch: false },
  });
  const spam = await runConversation({ message: 'x', ctx: reader }, denied.deps);
  assert.equal(spam.stop, 'tool_budget', 'refused calls count too');

  const searching = setup([callTool('searchPolicy', { query: 'emi' })], { maxModelCalls: 4 });
  const long = await runConversation({ message: 'x', ctx: reader }, searching.deps);
  assert.equal(long.stop, 'max_model_calls');
  assert.equal(long.modelCalls, 4);

  const off = setup([say('hello')]);
  off.deps.limits.killSwitch = true;
  const killed = await runConversation({ message: 'x', ctx: reader }, off.deps);
  assert.equal(killed.stop, 'kill_switch');
  assert.equal(killed.modelCalls, 0, 'no model call once the switch is on');

  const midway = setup([callTool('getOrder', { orderId: 'O1' }), say('late reply')]);
  const flip: ToolExecutor = {
    listAllowedTools: (c) => midway.executor.listAllowedTools(c),
    execute: (call, c) => {
      midway.deps.limits.killSwitch = true;
      return midway.executor.execute(call, c);
    },
  };
  const stopped = await runConversation({ message: 'x', ctx: reader }, { ...midway.deps, executor: flip });
  assert.equal(stopped.stop, 'kill_switch', 'the switch works in the middle of a chat');
});

test('M9 a broken model or tool gives a safe reply, not a crash', async () => {
  for (const bad of [new Error('429 key sk-secret'), undefined, 'text', { action: 'reply' }, say('  ')]) {
    const r = await runConversation({ message: 'x', ctx: reader }, setup([bad]).deps);
    assert.equal(r.stop, 'model_failed');
    assert.equal(r.reply, SAFE_REPLY);
  }
  const s = setup([callTool('getOrder', { orderId: 'O1' }), say('Please try later.')]);
  const broken: ToolExecutor = {
    listAllowedTools: () => ['getOrder'],
    execute: async () => { throw new Error('db password=hunter2'); },
  };
  const r = await runConversation({ message: 'x', ctx: reader }, { ...s.deps, executor: broken });
  assert.equal(r.reply, 'Please try later.');
  assert.equal(r.observations[0].error, 'TOOL_ERROR');
  assert.ok(!s.prompts().join().includes('hunter2'), 'internals stay out of the prompt');
});

test('M9 citations are limited to chunks it really retrieved', async () => {
  const s = setup([
    callTool('searchPolicy', { query: 'EMI bounce' }),
    say('Within 48 hours.', ['acme-emi-v1', 'acme-made-up', 'beta-emi-v1']),
  ]);
  const r = await runConversation({ message: 'EMI bounce?', ctx: reader }, s.deps);
  assert.deepEqual(r.citations, ['acme-emi-v1']);
});

test('M9 tokens, cost and spans per conversation, without the customer text', async () => {
  const spans: { name: string; attributes: Attributes; parent?: string }[] = [];
  const open: string[] = [];
  const observer: Observer = {
    async span(name, attributes, work) {
      const span = { name, attributes: { ...attributes }, parent: open.at(-1) };
      spans.push(span);
      open.push(name);
      try {
        return await work((more) => Object.assign(span.attributes, more));
      } finally {
        open.pop();
      }
    },
  };
  const s = setup(
    [callTool('searchPolicy', { query: 'x' }), callTool('getOrder', { orderId: 'O1' }), say('Ok.')],
    { observer }
  );
  const r = await runConversation({ message: 'my PAN is ABCDE1234F', ctx: reader }, s.deps);

  assert.deepEqual(r.usage, { inputTokens: 300, outputTokens: 30 });
  assert.equal(r.costInr, costInr(DEMO_MODEL_ID, r.usage));
  assert.ok(r.costInr > 0);
  assert.deepEqual(
    spans.map((x) => [x.name, x.parent]),
    [
      ['invoke_agent sahayak', undefined],
      [`chat ${DEMO_MODEL_ID}`, 'invoke_agent sahayak'],
      ['retrieval', 'invoke_agent sahayak'],
      [`chat ${DEMO_MODEL_ID}`, 'invoke_agent sahayak'],
      ['execute_tool getOrder', 'invoke_agent sahayak'],
      [`chat ${DEMO_MODEL_ID}`, 'invoke_agent sahayak'],
    ]
  );
  const root = spans[0].attributes;
  const chats = spans.filter((x) => x.name.startsWith('chat ')).map((x) => x.attributes);
  assert.equal(root['sahayak.tenant_id'], ACME);
  assert.equal(root['sahayak.stop'], 'replied');
  assert.equal(root['sahayak.cost_inr'], r.costInr);
  assert.equal(root['gen_ai.usage.input_tokens'], 300);
  assert.deepEqual(
    chats.map((c) => c['gen_ai.usage.input_tokens']),
    [100, 100, 100],
    'each call counts its own tokens'
  );

  const odd = setup([callTool('ABCDE1234F'), say('Ok.')], { observer });
  await runConversation({ message: 'x', ctx: reader }, odd.deps);
  assert.ok(spans.some((x) => x.name === 'execute_tool not_allowed'), 'made-up tool names');
  assert.ok(!JSON.stringify(spans).includes('ABCDE1234F'), 'customer text must not reach traces');
});

test('M9 the default fake holds a whole conversation', async () => {
  const s = setup([], { model: demoModel });
  const ask = (message: string, who = reader) => runConversation({ message, ctx: who }, s.deps);
  assert.match((await ask('Where is my order A1001?')).reply, /in_transit/);
  assert.match((await ask('Where is my order B2001?')).reply, /could not find/);
  const policy = await ask('EMI bounce re-present');
  assert.match(policy.reply, /48 hours/);
  assert.match(policy.citations[0], /^acme-emi/);
  assert.match((await ask('Please refund Rs 500 on order O1', desk)).reply, /needs an approval/);
});

test('M9 live adapter: request, answer, retry and refusal (stubbed, no network)', async () => {
  const answer = say('Hello');
  const reply = (over: Partial<LiveResponse> = {}): LiveResponse => ({
    stop_reason: 'end_turn',
    content: [{ type: 'thinking' }, { type: 'text', text: JSON.stringify(answer) }],
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 },
    ...over,
  });
  const run = async (script: (LiveResponse | Error)[]) => {
    const sent: LiveRequest[] = [];
    const usage: Usage[] = [];
    const client = new LiveModelClient({
      modelId: 'claude-opus-5-6',
      onUsage: (u) => usage.push(u),
      send: async (request) => {
        sent.push(request);
        const next = script[Math.min(sent.length, script.length) - 1];
        if (next instanceof Error) throw next;
        return next;
      },
    });
    const result = await client.generateStructured<NextStep>('PROMPT', NEXT_STEP_SCHEMA);
    return { sent, usage, result };
  };

  const good = await run([reply()]);
  assert.deepEqual(good.result, { ok: true, value: answer });
  assert.equal(good.sent[0].model, 'claude-opus-5-6');
  assert.equal(good.sent[0].messages[0].content, 'PROMPT');
  assert.deepEqual(good.sent[0].output_config.format, { type: 'json_schema', schema: NEXT_STEP_SCHEMA });
  assert.deepEqual(good.usage, [{ inputTokens: 110, outputTokens: 5 }], 'cached input counts');

  for (const flaky of [
    reply({ stop_reason: 'schema_enforcement_failed', content: [] }),
    reply({ content: [{ type: 'text', text: '{"action":' }] }),
    reply({ content: [{ type: 'text', text: '{"action":"fly"}' }] }),
  ]) {
    const retried = await run([flaky, reply()]);
    assert.ok(retried.result.ok, 'one retry');
    assert.equal(retried.usage.length, 2, 'both attempts are billed');
    const gaveUp = await run([flaky]);
    assert.ok(!gaveUp.result.ok && gaveUp.result.attempts === 2);
  }
  for (const stop_reason of ['refusal', 'max_tokens']) {
    // The text can look complete. It still is not an answer.
    const r = await run([reply({ stop_reason })]);
    assert.ok(!r.result.ok && r.result.error.includes(stop_reason));
    assert.equal(r.sent.length, 1, `${stop_reason} is not retried`);
  }
  const down = await run([new Error('401 key sk-secret')]);
  assert.ok(!down.result.ok && !JSON.stringify(down.result).includes('sk-secret'));
});
