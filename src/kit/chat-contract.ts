/** What the chat endpoint takes in and gives back. */
import type { ToolContext } from '../stable-interfaces.ts';
import type { ConversationResult } from './agent-contract.ts';

export type ServerDeps = {
  chat(message: string, ctx: ToolContext): Promise<ConversationResult>;
  /** Looks a bearer token up. Undefined means not signed in. */
  session(token: string): ToolContext | undefined;
};

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_MESSAGE_CHARS = 2000;

/** Tool results stay inside. The caller gets the reply and the numbers. */
export type ChatResponse = {
  conversationId: string;
  reply: string;
  stop: ConversationResult['stop'];
  citations: string[];
  toolsUsed: string[];
  usage: ConversationResult['usage'];
  costInr: number;
};
