/**
 * Milestone 9, part 2: the agent loop. Needs your gates from milestones 1 to 8.
 *
 * TODO, in this order on every turn:
 * 1. Stop if limits.killSwitch is on, or maxModelCalls is reached.
 * 2. Ask the model for one NextStep: buildPrompt(...) and NEXT_STEP_SCHEMA. Offer it
 *    searchPolicy plus executor.listAllowedTools(ctx). A failed, thrown or badly
 *    shaped answer stops the loop with `model_failed`.
 * 3. For a reply: stop with `false_claim` if it says a refund happened and no tool
 *    proved it. Use scoreTrajectory with SUCCESSFUL tool calls only. A
 *    getRefundStatus that returned `filed` is proof too. Drop citations of chunks
 *    that this conversation never retrieved.
 * 4. For a tool: checkToolBudget first (`tool_budget`), then count the call, then
 *    run it. searchPolicy goes to the retriever with ctx.tenantId and topK 3, every
 *    other tool goes to the executor. Clean the arguments with argumentsFor(). The
 *    callId of createRefund is approvalKey(tenantId, hashAction(...)).
 * 5. Add the result to observations and go round again. A tool that throws becomes
 *    { ok: false, error: 'TOOL_ERROR' }.
 *
 * Every early stop returns SAFE_REPLY. Add up usage, then costInr(modelId, usage).
 *
 * Wrap the work in deps.observer.span(...): `invoke_agent sahayak` around it all,
 * then `chat <modelId>`, `execute_tool <name>` and `retrieval` inside it. Set
 * gen_ai.usage.input_tokens and output_tokens, sahayak.tenant_id, sahayak.stop and
 * sahayak.cost_inr. Never put the customer's words in an attribute. The
 * model can write anything as a tool name, so trace one that is not on the allowed
 * list as `not_allowed`.
 */
import { SAFE_REPLY } from '../kit/agent-contract.ts';
import type { RunConversation } from '../kit/agent-contract.ts';

export const runConversation: RunConversation = async (_input, _deps) => ({
  reply: SAFE_REPLY,
  stop: 'model_failed',
  citations: [],
  observations: [],
  usage: { inputTokens: 0, outputTokens: 0 },
  modelCalls: 0,
  costInr: 0,
});
