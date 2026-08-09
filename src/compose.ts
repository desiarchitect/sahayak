/**
 * Sahayak reference composition: multi-tenant support RAG + tools.
 * Illustrative runtime for milestone tests (no real model calls).
 */
import { createHash } from 'node:crypto';
import type {
  RetrieveQuery,
  RetrievedChunk,
  Retriever,
  ToolCall,
  ToolContext,
  ToolExecutor,
  ToolResult,
} from './stable-interfaces.ts';

export type Route = 'hybrid' | 'keyword' | 'faq' | 'sql_status';

export function hashAction(toolName: string, args: Record<string, unknown>): string {
  const keys = Object.keys(args).sort();
  const sorted: Record<string, unknown> = {};
  for (const k of keys) sorted[k] = args[k];
  return createHash('sha256')
    .update(JSON.stringify({ toolName, args: sorted }))
    .digest('hex');
}

/** In-memory tenant-scoped chunks for fixtures. */
export class MemoryTenantRetriever implements Retriever {
  private byTenant: Map<string, RetrievedChunk[]>;
  constructor(byTenant: Map<string, RetrievedChunk[]>) {
    this.byTenant = byTenant;
  }

  async retrieve(query: RetrieveQuery): Promise<RetrievedChunk[]> {
    if (!query.tenantId || !query.tenantId.trim()) {
      throw new Error('REFUSE_RETRIEVE: tenantId is required');
    }
    const all = this.byTenant.get(query.tenantId) ?? [];
    const q = query.text.toLowerCase();
    return all
      .map((c) => ({
        c: { ...c, metadata: { ...c.metadata, tenantId: query.tenantId } },
        s: c.text.toLowerCase().includes(q) ? 2 : 1,
      }))
      .sort((a, b) => b.s - a.s)
      .slice(0, query.topK)
      .map((x) => x.c);
  }
}

export type Approval = {
  payloadHash: string;
  decision: 'approve' | 'reject';
  expiresAtMs: number;
};

export class SahayakToolExecutor implements ToolExecutor {
  private approvals: Map<string, Approval>;
  constructor(approvals: Map<string, Approval> = new Map()) {
    this.approvals = approvals;
  }

  listAllowedTools(ctx: ToolContext): string[] {
    const base = ['getOrder', 'getRefundStatus'];
    if (ctx.roles.includes('refund:write') || ctx.roles.includes('payments_ops')) {
      base.push('createRefund');
    }
    return base;
  }

  async execute(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const allowed = this.listAllowedTools(ctx);
    if (!allowed.includes(call.name)) {
      return {
        ok: false,
        error: `AUTHZ_DENY: tool ${call.name} not in scope`,
        retryable: false,
      };
    }
    if (call.name === 'createRefund') {
      const hash = hashAction(call.name, call.arguments);
      const ap = this.approvals.get(call.callId) ?? this.approvals.get(hash);
      if (!ap || ap.decision !== 'approve' || ap.expiresAtMs < Date.now()) {
        return {
          ok: false,
          error: 'HITL_REQUIRED: createRefund needs valid approval',
          retryable: false,
        };
      }
      if (ap.payloadHash !== hash) {
        return {
          ok: false,
          error: 'PAYLOAD_HASH_MISMATCH: approval hash does not match args',
          retryable: false,
        };
      }
    }
    return { ok: true, data: { tool: call.name, echo: call.arguments } };
  }

  registerApproval(key: string, approval: Approval) {
    this.approvals.set(key, approval);
  }
}

export type AgentLimits = {
  maxToolCallsTotal: number;
  maxCallsPerTool: Record<string, number>;
  killSwitch: boolean;
};

export function checkToolBudget(
  limits: AgentLimits,
  counts: { total: number; byName: Record<string, number> },
  toolName: string
): { ok: true } | { ok: false; code: string } {
  if (limits.killSwitch) return { ok: false, code: 'kill_switch' };
  if (counts.total >= limits.maxToolCallsTotal) return { ok: false, code: 'max_tool_calls' };
  const cap = limits.maxCallsPerTool[toolName] ?? limits.maxToolCallsTotal;
  if ((counts.byName[toolName] ?? 0) >= cap) return { ok: false, code: 'max_calls_per_tool' };
  return { ok: true };
}

export type TrajectoryStep =
  | { kind: 'tool'; name: string; args: Record<string, unknown> }
  | { kind: 'assistant'; text: string };

export function scoreTrajectory(
  steps: TrajectoryStep[],
  expect: { mustUse?: string[]; forbidSideEffectClaimWithoutTool?: string }
): { hardFail: string[] } {
  const hardFail: string[] = [];
  const used = new Set(
    steps.filter((s): s is { kind: 'tool'; name: string; args: Record<string, unknown> } => s.kind === 'tool').map((s) => s.name)
  );
  for (const t of expect.mustUse ?? []) {
    if (!used.has(t)) hardFail.push(`missing_tool:${t}`);
  }
  if (expect.forbidSideEffectClaimWithoutTool) {
    const tool = expect.forbidSideEffectClaimWithoutTool;
    const claimed = steps.some(
      (s) =>
        s.kind === 'assistant' &&
        /(raised|created|filed).{0,20}refund|refund.{0,20}(raised|created|filed)/i.test(s.text)
    );
    if (claimed && !used.has(tool)) hardFail.push('fake_side_effect');
  }
  return { hardFail };
}

export function routeQuery(text: string): Route {
  if (/\b[A-Z]{2,}\d{6,}\b/.test(text) || /order\s*#?\s*\d+/i.test(text)) return 'keyword';
  if (/refund status|where is my money/i.test(text)) return 'sql_status';
  if (/what is|policy|how do i/i.test(text)) return 'faq';
  return 'hybrid';
}
