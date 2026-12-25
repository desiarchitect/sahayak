/**
 * Shared pieces for milestones 9 to 12. You do not need to change src/kit.
 */
import { readFileSync } from 'node:fs';
import type { JsonSchema, ModelClient, StructuredResult } from '../stable-interfaces.ts';

export type Usage = { inputTokens: number; outputTokens: number };

/**
 * One model client per conversation, so tokens are counted against the right
 * customer even when many conversations run at once.
 */
export type ModelFactory = (onUsage: (usage: Usage) => void) => ModelClient;

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

type PriceFile = {
  asOf: string;
  inrPerUsd: number;
  usdPerMillionTokens: Record<string, { input: number; output: number }>;
};
const prices = JSON.parse(
  readFileSync(new URL('../../fixtures/prices.json', import.meta.url), 'utf8')
) as PriceFile;

export function costInr(modelId: string, usage: Usage): number {
  const price = prices.usdPerMillionTokens[modelId];
  if (!price) throw new Error(`No price for ${modelId}. Add it to fixtures/prices.json`);
  const usd = (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000;
  return usd * prices.inrPerUsd;
}

/** Plays back fixed answers. Use it to act out a model that misbehaves. */
export class ScriptedModel implements ModelClient {
  prompts: string[] = [];
  private answers: unknown[];
  private onUsage: (usage: Usage) => void;
  constructor(answers: unknown[], onUsage: (usage: Usage) => void = () => {}) {
    this.answers = [...answers];
    this.onUsage = onUsage;
  }
  async generateStructured<T>(prompt: string): Promise<StructuredResult<T>> {
    this.prompts.push(prompt);
    this.onUsage({ inputTokens: 100, outputTokens: 10 });
    // The last answer repeats, like a model stuck in a loop.
    const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
    if (next instanceof Error) throw next;
    if (next === undefined) return { ok: false, error: 'empty script', rawOutput: '', attempts: 1 };
    return { ok: true, value: structuredClone(next) as T };
  }
}

/** Checks the small part of JSON Schema this kit uses. Returns the problems. */
export function schemaProblems(schema: JsonSchema, value: unknown, path = 'value'): string[] {
  const types = schema.type === undefined ? [] : [schema.type].flat();
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const typeOk =
    types.length === 0 ||
    types.includes(actual) ||
    (types.includes('integer') && Number.isInteger(value));
  if (!typeOk) return [`${path} is ${actual}, expected ${types.join(' or ')}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return [`${path} is not one of the allowed values`];
  }
  if (actual === 'array' && schema.items) {
    return (value as unknown[]).flatMap((v, i) =>
      schemaProblems(schema.items as JsonSchema, v, `${path}[${i}]`)
    );
  }
  if (actual !== 'object') return [];
  const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const record = value as Record<string, unknown>;
  const problems = ((schema.required ?? []) as string[])
    .filter((k) => !Object.hasOwn(record, k))
    .map((k) => `${path}.${k} is missing`);
  for (const [k, v] of Object.entries(record)) {
    if (Object.hasOwn(props, k)) problems.push(...schemaProblems(props[k], v, `${path}.${k}`));
    else if (schema.additionalProperties === false) problems.push(`${path}.${k} is not allowed`);
  }
  return problems;
}
