/**
 * Not a milestone. Checks that the official SDK accepts our request and that the
 * reference adapter reads its answer, with a fake network. No key, no cost.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEXT_STEP_SCHEMA } from '../src/kit/agent-contract.ts';
import { anthropicSend } from '../src/kit/live-transport.ts';
import { LiveModelClient } from '../src/reference/live-model.ts';

const step = {
  action: 'reply', tool: '', reply: 'Hi', citations: [],
  arguments: { orderId: null, amountInr: null, query: null },
};

test('the SDK sends our request and hands back the answer', async () => {
  const seen: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const answerWith = (status: number, body: object) => (async (url, init) => {
    seen.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const ask = async (status: number, body: object) => {
    const send = await anthropicSend({ apiKey: 'test-key', maxRetries: 0, fetch: answerWith(status, body) });
    return new LiveModelClient({ modelId: 'claude-opus-5-6', send, onUsage: () => {} })
      .generateStructured('PROMPT', NEXT_STEP_SCHEMA);
  };

  const ok = await ask(200, {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(step) }], usage: { input_tokens: 9, output_tokens: 4 },
  });
  assert.deepEqual(ok, { ok: true, value: step });
  assert.match(seen[0].url, /\/v1\/messages$/);
  assert.ok([...seen[0].headers].some(([, value]) => value.includes('test-key')), 'signed in');
  assert.deepEqual(Object.keys(seen[0].body).sort(), ['max_tokens', 'messages', 'model', 'output_config']);

  const limited = await ask(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } });
  assert.deepEqual(limited, { ok: false, error: 'provider_error:RateLimitError', rawOutput: '', attempts: 1 });
});
