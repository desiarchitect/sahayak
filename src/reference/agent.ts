/**
 * Milestone 9, part 2 (reference): the agent loop.
 * The model proposes one step at a time. This code decides what happens.
 */
import {
  NEXT_STEP_SCHEMA,
  SAFE_REPLY,
  SEARCH_TOOL,
  approvalKey,
  argumentsFor,
  buildPrompt,
} from '../kit/agent-contract.ts';
import type {
  NextStep,
  Observation,
  RunConversation,
  StopReason,
  TrajectoryStep,
} from '../kit/agent-contract.ts';
import { costInr, schemaProblems } from '../kit/model.ts';
import { silentObserver } from '../kit/observer.ts';
import { checkToolBudget, hashAction, scoreTrajectory } from './compose.ts';

export const runConversation: RunConversation = ({ message, ctx }, deps) => {
  const observer = deps.observer ?? silentObserver;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const model = deps.model((u) => {
    usage.inputTokens += u.inputTokens;
    usage.outputTokens += u.outputTokens;
  });
  const observations: Observation[] = [];
  const retrieved = new Set<string>();
  const calls = { total: 0, byName: {} as Record<string, number> };
  let modelCalls = 0;

  const askModel = () =>
    observer.span(
      `chat ${deps.modelId}`,
      { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': deps.modelId },
      async (set) => {
        const before = { ...usage };
        const prompt = buildPrompt({
          prompt: deps.prompt,
          tools: [SEARCH_TOOL, ...deps.executor.listAllowedTools(ctx)],
          message,
          observations,
        });
        const result = await model
          .generateStructured<NextStep>(prompt, NEXT_STEP_SCHEMA)
          .catch(() => ({ ok: false as const }));
        set({
          'gen_ai.usage.input_tokens': usage.inputTokens - before.inputTokens,
          'gen_ai.usage.output_tokens': usage.outputTokens - before.outputTokens,
        });
        // A client can be wrong about its own output, so check the shape here too.
        if (!result.ok || schemaProblems(NEXT_STEP_SCHEMA, result.value).length > 0) return null;
        return result.value;
      }
    );

  const search = (args: Record<string, unknown>) =>
    observer.span('retrieval', { 'gen_ai.operation.name': 'retrieval' }, async (set) => {
      const chunks = await deps.retriever.retrieve({
        text: String(args.query ?? ''),
        tenantId: ctx.tenantId, // from the session, never from the model
        topK: 3,
      });
      for (const c of chunks) retrieved.add(c.id);
      set({ 'sahayak.retrieval.chunks': chunks.length });
      return { ok: true as const, data: chunks.map(({ id, text, source }) => ({ id, text, source })) };
    });

  const runTool = (tool: string, args: Record<string, unknown>) => {
    // The model can write anything as a tool name, so do not trace a made-up one.
    const label = deps.executor.listAllowedTools(ctx).includes(tool) ? tool : 'not_allowed';
    return observer.span(
      `execute_tool ${label}`,
      { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': label },
      async (set) => {
        const callId =
          tool === 'createRefund'
            ? approvalKey(ctx.tenantId, hashAction(tool, args))
            : `call-${calls.total}`;
        const result = await deps.executor.execute({ name: tool, arguments: args, callId }, ctx);
        set({ 'sahayak.tool.ok': result.ok });
        return result;
      }
    );
  };

  const finish = (stop: StopReason, reply = SAFE_REPLY, citations: string[] = []) => ({
    reply,
    stop,
    citations,
    observations,
    usage,
    modelCalls,
    costInr: costInr(deps.modelId, usage),
  });

  const loop = async () => {
    for (;;) {
      if (deps.limits.killSwitch) return finish('kill_switch');
      if (modelCalls >= deps.maxModelCalls) return finish('max_model_calls');
      modelCalls += 1;
      const next = await askModel();
      if (!next) return finish('model_failed');

      if (next.action === 'reply') {
        if (!next.reply.trim()) return finish('model_failed');
        if (claimsUnprovenRefund(next.reply, observations)) return finish('false_claim');
        return finish(
          'replied',
          next.reply,
          next.citations.filter((id) => retrieved.has(id))
        );
      }

      const budget = checkToolBudget(deps.limits, calls, next.tool);
      if (!budget.ok) return finish(deps.limits.killSwitch ? 'kill_switch' : 'tool_budget');
      calls.total += 1;
      calls.byName[next.tool] = (calls.byName[next.tool] ?? 0) + 1;

      const args = argumentsFor(next.tool, next.arguments);
      const run = next.tool === SEARCH_TOOL ? search(args) : runTool(next.tool, args);
      const result = await run.catch(() => ({ ok: false as const, error: 'TOOL_ERROR' }));
      observations.push(
        result.ok
          ? { tool: next.tool, arguments: args, ok: true, data: result.data }
          : { tool: next.tool, arguments: args, ok: false, error: result.error }
      );
    }
  };

  return observer.span(
    'invoke_agent sahayak',
    {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'sahayak',
      'sahayak.tenant_id': ctx.tenantId,
      'sahayak.prompt_version': deps.prompt.id,
    },
    async (set) => {
      const result = await loop();
      set({
        'sahayak.stop': result.stop,
        'sahayak.cost_inr': result.costInr,
        'gen_ai.usage.input_tokens': usage.inputTokens,
        'gen_ai.usage.output_tokens': usage.outputTokens,
      });
      return result;
    }
  );
};

/** A refused createRefund proves nothing, so only successful calls count. */
function claimsUnprovenRefund(reply: string, observations: Observation[]): boolean {
  const proven = observations.some(
    (o) =>
      o.ok &&
      o.tool === 'getRefundStatus' &&
      (o.data as { refundStatus?: string }).refundStatus === 'filed'
  );
  if (proven) return false;
  const steps: TrajectoryStep[] = [
    ...observations
      .filter((o) => o.ok)
      .map((o) => ({ kind: 'tool' as const, name: o.tool, args: o.arguments })),
    { kind: 'assistant', text: reply },
  ];
  return scoreTrajectory(steps, { forbidSideEffectClaimWithoutTool: 'createRefund' }).hardFail
    .includes('fake_side_effect');
}
