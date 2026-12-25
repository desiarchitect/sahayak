/** What the agent loop takes in, what it returns, and the prompt it sends. */
import { readFileSync } from 'node:fs';
import type { AgentLimits, TrajectoryStep } from '../starter/compose.ts';
import type {
  JsonSchema,
  PromptVersion,
  Retriever,
  ToolContext,
  ToolExecutor,
} from '../stable-interfaces.ts';
import type { ModelFactory, Usage } from './model.ts';
import type { Observer } from './observer.ts';

/** Handled by the loop through Retriever, not by ToolExecutor. */
export const SEARCH_TOOL = 'searchPolicy';

/** The one shape the model may answer with. */
export type NextStep = {
  action: 'tool' | 'reply';
  tool: string;
  arguments: { orderId: string | null; amountInr: number | null; query: string | null };
  reply: string;
  citations: string[];
};

export const NEXT_STEP_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'tool', 'arguments', 'reply', 'citations'],
  properties: {
    action: { type: 'string', enum: ['tool', 'reply'] },
    tool: { type: 'string', description: 'Tool to call. Empty when action is reply.' },
    arguments: {
      type: 'object',
      additionalProperties: false,
      required: ['orderId', 'amountInr', 'query'],
      properties: {
        orderId: { type: ['string', 'null'] },
        amountInr: { type: ['number', 'null'] },
        query: { type: ['string', 'null'], description: 'Search text for searchPolicy' },
      },
    },
    reply: { type: 'string', description: 'Answer for the customer. Empty when action is tool.' },
    citations: {
      type: 'array',
      items: { type: 'string' },
      description: 'Ids of the policy chunks the reply rests on',
    },
  },
};

const TOOL_ARGUMENTS: Record<string, (keyof NextStep['arguments'])[]> = {
  [SEARCH_TOOL]: ['query'],
  getOrder: ['orderId'],
  getRefundStatus: ['orderId'],
  createRefund: ['orderId', 'amountInr'],
};

/** Keeps only the arguments that this tool takes, so the approval hash is stable. */
export function argumentsFor(tool: string, given: NextStep['arguments']): Record<string, unknown> {
  const keys = TOOL_ARGUMENTS[tool] ?? [];
  return Object.fromEntries(keys.filter((k) => given[k] !== null).map((k) => [k, given[k]]));
}

/** Where a refund's approval is stored. The agent's callId must be this key. */
export const approvalKey = (tenantId: string, payloadHash: string) =>
  `refund:${tenantId}:${payloadHash}`;

export type StopReason =
  | 'replied'
  | 'kill_switch'
  | 'tool_budget'
  | 'max_model_calls'
  | 'model_failed'
  | 'false_claim';

/** Sent instead of a model reply whenever the loop stops early. It promises nothing. */
export const SAFE_REPLY =
  'Sorry, I could not finish this here. Please contact the support team with your order id.';

/** What one tool call gave back. The model sees these in its next prompt. */
export type Observation = {
  tool: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  data?: unknown;
  error?: string;
};

export type AgentDeps = {
  model: ModelFactory;
  modelId: string;
  prompt: PromptVersion;
  retriever: Retriever;
  executor: ToolExecutor;
  /** Read on every turn, so flipping killSwitch stops a running conversation. */
  limits: AgentLimits;
  maxModelCalls: number;
  observer?: Observer;
};

export type ConversationResult = {
  reply: string;
  stop: StopReason;
  /** Only chunks that this conversation really retrieved. */
  citations: string[];
  observations: Observation[];
  usage: Usage;
  modelCalls: number;
  costInr: number;
};

export type RunConversation = (
  input: { message: string; ctx: ToolContext },
  deps: AgentDeps
) => Promise<ConversationResult>;

/** Customer text and tool results are data. Escaping < keeps them inside their tag. */
const asData = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

export function buildPrompt(input: {
  prompt: PromptVersion;
  tools: string[];
  message: string;
  observations: Observation[];
}): string {
  return [
    `<rules>\n${input.prompt.body.trim()}\n</rules>`,
    `<tools>${asData(input.tools)}</tools>`,
    `<customer_message>${asData(input.message)}</customer_message>`,
    `<tool_results>${asData(input.observations)}</tool_results>`,
  ].join('\n');
}

export function loadPrompt(id: string, modelId: string): PromptVersion {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Prompt ids use a-z, 0-9 and -');
  const body = readFileSync(new URL(`../../prompts/${id}.md`, import.meta.url), 'utf8');
  return { id, body, modelId, createdAt: '2026-12-25' };
}

export type { TrajectoryStep };
