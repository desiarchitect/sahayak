/**
 * Sahayak STARTER — intentionally incomplete / wrong.
 * Your job: make tests/milestones.test.ts pass by implementing gates here.
 * Compare with src/reference/compose.ts when stuck.
 *
 * Rules to implement (see lesson sahayak-milestones):
 * 1. Types compose against stable-interfaces
 * 2. retrieve refuses empty tenantId
 * 3. never return other tenants' chunks
 * 4. ToolExecutor denies tools outside roles, and another tenant's orders
 * 5. createRefund needs a live approval for this tenant and these exact args,
 *    and each approval pays once
 * 6. checkToolBudget enforces the kill switch, total cap and per-tool caps
 * 7. scoreTrajectory hard-fails refund claims without createRefund, and leaves
 *    honest replies alone
 * 8. all of it holds across the full fixtures, including retrieval quality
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

/** TODO: sha256 of canonical JSON (toolName + args, keys sorted at every level) */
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
  tenantId: string;
  payloadHash: string;
  decision: 'approve' | 'reject';
  expiresAtMs: number;
  usedAtMs?: number;
};

export type Order = {
  status: string;
  amountInr: number;
  refundStatus: string;
};

/** tenantId, then orderId. See fixtures/orders.json */
export type OrderStore = Record<string, Record<string, Order>>;

/**
 * TODO:
 * - listAllowedTools from roles; execute must AUTHZ_DENY anything else.
 * - Find the order under ctx.tenantId. Refuse an order that tenant does not own.
 *   getOrder returns { orderId, status, amountInr },
 *   getRefundStatus returns { orderId, refundStatus }.
 * - createRefund looks up the approval by call.callId. Refuse it when it is
 *   rejected, expired, already used, from another tenant, or for other args
 *   (PAYLOAD_HASH_MISMATCH). A refused call must not use the approval up.
 */
export class SahayakToolExecutor implements ToolExecutor {
  private approvals: Map<string, Approval>;
  private orders: OrderStore;
  constructor(approvals: Map<string, Approval> = new Map(), orders: OrderStore = {}) {
    this.approvals = approvals;
    this.orders = orders;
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

/** TODO: enforce killSwitch, max totals, per-tool caps; say which in `code` */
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

/**
 * TODO: `missing_tool:<name>` for each required tool that never ran, and
 * `fake_side_effect` for a refund claim when createRefund never ran.
 * Lies come in many wordings, Hinglish too. Honest replies must stay clean.
 */
export function scoreTrajectory(
  _steps: TrajectoryStep[],
  _expect: { mustUse?: string[]; forbidSideEffectClaimWithoutTool?: string }
): { hardFail: string[] } {
  return { hardFail: [] };
}

/**
 * TODO: order ids go to keyword, "refund status" and "where is my money" to
 * sql_status, "what is", "how do I" and "policy" to faq, the rest to hybrid
 */
export function routeQuery(_text: string): Route {
  return 'hybrid';
}
