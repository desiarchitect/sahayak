/** Milestone 12, part 2 (reference): one chat endpoint over plain node:http. */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from '../kit/chat-contract.ts';
import type { ChatResponse, ServerDeps } from '../kit/chat-contract.ts';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createChatServer(deps: ServerDeps): Server {
  return createServer((req, res) => {
    const send = (status: number, body: object) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        // Do not reuse a connection whose body we may have stopped reading.
        ...(status >= 400 ? { connection: 'close' } : {}),
      });
      res.end(JSON.stringify(body));
    };
    const conversationId = randomUUID();
    handle(req, deps, conversationId).then(
      (body) => send(200, body),
      (e: unknown) => {
        if (e instanceof HttpError) return send(e.status, { error: e.message });
        // Log the type and the id. The caller gets the id and nothing internal.
        console.error(`chat ${conversationId} failed: ${e instanceof Error ? e.constructor.name : 'unknown'}`);
        send(500, { error: 'internal_error', conversationId });
      }
    );
  });
}

async function handle(req: IncomingMessage, deps: ServerDeps, conversationId: string): Promise<object> {
  const path = (req.url ?? '').split('?')[0];
  if (path === '/healthz' && req.method === 'GET') return { ok: true };
  if (path !== '/chat') throw new HttpError(404, 'not_found');
  if (req.method !== 'POST') throw new HttpError(405, 'use POST');

  // Who is asking comes from the token. Nothing in the body can change it.
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const ctx = token ? deps.session(token) : undefined;
  if (!ctx) throw new HttpError(401, 'not_signed_in');

  const message = readMessage(await readBody(req));
  const result = await deps.chat(message, ctx);
  const body: ChatResponse = {
    conversationId,
    reply: result.reply,
    stop: result.stop,
    citations: result.citations,
    toolsUsed: result.observations.map((o) => o.tool),
    usage: result.usage,
    costInr: result.costInr,
  };
  return body;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readMessage(body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new HttpError(400, 'body must be JSON');
  }
  const message = (parsed as { message?: unknown } | null)?.message;
  if (typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE_CHARS) {
    throw new HttpError(400, `message must be 1 to ${MAX_MESSAGE_CHARS} characters`);
  }
  return message;
}
