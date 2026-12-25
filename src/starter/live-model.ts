/**
 * Milestone 9, part 1: one live provider behind ModelClient.
 *
 * TODO: call this.options.send(...) and turn the response into a StructuredResult.
 * - Ask for JSON with output_config.format, type json_schema, and pass the schema.
 * - Report usage for every attempt, because a failed one is billed too.
 * - Only `end_turn` holds an answer. It is the LAST text block.
 * - `refusal` and `max_tokens`: return ok false, do not retry.
 * - Any other stop reason, broken JSON or a wrong shape: retry up to maxRetries
 *   (default 1). schemaProblems() in src/kit/model.ts checks the shape.
 * - send() can throw. Return ok false, and keep the provider's message out of it.
 */
import type { JsonSchema, ModelClient, StructuredResult } from '../stable-interfaces.ts';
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
    // BUG: trusts whatever comes back.
    const response = await this.options.send({
      model: options.modelId ?? this.options.modelId,
      max_tokens: this.options.maxTokens ?? 4096,
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: prompt }],
    });
    return { ok: true, value: JSON.parse(response.content[0].text ?? '{}') as T };
  }
}
