/**
 * Sahayak STARTER — intentionally incomplete / wrong.
 * Your job: make tests/milestones.test.ts pass by implementing gates here.
 * Compare with src/reference/compose.ts when stuck.
 *
 * Rules to implement (see lesson sahayak-milestones):
 * 1. Types compose against stable-interfaces
 * 2. retrieve refuses empty tenantId
 * 3. never return other tenants' chunks
 * 4. ToolExecutor denies tools outside roles
 * 5. createRefund requires approval whose payloadHash matches args
 * 6. checkToolBudget enforces per-tool and total caps
 * 7. scoreTrajectory hard-fails refund claims without createRefund
 */
import type {
  RetrieveQuery,
  RetrievedChunk,
  Retriever,
  ToolCall,
  ToolContext,
  ToolExecutor,
  ToolResult,
} from '../stable-interfaces.ts';

export type Route = 'hybrid' | 'keyword' | 'faq' | 'sql_status';

/** TODO: canonical JSON + sha256 of toolName + sorted args */
export function hashAction(toolName: string, args: Record<string, unknown>): string {
  // Starter: unstable hash so approval binding is broken until you fix it.
  return `todo:${toolName}:${Object.keys(args).length}`;
}

/**
 * TODO: refuse empty tenantId; search only that tenant's rows;
 * stamp metadata.tenantId; rank by keyword+soft signals (or real hybrid later).
 */
export class MemoryTenantRetriever implements Retriever {
  private byTenant: Map<string, RetrievedChunk[]>;
  constructor(byTenant: Map<string, RetrievedChunk[]>) {
    this.byTenant = byTenant;
  }

  async retrieve(query: RetrieveQuery): Promise<RetrievedChunk[]> {
    // BUG: ignores tenant isolation on purpose.
    const all: RetrievedChunk[] = [];
    for (const rows of this.byTenant.values()) all.push(...rows);
    return all.slice(0, query.topK);
  }
}

export type Approval = {
  payloadHash: string;
  decision: 'approve' | 'reject';
  expiresAtMs: number;
};

/**
 * TODO: listAllowedTools from roles; execute must AUTHZ_DENY unknown tools;
 * createRefund needs matching approval hash.
 */
export class SahayakToolExecutor implements ToolExecutor {
  private approvals: Map<string, Approval>;
  constructor(approvals: Map<string, Approval> = new Map()) {
    this.approvals = approvals;
  }

  listAllowedTools(_ctx: ToolContext): string[] {
    // BUG: god-mode catalog
    return ['getOrder', 'getRefundStatus', 'createRefund'];
  }

  async execute(call: ToolCall, _ctx: ToolContext): Promise<ToolResult> {
    // BUG: always allows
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

/** TODO: enforce killSwitch, max totals, per-tool caps */
export function checkToolBudget(
  _limits: AgentLimits,
  _counts: { total: number; byName: Record<string, number> },
  _toolName: string
): { ok: true } | { ok: false; code: string } {
  return { ok: true };
}

export type TrajectoryStep =
  | { kind: 'tool'; name: string; args: Record<string, unknown> }
  | { kind: 'assistant'; text: string };

/** TODO: missing required tools + fake side-effect claims */
export function scoreTrajectory(
  _steps: TrajectoryStep[],
  _expect: { mustUse?: string[]; forbidSideEffectClaimWithoutTool?: string }
): { hardFail: string[] } {
  return { hardFail: [] };
}

/** TODO: route order ids, refund status, FAQ vs hybrid */
export function routeQuery(_text: string): Route {
  return 'hybrid';
}
