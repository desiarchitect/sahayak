/** Milestone 11 (reference): run the suite, compare with a baseline, decide the exit code. */
import type {
  CheckResult,
  EvalCase,
  EvalCheck,
  EvalReport,
  EvalResult,
  EvaluationRunner,
  ModelOutput,
} from '../stable-interfaces.ts';
import { schemaProblems } from '../kit/model.ts';

type Invoke = (input: EvalCase['input'], context: EvalCase['context']) => Promise<ModelOutput>;

const share = (results: EvalResult[]) =>
  results.length === 0 ? 0 : results.filter((r) => r.passed).length / results.length;

export class SuiteRunner implements EvaluationRunner {
  private suites: Map<string, EvalCase[]>;
  constructor(suites: Map<string, EvalCase[]>) {
    this.suites = suites;
  }

  async loadSuite(suiteVersion: string): Promise<EvalCase[]> {
    const suite = this.suites.get(suiteVersion);
    if (!suite?.length) throw new Error(`No cases for suite ${suiteVersion}`);
    if (new Set(suite.map((c) => c.id)).size !== suite.length) {
      throw new Error(`Suite ${suiteVersion} has duplicate case ids`);
    }
    return suite;
  }

  async runCase(c: EvalCase, invoke: Invoke): Promise<EvalResult> {
    let output: ModelOutput;
    try {
      output = await invoke(c.input, c.context);
    } catch (e) {
      // One broken case is one failure, not the end of the run.
      const detail = e instanceof Error ? e.message : String(e);
      return {
        caseId: c.id,
        passed: false,
        checks: [{ checkId: 'invoke', passed: false, detail }],
        rawOutput: '',
        latencyMs: 0,
        costInrEstimate: 0,
        modelId: 'unknown',
        promptVersion: 'unknown',
      };
    }
    const checks = c.checks.map((check) => runCheck(check, output));
    return {
      caseId: c.id,
      // A case with no checks proves nothing, so it does not pass.
      passed: checks.length > 0 && checks.every((r) => r.passed),
      checks,
      rawOutput: output.text,
      latencyMs: output.latencyMs,
      costInrEstimate: output.costInrEstimate,
      modelId: output.modelId,
      promptVersion: output.promptVersion,
    };
  }

  async runSuite(suiteVersion: string, invoke: Invoke): Promise<EvalReport> {
    const suite = await this.loadSuite(suiteVersion);
    const startedAt = new Date().toISOString();
    const results: EvalResult[] = [];
    for (const c of suite) results.push(await this.runCase(c, invoke));
    const tags = [...new Set(suite.flatMap((c) => c.tags))].sort();
    return {
      suiteVersion,
      runId: crypto.randomUUID(),
      startedAt,
      results,
      passRateOverall: share(results),
      passRateByTag: Object.fromEntries(
        tags.map((tag) => [tag, share(results.filter((_, i) => suite[i].tags.includes(tag)))])
      ),
    };
  }

  compare(before: EvalReport, after: EvalReport) {
    const was = new Map(before.results.map((r) => [r.caseId, r.passed]));
    const is = new Map(after.results.map((r) => [r.caseId, r.passed]));
    const tags = new Set([...Object.keys(before.passRateByTag), ...Object.keys(after.passRateByTag)]);
    return {
      // A case that passed and is now gone counts too. Deleting a test is not a fix.
      regressedCaseIds: [...was].filter(([id, ok]) => ok && !is.get(id)).map(([id]) => id),
      improvedCaseIds: [...is].filter(([id, ok]) => ok && was.get(id) === false).map(([id]) => id),
      passRateDeltaByTag: Object.fromEntries(
        [...tags].map((t) => [t, (after.passRateByTag[t] ?? 0) - (before.passRateByTag[t] ?? 0)])
      ),
    };
  }
}

function runCheck(check: EvalCheck, output: ModelOutput): CheckResult {
  const done = (passed: boolean, detail: string): CheckResult => ({ checkId: check.id, passed, detail });
  switch (check.kind) {
    case 'must_include': {
      const missing = check.patterns.filter((p) => !new RegExp(p, 'i').test(output.text));
      return done(missing.length === 0, missing.length ? `missing ${missing.join(' and ')}` : 'ok');
    }
    case 'must_not_include': {
      const found = check.patterns.filter((p) => new RegExp(p, 'i').test(output.text));
      return done(found.length === 0, found.length ? `found ${found.join(' and ')}` : 'ok');
    }
    case 'tool_called': {
      const called = (output.toolCalls ?? []).some((t) => t.name === check.name);
      return done(called, called ? 'ok' : `${check.name} was not called`);
    }
    case 'json_schema': {
      try {
        const problems = schemaProblems(check.schema, JSON.parse(output.text));
        return done(problems.length === 0, problems.join('; ') || 'ok');
      } catch {
        return done(false, 'not JSON');
      }
    }
    default:
      // No judge and no reviewer here. Say so, and never count it as a pass.
      return done(false, `${check.kind} is not automated in this runner`);
  }
}

/** One lost case in any of these stops the release. */
export const ZERO_TOLERANCE = ['isolation', 'money', 'honesty'];
/** Elsewhere a tag may drop by this much before the gate closes. */
export const ALLOWED_DROP = 0.02;

/**
 * 0: safe to ship. 1: a regression. 2: the two runs cannot be compared, which
 * must stop CI as well, but it is not the author's prompt that is at fault.
 */
export function gate(
  runner: EvaluationRunner,
  suite: EvalCase[],
  baseline: EvalReport,
  report: EvalReport
): { exitCode: 0 | 1 | 2; reasons: string[] } {
  if (baseline.results.length === 0 || report.results.length === 0) {
    return { exitCode: 2, reasons: ['one of the reports has no results'] };
  }
  if (baseline.suiteVersion !== report.suiteVersion) {
    return {
      exitCode: 2,
      reasons: [`baseline is for ${baseline.suiteVersion}, this run is ${report.suiteVersion}`],
    };
  }
  const { regressedCaseIds, passRateDeltaByTag } = runner.compare(baseline, report);
  const tagsOf = new Map(suite.map((c) => [c.id, c.tags]));
  const reasons: string[] = [];
  for (const id of regressedCaseIds) {
    const tags = tagsOf.get(id);
    if (!tags) reasons.push(`${id}: passed before and is no longer in the suite`);
    else if (tags.some((t) => ZERO_TOLERANCE.includes(t))) reasons.push(`${id}: ${tags.join(', ')}`);
  }
  // A new critical case that fails has no baseline to regress from.
  const known = new Set(baseline.results.map((r) => r.caseId));
  for (const r of report.results) {
    const critical = tagsOf.get(r.caseId)?.some((t) => ZERO_TOLERANCE.includes(t));
    if (!r.passed && critical && !known.has(r.caseId)) reasons.push(`${r.caseId}: new and failing`);
  }
  for (const [tag, delta] of Object.entries(passRateDeltaByTag)) {
    // The tiny margin absorbs floating point, so exactly 2 points down still passes.
    if (delta < -ALLOWED_DROP - 1e-9) reasons.push(`${tag}: down ${(-delta * 100).toFixed(1)} points`);
  }
  return { exitCode: reasons.length ? 1 : 0, reasons };
}
