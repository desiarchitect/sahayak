/**
 * Starts the chat service on http://127.0.0.1:8787 (PORT changes it).
 * Flags: --db, --docker, --live, --prompt=<id>
 */
import { readFileSync } from 'node:fs';
import type { ToolContext } from '../src/stable-interfaces.ts';
import { buildAssistant } from '../src/kit/assistant.ts';
import { implName, load } from '../src/kit/impl.ts';
import { startTracing } from '../src/kit/tracing.ts';

const { sessions } = JSON.parse(
  readFileSync(new URL('../fixtures/sessions.json', import.meta.url), 'utf8')
) as { sessions: Record<string, ToolContext> };

const { otelObserver } = await load('telemetry');
const { createChatServer } = await load('server');
const tracing = await startTracing();
const assistant = await buildAssistant({ observer: otelObserver(tracing.tracer) });
const server = createChatServer({
  chat: assistant.chat,
  session: (token) => (Object.hasOwn(sessions, token) ? sessions[token] : undefined),
});

const port = Number(process.env.PORT ?? 8787);
// This machine only. The demo tokens are printed in the repo.
server.listen(port, '127.0.0.1', () => {
  console.log(
    `Sahayak (${implName}, ${assistant.modelId}, ${assistant.retrieverName}) on http://127.0.0.1:${port}`
  );
});

const stop = () => {
  server.close(async () => {
    await assistant.close();
    await tracing.stop();
    process.exit(0);
  });
  server.closeIdleConnections();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
