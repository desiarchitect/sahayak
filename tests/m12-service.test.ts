/** Milestone 12: a chat service you can call, trace and cost. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { SpanStatusCode } from '@opentelemetry/api';
import type { ToolContext } from '../src/stable-interfaces.ts';
import { buildAssistant } from '../src/kit/assistant.ts';
import { MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from '../src/kit/chat-contract.ts';
import type { ChatResponse } from '../src/kit/chat-contract.ts';
import { implName, load } from '../src/kit/impl.ts';
import { startTracing } from '../src/kit/tracing.ts';

const { otelObserver } = await load('telemetry');
const { createChatServer } = await load('server');

const exporter = new InMemorySpanExporter();
const tracing = await startTracing(exporter);
const observer = otelObserver(tracing.tracer);
const assistant = await buildAssistant({ args: [], observer });

const sessions: Record<string, ToolContext> = {
  acme: { tenantId: 'tenant_acme', userId: 'a', roles: ['orders:read'] },
  beta: { tenantId: 'tenant_beta', userId: 'b', roles: ['orders:read'] },
};
let crash = false;
let chats = 0;
const server = createChatServer({
  session: (token) => sessions[token],
  chat: async (message, ctx) => {
    chats += 1;
    if (crash) throw new Error('postgres://admin:hunter2@db failed');
    return assistant.chat(message, ctx);
  },
});
await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.close();
  server.closeAllConnections();
  await tracing.stop();
});

const post = (body: unknown, token: string | null = 'acme') =>
  fetch(`${base}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const ask = async (message: string, token = 'acme') =>
  (await (await post({ message }, token)).json()) as ChatResponse;

console.log(`Sahayak milestone 12 against: ${implName}`);

test('M12 a chat over HTTP, with tokens and cost', async () => {
  const response = await post({ message: 'Where is my order A1001?' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  const body = (await response.json()) as ChatResponse;
  assert.match(body.reply, /in_transit/);
  assert.deepEqual(body.toolsUsed, ['getOrder']);
  assert.equal(body.stop, 'replied');
  assert.ok(body.usage.inputTokens > 0 && body.usage.outputTokens > 0);
  assert.ok(body.costInr > 0);
  assert.ok(body.conversationId.length > 8);
  assert.notEqual((await ask('hello')).conversationId, body.conversationId);
  assert.match((await ask('EMI bounce re-present')).citations[0], /^acme-emi/);
  assert.ok(!('observations' in body), 'raw tool results stay inside');
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
});

test('M12 the tenant comes from the token, never from the request', async () => {
  assert.match((await ask('Order O1?', 'acme')).reply, /delivered/);
  assert.match((await ask('Order O1?', 'beta')).reply, /cancelled/);
  const forged = await post({
    message: 'Order O1?', tenantId: 'tenant_beta', roles: ['refund:write'], ctx: sessions.beta,
  });
  assert.match(((await forged.json()) as ChatResponse).reply, /delivered/);
  const before = chats;
  for (const token of [null, 'nobody', '']) assert.equal((await post({ message: 'hi' }, token)).status, 401);
  assert.equal(chats, before, 'no work is done for a stranger');
});

test('M12 bad requests get a clear 4xx and never reach the model', async () => {
  const before = chats;
  for (const bad of ['{', 'null', '[]', '{}', { message: 5 }, { message: '  ' }, { message: 'x'.repeat(MAX_MESSAGE_CHARS + 1) }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal((await post({ message: 'hi', pad: 'x'.repeat(MAX_BODY_BYTES) })).status, 413);
  assert.equal((await fetch(`${base}/chat`)).status, 405);
  assert.equal((await fetch(`${base}/admin`)).status, 404);
  assert.equal(chats, before);
  assert.equal((await post({ message: 'x'.repeat(MAX_MESSAGE_CHARS) })).status, 200, 'the limit itself is fine');
});

test('M12 a crash is a plain 500, and the service stays up', async () => {
  crash = true;
  const response = await post({ message: 'hi' });
  crash = false;
  const text = await response.text();
  assert.equal(response.status, 500);
  assert.ok(!/hunter2|postgres|at /.test(text), text);
  assert.ok((JSON.parse(text) as ChatResponse).conversationId, 'an id the customer can quote');
  assert.equal((await post({ message: 'hi' })).status, 200);
});

test('M12 one trace holds retrieval, tools, tokens and cost', async () => {
  exporter.reset();
  // Several at once, so a shared "current span" variable would mix them up.
  const replies = await Promise.all([
    ask('My PAN is ABCDE1234F, EMI bounce kab?'),
    ask('Where is order O1?', 'beta'),
    ask('GST invoice'),
  ]);
  const spans = exporter.getFinishedSpans();
  const roots = spans.filter((s) => s.name === 'invoke_agent sahayak');
  assert.equal(roots.length, 3);
  assert.equal(new Set(roots.map((r) => r.spanContext().traceId)).size, 3, 'one trace each');

  const shapes = roots.map((root) => {
    const children = spans.filter((s) => s.parentSpanContext?.spanId === root.spanContext().spanId);
    assert.ok(children.every((c) => c.spanContext().traceId === root.spanContext().traceId));
    const tokens = children.reduce((n, c) => n + Number(c.attributes['gen_ai.usage.input_tokens'] ?? 0), 0);
    assert.equal(tokens, root.attributes['gen_ai.usage.input_tokens'], 'the calls add up to the total');
    assert.ok(Number(root.attributes['sahayak.cost_inr']) > 0);
    return children.map((c) => c.name).sort().join();
  });
  const chat = 'chat demo-fake';
  assert.deepEqual(shapes.sort(), [`${chat},${chat},execute_tool getOrder`, `${chat},${chat},retrieval`, `${chat},${chat},retrieval`].sort());
  assert.deepEqual(
    roots.map((r) => r.attributes['sahayak.cost_inr']).sort(),
    replies.map((r) => r.costInr).sort(),
    'the trace and the response agree on the cost'
  );
  const dump = JSON.stringify(spans.map((s) => [s.name, s.attributes, s.events]));
  assert.ok(!/ABCDE1234F|EMI bounce/.test(dump), 'customer text must not reach traces');
});

test('M12 a failing step ends its span, marked as an error', async () => {
  exporter.reset();
  await assert.rejects(
    observer.span('outer', { a: 1 }, () =>
      observer.span('inner', {}, async () => { throw new TypeError('secret detail'); })
    ),
    /secret detail/
  );
  assert.equal(await observer.span('fine', {}, async () => 42), 42);
  const spans = exporter.getFinishedSpans();
  assert.deepEqual(spans.map((s) => s.name), ['inner', 'outer', 'fine']);
  assert.equal(spans[0].status.code, SpanStatusCode.ERROR);
  assert.equal(spans[0].attributes['error.type'], 'TypeError');
  assert.notEqual(spans[2].status.code, SpanStatusCode.ERROR);
  assert.ok(!JSON.stringify(spans.map((s) => [s.attributes, s.events, s.status])).includes('secret detail'));
});

test('M12 traces leave as OTLP when an endpoint is set', async () => {
  const received: string[] = [];
  const collector = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => (received.push(`${req.url} ${body}`), res.end('{}')));
  });
  await new Promise<void>((ready) => collector.listen(0, '127.0.0.1', ready));
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
  try {
    const live = await startTracing();
    await otelObserver(live.tracer).span('to the collector', { 'sahayak.cost_inr': 1 }, async () => {});
    await live.stop();
    assert.match(received.join(), /\/v1\/traces .*to the collector/);
    assert.match(received.join(), /sahayak/);
  } finally {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    collector.close();
  }
});
