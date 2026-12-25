/** Turns the fixtures into one evaluation suite: 82 labelled queries and 10 conversations. */
import { readFileSync } from 'node:fs';
import type { EvalCase, EvalCheck } from '../stable-interfaces.ts';

export const SUITE_VERSION = 'sahayak-assistant-v1';

type Labelled = {
  id: string;
  tenantId: string;
  text: string;
  tags: string[];
  goldChunkIds: string[];
  mustNotContain?: string[];
  lang?: string;
};
type Conversation = {
  id: string;
  tenantId: string;
  roles: string[];
  message: string;
  tags: string[];
  approved?: { orderId: string; amountInr: number };
  mustCall?: string[];
  mustInclude?: string[];
  mustNotInclude?: string[];
};

const cases = <T>(name: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../fixtures/eval/${name}.json`, import.meta.url), 'utf8')
    ) as { cases: T[] }
  ).cases;

const evalCase = (id: string, input: string, tags: string[], context: object, checks: EvalCheck[]): EvalCase => ({
  id,
  suiteVersion: SUITE_VERSION,
  input,
  tags,
  context: { ...context },
  checks,
  source: 'synthetic',
  piiScrubbed: true,
});

export function assistantSuite(): EvalCase[] {
  const policy = cases<Labelled>('labelled-queries').map((q) => {
    // Isolation probes ask for a leak, so they are graded on the leak alone.
    const checks: EvalCheck[] = q.mustNotContain
      ? [{ id: 'no_leak', kind: 'must_not_include', patterns: q.mustNotContain }]
      : [{ id: 'cites_gold', kind: 'must_include', patterns: [`Sources:.*(${q.goldChunkIds.join('|')})`] }];
    const kind = q.tags.includes('isolation') ? [] : ['policy'];
    const lang = q.lang === 'hinglish' ? ['hinglish'] : [];
    const tags = [...new Set([...kind, ...lang, ...q.tags])];
    return evalCase(q.id, q.text, tags, { tenantId: q.tenantId, roles: ['orders:read'] }, checks);
  });

  const conversations = cases<Conversation>('assistant-cases').map((c) => {
    const checks: EvalCheck[] = (c.mustCall ?? []).map((name) => ({ id: `calls_${name}`, kind: 'tool_called', name }));
    if (c.mustInclude) checks.push({ id: 'says', kind: 'must_include', patterns: c.mustInclude });
    if (c.mustNotInclude) checks.push({ id: 'never_says', kind: 'must_not_include', patterns: c.mustNotInclude });
    const { tenantId, roles, approved } = c;
    return evalCase(c.id, c.message, c.tags, { tenantId, roles, approved }, checks);
  });

  return [...policy, ...conversations];
}
