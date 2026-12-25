/** Picks starter (your code) or reference. Starter is the default. */
export const implName =
  process.argv.includes('--reference') || process.env.SAHAYAK_IMPL === 'reference'
    ? 'reference'
    : 'starter';

type From<K extends keyof Modules> = Promise<Modules[K]>;
type Modules = {
  compose: typeof import('../starter/compose.ts');
  agent: typeof import('../starter/agent.ts');
  'live-model': typeof import('../starter/live-model.ts');
  'pg-retriever': typeof import('../starter/pg-retriever.ts');
  'eval-runner': typeof import('../starter/eval-runner.ts');
  telemetry: typeof import('../starter/telemetry.ts');
  server: typeof import('../starter/server.ts');
};

export const load = <K extends keyof Modules>(name: K): From<K> =>
  import(`../${implName}/${name}.ts`) as From<K>;
