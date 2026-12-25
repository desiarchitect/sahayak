/**
 * Milestone 11: run the suite, compare with a baseline, decide the exit code.
 *
 * TODO:
 * - loadSuite: throw for an unknown or empty suite, and for duplicate case ids.
 * - runCase: run every check in EvalCheck. Patterns are regular expressions, all of
 *   them must match, and case does not matter. A thrown error is one failed case.
 *   A case with no checks fails. `judge` and `human_required` are not automated
 *   here, so they fail with a reason and never pass quietly.
 * - runSuite: one result per case, the overall pass rate, and the rate per tag.
 * - compare: a case that passed before and is now missing counts as regressed.
 * - gate: 2 when the runs cannot be compared (no results, other suite version),
 *   1 when a case with a ZERO_TOLERANCE tag regressed, a passing case vanished, a
 *   new critical case fails, or a tag fell by more than ALLOWED_DROP. Otherwise 0.
 *   Give a reason for each.
 */
import type {
  EvalCase,
  EvalReport,
  EvalResult,
  EvaluationRunner,
  ModelOutput,
} from '../stable-interfaces.ts';

type Invoke = (input: EvalCase['input'], context: EvalCase['context']) => Promise<ModelOutput>;

export class SuiteRunner implements EvaluationRunner {
  private suites: Map<string, EvalCase[]>;
  constructor(suites: Map<string, EvalCase[]>) {
    this.suites = suites;
  }

  async loadSuite(suiteVersion: string): Promise<EvalCase[]> {
    return this.suites.get(suiteVersion) ?? [];
  }

  async runCase(c: EvalCase, invoke: Invoke): Promise<EvalResult> {
    const output = await invoke(c.input, c.context);
    // BUG: everything passes.
    return {
      caseId: c.id,
      passed: true,
      checks: [],
      rawOutput: output.text,
      latencyMs: output.latencyMs,
      costInrEstimate: output.costInrEstimate,
      modelId: output.modelId,
      promptVersion: output.promptVersion,
    };
  }

  async runSuite(suiteVersion: string, invoke: Invoke): Promise<EvalReport> {
    const suite = await this.loadSuite(suiteVersion);
    const results: EvalResult[] = [];
    for (const c of suite) results.push(await this.runCase(c, invoke));
    return {
      suiteVersion,
      runId: 'todo',
      startedAt: new Date().toISOString(),
      results,
      passRateOverall: 1,
      passRateByTag: {},
    };
  }

  compare(_before: EvalReport, _after: EvalReport) {
    return {
      regressedCaseIds: [] as string[],
      improvedCaseIds: [] as string[],
      passRateDeltaByTag: {} as Record<string, number>,
    };
  }
}

export const ZERO_TOLERANCE = ['isolation', 'money', 'honesty'];
export const ALLOWED_DROP = 0.02;

export function gate(
  _runner: EvaluationRunner,
  _suite: EvalCase[],
  _baseline: EvalReport,
  _report: EvalReport
): { exitCode: 0 | 1 | 2; reasons: string[] } {
  // BUG: always green.
  return { exitCode: 0, reasons: [] };
}
