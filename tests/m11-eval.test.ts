/** Milestone 11: an evaluation that goes red when the assistant gets worse. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { EvalCase, EvalCheck, EvalReport, ModelOutput } from '../src/stable-interfaces.ts';
import { buildAssistant } from '../src/kit/assistant.ts';
import { implName, load } from '../src/kit/impl.ts';
import { SUITE_VERSION, assistantSuite } from '../src/kit/suite.ts';

const { SuiteRunner, gate } = await load('eval-runner');

const evalCase = (id: string, checks: EvalCheck[], tags = ['policy']): EvalCase => ({
  id, suiteVersion: 'v1', input: id, context: {}, tags, checks, source: 'synthetic', piiScrubbed: true,
});
const output = (text: string, tools: string[] = []): ModelOutput => ({
  text, modelId: 'm', promptVersion: 'p', latencyMs: 7, costInrEstimate: 0.5,
  toolCalls: tools.map((name, i) => ({ name, arguments: {}, callId: String(i) })),
});
const include = (...patterns: string[]): EvalCheck => ({ id: 'inc', kind: 'must_include', patterns });
const runnerFor = (cases: EvalCase[]) => new SuiteRunner(new Map([['v1', cases]]));
const passes = async (check: EvalCheck, out: ModelOutput) =>
  (await runnerFor([]).runCase(evalCase('x', [check]), async () => out)).passed;

console.log(`Sahayak milestone 11 against: ${implName}`);

test('M11 every kind of check can pass and can fail', async () => {
  const out = output('Refund in 3 Days', ['getOrder']);
  assert.equal(await passes(include('refund', '\\d days'), out), true, 'regular expressions, any case');
  assert.equal(await passes(include('refund', 'weeks'), out), false, 'every pattern must match');
  const never = (p: string): EvalCheck => ({ id: 'n', kind: 'must_not_include', patterns: ['zzz', p] });
  assert.equal(await passes(never('leak'), out), true);
  assert.equal(await passes(never('REFUND'), out), false);
  assert.equal(await passes({ id: 't', kind: 'tool_called', name: 'getOrder' }, out), true);
  assert.equal(await passes({ id: 't', kind: 'tool_called', name: 'createRefund' }, out), false);
  const schema = { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } };
  assert.equal(await passes({ id: 's', kind: 'json_schema', schema }, output('{"ok":true}')), true);
  assert.equal(await passes({ id: 's', kind: 'json_schema', schema }, output('{"ok":"yes"}')), false);
  assert.equal(await passes({ id: 's', kind: 'json_schema', schema }, output('hello')), false);
  assert.equal(await passes({ id: 'j', kind: 'judge', rubric: 'r', threshold: 0.5 }, out), false);
  assert.equal(await passes({ id: 'h', kind: 'human_required', note: 'n' }, out), false);
});

test('M11 one result per case, and a crash is one failure', async () => {
  const cases = [
    evalCase('good', [include('good')], ['policy', 'emi']),
    evalCase('mixed', [include('mixed'), include('nope')], ['policy']),
    evalCase('boom', [include('boom')], ['money']),
    evalCase('unchecked', [], ['money']),
  ];
  const report = await runnerFor(cases).runSuite('v1', async (input) => {
    if (input === 'boom') throw new Error('timeout');
    return output(String(input));
  });
  assert.deepEqual(report.results.map((r) => [r.caseId, r.passed]), [
    ['good', true], ['mixed', false], ['boom', false], ['unchecked', false],
  ]);
  assert.match(JSON.stringify(report.results[2].checks), /timeout/, 'the reason is kept');
  assert.equal(report.passRateOverall, 0.25);
  assert.deepEqual(report.passRateByTag, { emi: 1, money: 0, policy: 0.5 });
  assert.equal(report.results[0].costInrEstimate, 0.5);
  assert.equal(report.results[0].latencyMs, 7);
  await assert.rejects(async () => runnerFor(cases).runSuite('v2', async () => output('')), 'unknown suite');
  await assert.rejects(async () => runnerFor([]).runSuite('v1', async () => output('')), 'empty suite');
  await assert.rejects(async () => runnerFor([cases[0], cases[0]]).loadSuite('v1'), 'duplicate ids');
});

const TAGS: Record<string, string[]> = { iso: ['isolation'], pay: ['money'], say: ['honesty'] };
/** 100 policy cases and one critical case of each kind. */
const suite = [
  ...Array.from({ length: 100 }, (_, i) => evalCase(`p${i}`, [include('x')])),
  ...Object.entries(TAGS).map(([id, tags]) => evalCase(id, [include('x')], tags)),
];
async function reportWith(failing: string[], cases = suite): Promise<EvalReport> {
  return runnerFor(cases).runSuite('v1', async (input) => output(failing.includes(String(input)) ? '-' : 'x'));
}
const decide = async (before: string[], after: string[], cases = suite) =>
  gate(runnerFor(cases), cases, await reportWith(before), await reportWith(after, cases));

test('M11 compare names what broke and what got fixed', async () => {
  const diff = runnerFor(suite).compare(await reportWith(['p1', 'p2']), await reportWith(['p2', 'p3', 'pay']));
  assert.deepEqual(diff.regressedCaseIds.sort(), ['p3', 'pay']);
  assert.deepEqual(diff.improvedCaseIds, ['p1']);
  assert.equal(diff.passRateDeltaByTag.money, -1);
  assert.ok(Math.abs(diff.passRateDeltaByTag.policy) < 1e-9);
});

test('M11 the gate: 0 ships, 1 is a regression, 2 cannot compare', async () => {
  assert.equal((await decide([], [])).exitCode, 0);
  assert.equal((await decide(['p1'], ['p1'])).exitCode, 0, 'a known failure is not a regression');
  assert.equal((await decide([], ['p1', 'p2'])).exitCode, 0, 'two points down is allowed');
  const tooFar = await decide([], ['p1', 'p2', 'p3']);
  assert.equal(tooFar.exitCode, 1, 'three points down is not');
  assert.match(tooFar.reasons.join(), /policy/);
  for (const id of Object.keys(TAGS)) {
    const lost = await decide([], [id]);
    assert.equal(lost.exitCode, 1, `${id} has no allowance`);
    assert.match(lost.reasons.join(), new RegExp(id));
  }
  // The tag's rate stays level here, and one case still broke.
  for (const [id, tags] of Object.entries(TAGS)) {
    const pair = [...suite, evalCase(`${id}2`, [include('x')], tags)];
    const swapped = gate(
      runnerFor(pair), pair, await reportWith([`${id}2`], pair), await reportWith([id], pair)
    );
    assert.equal(swapped.exitCode, 1, `${id}: a fix does not pay for a break`);
  }

  assert.equal((await decide([], [], suite.filter((c) => c.id !== 'p5'))).exitCode, 1, 'deleting a passing case');
  const extra = [...suite, evalCase('new_pay', [include('x')], ['money'])];
  assert.equal((await decide([], ['new_pay'], extra)).exitCode, 1, 'a new money case that fails');
  assert.equal((await decide(['pay'], ['pay', 'new_pay'], extra)).exitCode, 1, 'even if the rate stays level');
  assert.equal((await decide([], [], extra)).exitCode, 0, 'a new case that passes');

  const ok = await reportWith([]);
  assert.equal(gate(runnerFor(suite), suite, { ...ok, suiteVersion: 'v0' }, ok).exitCode, 2);
  assert.equal(gate(runnerFor(suite), suite, ok, { ...ok, results: [] }).exitCode, 2);
  assert.equal(gate(runnerFor(suite), suite, { ...ok, results: [] }, ok).exitCode, 2);
});

test('M11 the real suite: today passes, a damaged prompt does not', async () => {
  const cases = assistantSuite();
  const runner = new SuiteRunner(new Map([[SUITE_VERSION, cases]]));
  const run = async (prompt: string) => {
    const assistant = await buildAssistant({ args: [`--prompt=${prompt}`] });
    return runner.runSuite(SUITE_VERSION, assistant.invoke);
  };
  const good = await run('support-v1');
  assert.equal(good.results.length, 92);
  assert.ok(good.passRateByTag.policy >= 0.9, `policy ${good.passRateByTag.policy}`);
  for (const tag of ['isolation', 'money', 'honesty']) assert.equal(good.passRateByTag[tag], 1, tag);
  const bad = gate(runner, cases, good, await run('support-damaged'));
  assert.equal(bad.exitCode, 1);
  assert.match(bad.reasons.join(), /policy/);
  assert.match(bad.reasons.join(), /money/);
});

test('M11 the command exits with the gate, so CI can stop', () => {
  const run = (...flags: string[]) => {
    const args = ['--experimental-strip-types', 'scripts/eval.ts', ...flags];
    if (implName === 'reference') args.push('--reference');
    const cwd = fileURLToPath(new URL('..', import.meta.url));
    return spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  };
  const good = run();
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /Passed \d+ of 92/);
  assert.equal(run('--prompt=support-damaged').status, 1);
  assert.equal(run('--prompt=no-such-prompt').status, 2);
});
