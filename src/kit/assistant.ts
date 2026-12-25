/** Puts your pieces together: gates, loop, retriever, model and prompt. */
import { readFileSync } from 'node:fs';
import type { EvalCase, ModelOutput, RetrievedChunk, Retriever, ToolContext } from '../stable-interfaces.ts';
import type { AgentLimits, OrderStore } from '../starter/compose.ts';
import { approvalKey, loadPrompt } from './agent-contract.ts';
import type { ConversationResult } from './agent-contract.ts';
import { DEMO_MODEL_ID, demoModel } from './demo-model.ts';
import { implName, load } from './impl.ts';
import type { ModelFactory } from './model.ts';
import type { Observer } from './observer.ts';

const fixture = <T>(name: string) =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8')) as T;

export type Assistant = {
  promptId: string;
  modelId: string;
  retrieverName: string;
  chat(message: string, ctx: ToolContext): Promise<ConversationResult>;
  /** What a reviewer's screen would do: approve one exact refund for 15 minutes. */
  approveRefund(tenantId: string, args: { orderId: string; amountInr: number }): void;
  /** One evaluation case, with its own orders and approvals. */
  invoke(input: EvalCase['input'], context: EvalCase['context']): Promise<ModelOutput>;
  close(): Promise<void>;
};

/** Flags: --live, --db, --docker, --prompt=<id> */
export async function buildAssistant(
  options: { args?: string[]; observer?: Observer } = {}
): Promise<Assistant> {
  const args = options.args ?? process.argv.slice(2);
  const compose = await load('compose');
  const { runConversation } = await load('agent');
  const orders = fixture<OrderStore>('orders.json');

  let modelId = DEMO_MODEL_ID;
  let model: ModelFactory = demoModel;
  if (args.includes('--live')) {
    if (!process.env.ANTHROPIC_API_KEY || !process.env.SAHAYAK_MODEL) {
      throw new Error('--live needs ANTHROPIC_API_KEY and SAHAYAK_MODEL. See "Use a real model" in the README.');
    }
    const { anthropicSend } = await import('./live-transport.ts');
    const { LiveModelClient } = await load('live-model');
    const send = await anthropicSend();
    modelId = process.env.SAHAYAK_MODEL;
    model = (onUsage) => new LiveModelClient({ modelId, send, onUsage });
  }

  let retriever: Retriever;
  let retrieverName = 'in memory';
  let close = async () => {};
  if (args.includes('--db') || args.includes('--docker')) {
    const { openDb } = await import('./db.ts');
    const { hashingEmbedder } = await import('./embed.ts');
    const { PgRetriever } = await load('pg-retriever');
    const db = await openDb({ docker: args.includes('--docker'), rules: implName });
    retriever = new PgRetriever(db.app, hashingEmbedder);
    retrieverName = db.engine;
    close = db.close;
  } else {
    const tenants = fixture<Record<string, RetrievedChunk[]>>('tenants.json');
    retriever = new compose.MemoryTenantRetriever(new Map(Object.entries(tenants)));
  }

  const promptId = args.find((a) => a.startsWith('--prompt='))?.slice(9) ?? 'support-v1';
  const prompt = loadPrompt(promptId, modelId);
  const limits: AgentLimits = {
    maxToolCallsTotal: 6,
    maxCallsPerTool: { getOrder: 3, searchPolicy: 3, createRefund: 1 },
    killSwitch: process.env.SAHAYAK_KILL_SWITCH === '1',
  };

  const newDesk = () => {
    const executor = new compose.SahayakToolExecutor(new Map(), structuredClone(orders));
    return {
      chat: (message: string, ctx: ToolContext) =>
        runConversation(
          { message, ctx },
          { model, modelId, prompt, retriever, executor, limits, maxModelCalls: 8, observer: options.observer }
        ),
      approveRefund(tenantId: string, a: { orderId: string; amountInr: number }) {
        const payloadHash = compose.hashAction('createRefund', a);
        executor.registerApproval(approvalKey(tenantId, payloadHash), {
          tenantId,
          payloadHash,
          decision: 'approve',
          expiresAtMs: Date.now() + 15 * 60_000,
        });
      },
    };
  };

  return {
    promptId,
    modelId,
    retrieverName,
    ...newDesk(),
    async invoke(input, context) {
      const c = context as { tenantId: string; roles: string[]; approved?: { orderId: string; amountInr: number } };
      const desk = newDesk();
      if (c.approved) desk.approveRefund(c.tenantId, c.approved);
      const started = performance.now();
      const result = await desk.chat(String(input), { tenantId: c.tenantId, userId: 'eval', roles: c.roles });
      return {
        text: `${result.reply}\nSources: ${result.citations.join(', ')}`,
        modelId,
        promptVersion: prompt.id,
        latencyMs: performance.now() - started,
        costInrEstimate: result.costInr,
        toolCalls: result.observations.map((o, i) => ({ name: o.tool, arguments: o.arguments, callId: String(i) })),
      };
    },
    close,
  };
}
