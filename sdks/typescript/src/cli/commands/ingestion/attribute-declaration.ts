/**
 * One custom-attribute declaration for one session, skipped when unchanged.
 * Shared by the prompt hook and `langwatch ingest attributes`.
 * Spec: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import {
  readFingerprint,
  stateFilePath,
  writeFingerprint,
} from "@/cli/utils/governance/hook-state";
import {
  type SessionAttributes,
  serializeSessionAttributes,
} from "@/cli/utils/governance/session-attributes";
import {
  buildSessionContextLogPayload,
  type OtlpLogsPayload,
  parseTraceparent,
} from "@/cli/utils/governance/session-context";
import { LANGWATCH_SDK_VERSION } from "@/internal/constants";

/** Where the last declared set of a session is kept, beside its context fingerprint. */
export function attributesStateFile({
  stateDir,
  agent,
  sessionId,
}: {
  stateDir: string;
  agent: string;
  sessionId: string;
}): string {
  return stateFilePath({ stateDir, agent: `${agent}.attributes`, sessionId });
}

export type DeclarationOutcome = "posted" | "unchanged" | "failed";

/**
 * Post `attributes` as the set in effect for `sessionId` from `atMs` on.
 * Skipped when it equals the set this machine last declared for the session.
 */
export async function declareSessionAttributes({
  sessionId,
  agent,
  attributes,
  atMs,
  env,
  stateDir,
  now,
  post,
}: {
  sessionId: string;
  agent: string;
  attributes: SessionAttributes;
  /** When the set starts to apply: the moment the turn began, not when the post went out. */
  atMs: number;
  env: NodeJS.ProcessEnv;
  stateDir: string;
  now: () => number;
  post: (payload: OtlpLogsPayload) => Promise<{ ok: boolean }>;
}): Promise<DeclarationOutcome> {
  const fingerprint = serializeSessionAttributes(attributes);
  const stateFile = attributesStateFile({ stateDir, agent, sessionId });
  const last = readFingerprint(stateFile);
  // A session that never declared anything has nothing to clear.
  if (last === fingerprint || (last === null && fingerprint === "{}")) return "unchanged";

  const payload = buildSessionContextLogPayload({
    sessionId,
    agent,
    context: {},
    timeUnixNano: `${Math.round(atMs)}000000`,
    scopeVersion: LANGWATCH_SDK_VERSION,
    trace: parseTraceparent(env.TRACEPARENT),
    attributes,
  });
  const posted = await post(payload);
  if (!posted.ok) return "failed";
  try {
    writeFingerprint({ stateFile, fingerprint, now });
  } catch {
    // An unrecorded set costs one repeated post next turn.
    void 0;
  }
  return "posted";
}
