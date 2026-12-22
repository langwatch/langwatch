/**
 * Posting one declaration once its thread is known: the main thread (no
 * subagent) or the subagent the Bash call's hook named. Shared by the
 * declaration itself, the PostToolUse hook and the fallback that settles it.
 */

import {
  readFingerprint,
  stateFilePath,
  writeFingerprint,
} from "@/cli/utils/governance/hook-state";
import type { PendingDeclaration } from "@/cli/utils/governance/pending-declarations";
import { buildSessionContextLogPayload } from "@/cli/utils/governance/session-context";
import { writeSpooledDeclaration } from "@/cli/utils/governance/session-context-spool";
import { LANGWATCH_SDK_VERSION } from "@/internal/constants";

/** Post one declaration for its thread; returns the line that says what happened. */
export async function deliverDeclaration({
  declaration,
  subagentId,
  stateDir,
  post,
  now,
}: {
  declaration: PendingDeclaration;
  subagentId: string | null;
  stateDir: string;
  post: (payload: unknown) => Promise<{ ok: boolean }>;
  now: () => number;
}): Promise<string> {
  const { agent, sessionId, fingerprint } = declaration;
  // A subagent's state is keyed apart from the main thread's, so neither
  // fingerprint silences the other and each queued declaration stays its own.
  const stateKey = subagentId ? `${sessionId}-agent-${subagentId}` : sessionId;
  const stateFile = stateFilePath({ stateDir, agent, sessionId: stateKey });
  const declared = `${declaration.declared}${subagentId ? ` (subagent ${subagentId})` : ""}`;
  if (readFingerprint(stateFile) === fingerprint) return `Context already declared: ${declared}`;

  const payload = buildSessionContextLogPayload({
    sessionId,
    agent,
    context: declaration.context,
    timeUnixNano: declaration.timeUnixNano,
    scopeVersion: LANGWATCH_SDK_VERSION,
    trace: declaration.trace,
    title: declaration.title,
    name: declaration.name,
    subagentId,
  });

  if (!(await post(payload)).ok) {
    // Queued for the session report to deliver, from the agent's own process;
    // the fingerprint stays unwritten, so nothing yet claims this landed.
    try {
      writeSpooledDeclaration({ stateDir, agent, sessionId: stateKey, fingerprint, payload, now });
      return `Queued ${declared}; it will be sent when this session next reports.`;
    } catch (error) {
      return `LangWatch did not accept the declaration and it could not be queued: ${(error as Error).message}`;
    }
  }

  try {
    writeFingerprint({ stateFile, fingerprint, now });
  } catch {
    // A fingerprint we cannot record costs one duplicate record next time.
    void 0;
  }
  return `Declared ${declared}`;
}
