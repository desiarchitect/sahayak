/**
 * Milestone 9, part 1 (reference): one live provider behind ModelClient.
 * `send` is passed in, so the tests run with no SDK, no key and no network.
 */
import type { JsonSchema, ModelClient, StructuredResult } from '../stable-interfaces.ts';
import { schemaProblems } from '../kit/model.ts';
import type { LiveModelOptions } from '../kit/live-transport.ts';

export class LiveModelClient implements ModelClient {
  private options: LiveModelOptions;
  constructor(options: LiveModelOptions) {
    this.options = options;
  }

  async generateStructured<T>(
    prompt: string,
    schema: JsonSchema,
    options: { maxRetries?: number; modelId?: string } = {}
  ): Promise<StructuredResult<T>> {
    const maxAttempts = 1 + (options.maxRetries ?? 1);
    let error = '';
    let rawOutput = '';
    let attempts = 0;

    while (attempts < maxAttempts) {
      attempts += 1;
      let response;
      try {
        response = await this.options.send({
          model: options.modelId ?? this.options.modelId,
          max_tokens: this.options.maxTokens ?? 4096,
          output_config: { effort: 'low', format: { type: 'json_schema', schema } },
          messages: [{ role: 'user', content: prompt }],
        });
      } catch (e) {
        // The SDK already retried what is worth retrying. Keep the provider's
        // message out of the result, because it can end up in front of a customer.
        const name = e instanceof Error ? e.constructor.name : 'unknown';
        return { ok: false, error: `provider_error:${name}`, rawOutput: '', attempts };
      }

      // Count every attempt. A failed one is still billed.
      const u = response.usage;
      this.options.onUsage({
        inputTokens:
          u.input_tokens +
          (u.cache_creation_input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0),
        outputTokens: u.output_tokens,
      });

      // The answer is the last text block. Thinking blocks can come before it.
      rawOutput = response.content.filter((b) => b.type === 'text').at(-1)?.text ?? '';

      if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
        // Asking again gives the same result, so do not pay for it twice.
        return { ok: false, error: response.stop_reason, rawOutput, attempts };
      }
      if (response.stop_reason !== 'end_turn') {
        error = String(response.stop_reason);
        continue;
      }
      try {
        const value: unknown = JSON.parse(rawOutput);
        const problems = schemaProblems(schema, value);
        if (problems.length === 0) return { ok: true, value: value as T };
        error = `schema_mismatch: ${problems.join('; ')}`;
      } catch {
        error = 'invalid_json';
      }
    }
    return { ok: false, error, rawOutput, attempts };
  }
}
