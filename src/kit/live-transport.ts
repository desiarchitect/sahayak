/** The slice of the Messages API that the live adapter uses, and how it is sent. */
import type { JsonSchema } from '../stable-interfaces.ts';
import type { Usage } from './model.ts';

export type LiveRequest = {
  model: string;
  max_tokens: number;
  output_config: {
    effort: 'low' | 'medium' | 'high';
    format: { type: 'json_schema'; schema: JsonSchema };
  };
  messages: { role: 'user'; content: string }[];
};

export type LiveResponse = {
  stop_reason: string | null;
  content: { type: string; text?: string }[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  };
};

export type Send = (request: LiveRequest) => Promise<LiveResponse>;

export type LiveModelOptions = {
  modelId: string;
  send: Send;
  onUsage: (usage: Usage) => void;
  maxTokens?: number;
};

/**
 * Sends with the official SDK, which reads ANTHROPIC_API_KEY itself.
 * `options` exists for tests, which pass a fake fetch.
 */
export async function anthropicSend(
  options: { apiKey?: string; fetch?: typeof fetch; maxRetries?: number } = {}
): Promise<Send> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic({ timeout: 60_000, ...options });
  return async (request) => client.messages.create(request);
}
