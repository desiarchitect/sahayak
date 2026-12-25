/**
 * Milestone 12, part 2: one chat endpoint over plain node:http.
 *
 * TODO:
 * - GET /healthz answers 200. POST /chat takes { "message": "..." }. Any other
 *   path is 404, any other method on /chat is 405.
 * - The tenant, user and roles come from deps.session(token), where the token is
 *   `Authorization: Bearer <token>`. No session is 401. Ignore a tenantId in the body.
 * - Body over MAX_BODY_BYTES is 413. Broken JSON, or a message that is not text, is
 *   empty or is longer than MAX_MESSAGE_CHARS, is 400.
 * - Answer 200 with a ChatResponse (src/kit/chat-contract.ts).
 * - An unexpected error is 500 with { error, conversationId } and nothing internal.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { ServerDeps } from '../kit/chat-contract.ts';

export function createChatServer(_deps: ServerDeps): Server {
  return createServer((_req, res) => {
    res.writeHead(501).end('{"error":"todo"}');
  });
}
