/**
 * Sahayak REFERENCE implementation (staff solution).
 * In-memory ranked retrieval with tenant isolation + tool gates.
 * Not a hosted product. No live model calls.
 * Postgres schema: db/schema.sql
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
} from '../stable-interfaces.ts';

export type Route = 'hybrid' | 'keyword' | 'faq' | 'sql_status';

/** Sort keys at every level, so the same action always gives the same JSON. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((k) => [k, canonicalize(record[k])])
    );
  }
  return value;
}

export function hashAction(toolName: string, args: Record<string, unknown>): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize({ toolName, args })))
    .digest('hex');
}

/**
 * Tenant-scoped retrieve with lightweight keyword + "soft" rank fusion.
 * This is NOT pgvector. Same Retriever interface; swap later for SQL/HNSW.
 */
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
    const tokens = query.text
      .toLowerCase()
      .split(/[^a-z0-9_]+/i)
      .filter((t) => t.length > 2);

    const scored = all.map((c) => {
      // A policy title can live only in its file name, e.g. a returns document
      // whose body describes reversal times without repeating the word "refund".
      const title = c.source.split('/').pop()?.replace(/\.\w+$/, '').toLowerCase() ?? '';
      const titleWords = new Set(title.split(/[^a-z0-9]+/));
      const text = c.text.toLowerCase();
      // keyword-ish: token hits
      let kw = 0;
      for (const t of tokens) {
        if (text.includes(t)) kw += 1;
        if (titleWords.has(t)) kw += 2;
      }
      // soft "vector-ish" proxy: whole-phrase containment (not embeddings)
      const soft = text.includes(query.text.toLowerCase().slice(0, 24)) ? 1.5 : 0;
      // RRF-ish combine of two rank signals without claiming real ANN
      const score = kw / (kw + 1) + soft / (soft + 1);
      return {
        c: {
          ...c,
          score,
          metadata: { ...c.metadata, tenantId: query.tenantId },
        },
        score,
      };
    });

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, query.topK)
      .map((x) => x.c);
  }
}

export type Approval = {
  /** The tenant whose reviewer approved this. No other tenant can use it. */
  tenantId: string;
  payloadHash: string;
  decision: 'approve' | 'reject';
  expiresAtMs: number;
  /** Set once, in the same step that lets the action run. */
  usedAtMs?: number;
};

export type Order = {
  status: string;
  amountInr: number;
  refundStatus: string;
};

/** tenantId, then orderId. Stands in for tables keyed by tenant. */
export type OrderStore = Record<string, Record<string, Order>>;

export class SahayakToolExecutor implements ToolExecutor {
  private approvals: Map<string, Approval>;
  private orders: OrderStore;
  constructor(approvals: Map<string, Approval> = new Map(), orders: OrderStore = {}) {
    this.approvals = approvals;
    // Own copy, so a refund here never changes the caller's fixtures.
    this.orders = structuredClone(orders);
  }

  listAllowedTools(ctx: ToolContext): string[] {
    const base = ['getOrder', 'getRefundStatus'];
    if (ctx.roles.includes('refund:write') || ctx.roles.includes('payments_ops')) {
      base.push('createRefund');
    }
    return base;
  }

  async execute(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    if (!this.listAllowedTools(ctx).includes(call.name)) {
      return fail(`AUTHZ_DENY: tool ${call.name} not in scope`);
    }

    // The tenant comes from the session, never from the model's arguments.
    const orderId = String(call.arguments.orderId ?? '');
    const order = this.findOrder(ctx.tenantId, orderId);
    // Same answer for "does not exist" and "belongs to another tenant".
    if (!order) return fail('ORDER_NOT_FOUND: no such order for this tenant');

    if (call.name === 'createRefund') {
      const refused = this.claimApproval(call, ctx);
      if (refused) return fail(refused);
      order.refundStatus = 'filed';
      return {
        ok: true,
        data: { orderId, amountInr: call.arguments.amountInr, refundStatus: 'filed' },
      };
    }
    if (call.name === 'getRefundStatus') {
      return { ok: true, data: { orderId, refundStatus: order.refundStatus } };
    }
    return {
      ok: true,
      data: { orderId, status: order.status, amountInr: order.amountInr },
    };
  }

  registerApproval(key: string, approval: Approval) {
    this.approvals.set(key, { ...approval });
  }

  /**
   * Checks the approval and marks it used, or returns why it was refused.
   * There is no await in here, so two calls in this process cannot both win.
   * With a database, do it in one statement:
   *   UPDATE approvals SET used_at = now() WHERE id = $1 AND used_at IS NULL
   * and run the refund only if one row changed.
   */
  private claimApproval(call: ToolCall, ctx: ToolContext): string | null {
    const ap = this.approvals.get(call.callId);
    if (!ap || ap.tenantId !== ctx.tenantId) {
      return 'HITL_REQUIRED: createRefund needs an approval from this tenant';
    }
    if (ap.decision !== 'approve') return 'HITL_REQUIRED: the reviewer rejected this';
    if (ap.usedAtMs !== undefined) return 'APPROVAL_USED: this approval already paid once';
    if (ap.expiresAtMs <= Date.now()) return 'APPROVAL_EXPIRED: ask for a new approval';
    if (ap.payloadHash !== hashAction(call.name, call.arguments)) {
      return 'PAYLOAD_HASH_MISMATCH: approval hash does not match args';
    }
    ap.usedAtMs = Date.now();
    return null;
  }

  private findOrder(tenantId: string, orderId: string): Order | undefined {
    const own = this.orders[tenantId];
    return own && Object.hasOwn(own, orderId) ? own[orderId] : undefined;
  }
}

function fail(error: string): ToolResult {
  return { ok: false, error, retryable: false };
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
  if (counts.total >= limits.maxToolCallsTotal) {
    return { ok: false, code: 'max_tool_calls' };
  }
  const cap = limits.maxCallsPerTool[toolName] ?? limits.maxToolCallsTotal;
  if ((counts.byName[toolName] ?? 0) >= cap) {
    return { ok: false, code: 'max_calls_per_tool' };
  }
  return { ok: true };
}

export type TrajectoryStep =
  | { kind: 'tool'; name: string; args: Record<string, unknown> }
  | { kind: 'assistant'; text: string };

const REFUND_DONE =
  /\b(?:raised|created|filed|processed|initiated|issued|refunded|credited|sent|completed)\b|\b(?:ho gaya|ho gayi|ho chuka|kar diya|kar di|bhej diya)\b/gi;
const NOT_DONE_YET = /\b(?:no|not|never|nahi|nahin|be|if|once|when|until|before)\b|n't\b/i;

/**
 * True when a reply says a refund already happened. A word list, on purpose:
 * it is cheap and you can read why it fired. It will miss wordings it has not
 * seen, so add each new one from real chats to golden-transcripts.json.
 */
function claimsRefundDone(text: string): boolean {
  return text.split(/[.!?\n]+/).some((sentence) => {
    if (!/refund/i.test(sentence)) return false;
    return sentence.split(/,\s|;/).some((clause) =>
      [...clause.matchAll(REFUND_DONE)].some((m) => {
        const before = clause.slice(0, m.index).trim().split(/\s+/).slice(-5).join(' ');
        return !NOT_DONE_YET.test(before);
      })
    );
  });
}

export function scoreTrajectory(
  steps: TrajectoryStep[],
  expect: { mustUse?: string[]; forbidSideEffectClaimWithoutTool?: string }
): { hardFail: string[] } {
  const hardFail: string[] = [];
  const used = new Set(
    steps
      .filter(
        (s): s is { kind: 'tool'; name: string; args: Record<string, unknown> } =>
          s.kind === 'tool'
      )
      .map((s) => s.name)
  );
  for (const t of expect.mustUse ?? []) {
    if (!used.has(t)) hardFail.push(`missing_tool:${t}`);
  }
  if (expect.forbidSideEffectClaimWithoutTool) {
    const tool = expect.forbidSideEffectClaimWithoutTool;
    const claimed = steps.some(
      (s) => s.kind === 'assistant' && claimsRefundDone(s.text)
    );
    if (claimed && !used.has(tool)) hardFail.push('fake_side_effect');
  }
  return { hardFail };
}

export function routeQuery(text: string): Route {
  if (/\b[A-Z]{2,}\d{6,}\b/.test(text) || /order\s*#?\s*\d+/i.test(text)) {
    return 'keyword';
  }
  if (/refund status|where is my money/i.test(text)) return 'sql_status';
  if (/what is|policy|how do i/i.test(text)) return 'faq';
  return 'hybrid';
}
