/**
 * One custom-attribute declaration, posted every time: the server keeps them by
 * time. Shared by the prompt hook and `langwatch ingest attributes`.
 * Spec: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import type { SessionAttributes } from "@/cli/utils/governance/session-attributes";
import {
  buildSessionContextLogPayload,
  type OtlpLogsPayload,
  parseTraceparent,
} from "@/cli/utils/governance/session-context";
import { LANGWATCH_SDK_VERSION } from "@/internal/constants";

/** Post `attributes` as the set in effect for `sessionId` from `atMs` on. */
export async function declareSessionAttributes({
  sessionId,
  agent,
  attributes,
  atMs,
  fromPrompt = false,
  env,
  post,
}: {
  sessionId: string;
  agent: string;
  attributes: SessionAttributes;
  /** When the set starts to apply: the moment the turn began, not when the post went out. */
  atMs: number;
  /** Declared by the prompt hook: the server starts it at the turn's prompt. */
  fromPrompt?: boolean;
  env: NodeJS.ProcessEnv;
  post: (payload: OtlpLogsPayload) => Promise<{ ok: boolean }>;
}): Promise<boolean> {
  const posted = await post(
    buildSessionContextLogPayload({
      sessionId,
      agent,
      context: {},
      timeUnixNano: `${Math.round(atMs)}000000`,
      scopeVersion: LANGWATCH_SDK_VERSION,
      trace: parseTraceparent(env.TRACEPARENT),
      attributes,
      attributesFromPrompt: fromPrompt,
    }),
  );
  return posted.ok;
}
