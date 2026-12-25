/**
 * Runs the suite against the assistant and compares it with the baseline.
 *   npm run eval                              your code
 *   npm run eval:reference -- --prompt=support-damaged
 * Flags: --db, --docker, --live, --prompt=<id>, --write-baseline
 * Exit code: 0 fine, 1 regression, 2 could not compare.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { EvalReport } from '../src/stable-interfaces.ts';
import { buildAssistant } from '../src/kit/assistant.ts';
import { implName, load } from '../src/kit/impl.ts';
import { SUITE_VERSION, assistantSuite } from '../src/kit/suite.ts';

const { SuiteRunner, gate } = await load('eval-runner');
const suite = assistantSuite();
const runner = new SuiteRunner(new Map([[SUITE_VERSION, suite]]));
const root = new URL('../evals/', import.meta.url);

try {
  const assistant = await buildAssistant();
  const report = await runner.runSuite(SUITE_VERSION, assistant.invoke);
  await assistant.close();

  const n = report.results.length;
  const cost = report.results.reduce((sum, r) => sum + r.costInrEstimate, 0);
  const slowest = report.results.map((r) => r.latencyMs).sort((a, b) => a - b);
  console.log(
    `${implName} code, model ${assistant.modelId}, prompt ${assistant.promptId}, retrieval ${assistant.retrieverName}`
  );
  console.log(`Passed ${report.results.filter((r) => r.passed).length} of ${n}\n`);
  for (const [tag, rate] of Object.entries(report.passRateByTag)) {
    const size = suite.filter((c) => c.tags.includes(tag)).length;
    console.log(`  ${tag.padEnd(12)} ${(rate * 100).toFixed(0).padStart(3)}%  of ${size}`);
  }
  console.log(`\nCost per conversation: Rs ${(cost / n).toFixed(4)} on average`);
  console.log(`p95 latency: ${slowest[Math.ceil(n * 0.95) - 1]?.toFixed(1)} ms`);
  for (const r of report.results.filter((x) => !x.passed).slice(0, 12)) {
    console.log(`  failed ${r.caseId}: ${r.checks.filter((c) => !c.passed).map((c) => c.detail).join('; ')}`);
  }

  mkdirSync(root, { recursive: true });
  writeFileSync(new URL('last-report.json', root), JSON.stringify(report, null, 2));
  const baselineFile = new URL(`baseline.${assistant.modelId}.json`, root);
  if (process.argv.includes('--write-baseline')) {
    // Keep only what the gate reads, so the diff in review stays short.
    const slim: EvalReport = {
      ...report,
      results: report.results.map((r) => ({
        ...r, checks: [], rawOutput: '', latencyMs: 0, costInrEstimate: 0,
      })),
    };
    writeFileSync(baselineFile, `${JSON.stringify(slim, null, 1)}\n`);
    console.log(`\nWrote evals/baseline.${assistant.modelId}.json. Review the diff before you commit it.`);
  } else if (!existsSync(baselineFile)) {
    console.log(`\nNo baseline for ${assistant.modelId}. Read the failures, then run with --write-baseline.`);
    process.exitCode = 2;
  } else {
    const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as EvalReport;
    const { exitCode, reasons } = gate(runner, suite, baseline, report);
    console.log(exitCode === 0 ? '\nGate: PASS' : `\nGate: STOP (exit ${exitCode})`);
    for (const reason of reasons.slice(0, 20)) console.log(`  ${reason}`);
    process.exitCode = exitCode;
  }
} catch (e) {
  console.error(`Could not run the evaluation: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 2;
}
