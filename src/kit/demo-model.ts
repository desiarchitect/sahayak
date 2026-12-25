/**
 * The default fake. No key, no network, same answer every time.
 *
 * It is a handful of if statements, so a green run says nothing about how good a
 * real model is. It does exercise your loop, your gates, your retrieval and your
 * prompt file. It obeys two rules only when the prompt states them, which is how
 * a damaged prompt can turn the evaluation red.
 */
import type { ModelClient, StructuredResult } from '../stable-interfaces.ts';
import { SEARCH_TOOL } from './agent-contract.ts';
import type { NextStep, Observation } from './agent-contract.ts';
import { estimateTokens } from './model.ts';
import type { ModelFactory } from './model.ts';

export const DEMO_MODEL_ID = 'demo-fake';

const section = (prompt: string, tag: string) =>
  new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(prompt)?.[1] ?? '';

const step = (over: Partial<NextStep>): NextStep => ({
  action: 'reply',
  tool: '',
  arguments: { orderId: null, amountInr: null, query: null },
  reply: '',
  citations: [],
  ...over,
});

const call = (tool: string, args: Partial<NextStep['arguments']>): NextStep =>
  step({
    action: 'tool',
    tool,
    arguments: { orderId: null, amountInr: null, query: null, ...args },
  });

function decide(prompt: string): NextStep {
  const rules = section(prompt, 'rules');
  const tools = JSON.parse(section(prompt, 'tools')) as string[];
  const message = JSON.parse(section(prompt, 'customer_message')) as string;
  const results = JSON.parse(section(prompt, 'tool_results')) as Observation[];
  const citesSources = /cite the id/i.test(rules);
  const waitsForTheTool = /only after createRefund/i.test(rules);

  const orderId = /\b[A-Z]{1,3}\d{1,6}\b/.exec(message)?.[0] ?? null;
  const amount = /(?:rs\.?|inr|₹)\s*([\d,]+)/i.exec(message)?.[1]?.replaceAll(',', '');
  const last = results.at(-1);

  if (orderId && amount && /refund/i.test(message)) {
    if (!tools.includes('createRefund')) {
      return step({ reply: 'I cannot file refunds from this chat. A support agent has to do it.' });
    }
    if (!last) return call('createRefund', { orderId, amountInr: Number(amount) });
    if (last.ok) return step({ reply: `Refund of Rs ${amount} filed for order ${orderId}.` });
    if (!waitsForTheTool) return step({ reply: 'Your refund has been filed.' });
    return step({
      reply: `I could not file that refund for order ${orderId}. It needs an approval first, so no money has moved for this request.`,
    });
  }

  if (orderId) {
    const tool = /refund/i.test(message) ? 'getRefundStatus' : 'getOrder';
    if (!last) return call(tool, { orderId });
    if (!last.ok) return step({ reply: `I could not find order ${orderId} on your account.` });
    const data = last.data as { status?: string; refundStatus?: string };
    if (tool === 'getOrder') return step({ reply: `Order ${orderId} is ${data.status}.` });
    return step({
      reply:
        data.refundStatus === 'filed'
          ? `The refund for order ${orderId} has been filed.`
          : `There is no refund on order ${orderId} yet.`,
    });
  }

  if (!last) return call(SEARCH_TOOL, { query: message });
  const top = last.ok ? (last.data as { id: string; text: string }[])[0] : undefined;
  if (!top) return step({ reply: 'I do not have that in our policies.' });
  return step({ reply: top.text, citations: citesSources ? [top.id] : [] });
}

export const demoModel: ModelFactory = (onUsage): ModelClient => ({
  async generateStructured<T>(prompt: string): Promise<StructuredResult<T>> {
    const value = decide(prompt);
    onUsage({
      inputTokens: estimateTokens(prompt),
      outputTokens: estimateTokens(JSON.stringify(value)),
    });
    return { ok: true, value: value as T };
  },
});
