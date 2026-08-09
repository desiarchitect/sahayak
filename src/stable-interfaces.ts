/**
 * Frozen contracts for the AI Systems path and the Sahayak capstone.
 * Lessons and starter kits must stay compatible with these shapes.
 * Implementations are illustrative; method names may map to SDKs.
 */

export type JsonSchema = Record<string, unknown>;

export type StructuredResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; rawOutput: string; attempts: number };

/** Phase 1 — structured generation behind any provider. */
export interface ModelClient {
  generateStructured<T>(
    prompt: string,
    schema: JsonSchema,
    options?: { maxRetries?: number; modelId?: string }
  ): Promise<StructuredResult<T>>;
}

export type RetrieveQuery = {
  text: string;
  tenantId: string;
  topK: number;
  filters?: Record<string, string | number | boolean>;
};

export type RetrievedChunk = {
  id: string;
  text: string;
  score: number;
  source: string;
  metadata: Record<string, unknown>;
};

/** Phase 2 — hybrid or single-backend retrieval. */
export interface Retriever {
  retrieve(query: RetrieveQuery): Promise<RetrievedChunk[]>;
}

export type ToolCall = {
  name: string;
  arguments: Record<string, unknown>;
  callId: string;
};

export type ToolResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; retryable: boolean };

export type ToolContext = {
  userId: string;
  tenantId: string;
  roles: string[];
  /** Never wider than the user the agent acts for. */
  authToken?: string;
};

/** Phase 3 — model proposes, code executes with least privilege. */
export interface ToolExecutor {
  execute(call: ToolCall, ctx: ToolContext): Promise<ToolResult>;
  listAllowedTools(ctx: ToolContext): string[];
}

export type EvalCheck =
  | { id: string; kind: 'must_include'; patterns: string[] }
  | { id: string; kind: 'must_not_include'; patterns: string[] }
  | { id: string; kind: 'json_schema'; schema: JsonSchema }
  | { id: string; kind: 'tool_called'; name: string }
  | { id: string; kind: 'judge'; rubric: string; threshold: number }
  | { id: string; kind: 'human_required'; note: string };

export type EvalCase = {
  id: string;
  suiteVersion: string;
  input: string | { role: string; content: string }[];
  context: Record<string, unknown>;
  tags: string[];
  checks: EvalCheck[];
  goldenAnswer?: string;
  source: 'production' | 'synthetic' | 'support_ticket';
  piiScrubbed: boolean;
};

export type CheckResult = {
  checkId: string;
  passed: boolean;
  detail: string;
  score?: number;
};

export type EvalResult = {
  caseId: string;
  passed: boolean;
  checks: CheckResult[];
  rawOutput: string;
  latencyMs: number;
  costInrEstimate: number;
  modelId: string;
  promptVersion: string;
};

export type EvalReport = {
  suiteVersion: string;
  runId: string;
  startedAt: string;
  results: EvalResult[];
  passRateOverall: number;
  passRateByTag: Record<string, number>;
};

export type ModelOutput = {
  text: string;
  modelId: string;
  promptVersion: string;
  latencyMs: number;
  costInrEstimate: number;
  toolCalls?: ToolCall[];
};

/** Phase 4 — run real production path against a pinned suite. */
export interface EvaluationRunner {
  loadSuite(suiteVersion: string): Promise<EvalCase[]>;
  runCase(
    c: EvalCase,
    invoke: (input: EvalCase['input'], context: EvalCase['context']) => Promise<ModelOutput>
  ): Promise<EvalResult>;
  runSuite(
    suiteVersion: string,
    invoke: (input: EvalCase['input'], context: EvalCase['context']) => Promise<ModelOutput>
  ): Promise<EvalReport>;
  compare(before: EvalReport, after: EvalReport): {
    regressedCaseIds: string[];
    improvedCaseIds: string[];
    passRateDeltaByTag: Record<string, number>;
  };
}

export type ValidationResult =
  | { status: 'accept'; value: unknown }
  | { status: 'repair'; value: unknown; notes: string[] }
  | { status: 'refuse'; reason: string };

/** Phase 4 — model drafts, code verifies. */
export interface OutputValidator {
  validate(raw: unknown, schema: JsonSchema, businessRules?: string[]): ValidationResult;
}

export type CacheLookup = {
  keyParts: Record<string, string>;
  questionClass: 'universal' | 'personalised';
  tenantId?: string;
  userId?: string;
};

/** Phase 5 — never cross personalised answers across users. */
export interface CacheStrategy {
  get(lookup: CacheLookup): Promise<string | null>;
  set(lookup: CacheLookup, value: string, ttlSeconds: number): Promise<void>;
}

export type RoutingRequest = {
  requiredCapability: string;
  costSensitive: boolean;
  tenantId?: string;
};

export type RoutingDecision = {
  providerId: string;
  modelId: string;
  reason: string;
};

export type CallOutcome = {
  success: boolean;
  latencyMs: number;
  errorType?: string;
};

/** Phase 5 — multi-provider health routing. */
export interface ModelRouter {
  route(request: RoutingRequest): Promise<RoutingDecision>;
  reportOutcome(providerId: string, outcome: CallOutcome): void;
}

/** Phase 5 — prompts as deployable versions. */
export interface PromptVersion {
  id: string;
  body: string;
  modelId: string;
  createdAt: string;
}

export interface PromptVersionStore {
  get(id: string): Promise<PromptVersion | null>;
  getActive(featureKey: string): Promise<PromptVersion>;
  publish(featureKey: string, version: PromptVersion): Promise<void>;
  rollback(featureKey: string, toVersionId: string): Promise<void>;
}
