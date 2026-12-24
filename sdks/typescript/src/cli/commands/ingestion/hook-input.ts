/**
 * Hook payload: drain stdin bounded by deadline and byte cap.
 * Spec: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */

import type { Readable } from "node:stream";

import { z } from "zod";

/** How long stdin has to deliver the payload before we act on what arrived. */
const STDIN_TIMEOUT_MS = 2_000;

/**
 * The most stdin may hand over. A hook payload is three short strings, so
 * anything past this is not one, and buffering it would be work done on behalf
 * of whatever is writing rather than on behalf of the session.
 */
const STDIN_MAX_BYTES = 64 * 1024;

/**
 * A field the payload may omit, may send as something other than a string, or
 * may leave blank. All three read the same way, absent, so nothing downstream
 * has to tell them apart.
 */
const reportedText = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => value.length > 0)
  .optional()
  .catch(undefined);

/**
 * The payload as a seam writes it. Untrusted end to end: it arrives on a pipe
 * any process on the machine may be holding, so every field is validated
 * rather than asserted, and the schema is the only description of the shape.
 */
const hookInputSchema = z
  .object({
    session_id: reportedText,
    // The Copilot CLI spells it this way; VS Code Copilot Chat, Claude Code
    // and codex spell it `session_id`. No seam sends both, so when one ever
    // does, `session_id` wins as the spelling every other seam agrees on.
    sessionId: reportedText,
    cwd: reportedText,
    hook_event_name: reportedText,
    // Claude's SessionStart payload carries the session's current title when
    // one is set (`--name` at launch, `/rename` before a resume). pi's seam
    // sends its `/name` on every run start. Absent elsewhere.
    session_title: reportedText,
    // Grok's SubagentStart, which fires in the parent: the child's own session id.
    subagentId: reportedText,
    // Claude's own transcript of the session, on every hook it runs.
    transcript_path: reportedText,
    // Claude Code's subagent id, on a hook fired from inside a subagent.
    agent_id: reportedText,
    // The tool call a PostToolUse(Failure) hook fires for; only a Bash command is read.
    tool_input: z
      .object({ command: z.string().optional().catch(undefined) })
      .optional()
      .catch(undefined),
    // What that Bash call printed: the refs of the declarations it made.
    tool_response: z
      .object({ stdout: z.string().optional().catch(undefined) })
      .optional()
      .catch(undefined),
    // PostToolUseFailure's account of a call that failed: its exit code, then what it printed.
    error: reportedText,
    // How long that call ran, so a ref is taken only by the call it was declared in.
    duration_ms: z.number().nonnegative().optional().catch(undefined),
  })
  .transform(
    (
      payload,
    ): {
      sessionId?: string;
      cwd?: string;
      hookEventName?: string;
      sessionTitle?: string;
      subagentId?: string;
      transcriptPath?: string;
      agentId?: string;
      toolCommand?: string;
      toolOutput?: string;
      toolDurationMs?: number;
    } => ({
      sessionId: payload.session_id ?? payload.sessionId,
      cwd: payload.cwd,
      hookEventName: payload.hook_event_name,
      sessionTitle: payload.session_title,
      subagentId: payload.subagentId,
      transcriptPath: payload.transcript_path,
      agentId: payload.agent_id,
      toolCommand: payload.tool_input?.command,
      toolOutput: payload.tool_response?.stdout ?? payload.error,
      toolDurationMs: payload.duration_ms,
    }),
  );

/** The facts a seam reports, each absent until proven otherwise. */
export type HookInput = z.infer<typeof hookInputSchema>;

/** Drain stdin bounded by deadline and byte cap; terminal reads as empty. */
export async function readStdin({
  stream = process.stdin,
  timeoutMs = STDIN_TIMEOUT_MS,
}: {
  stream?: Readable & { isTTY?: boolean };
  timeoutMs?: number;
} = {}): Promise<string> {
  if (stream.isTTY) return "";

  const chunks: Buffer[] = [];
  let received = 0;
  let overflowed = false;
  const drained = (async () => {
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      received += buffer.byteLength;
      if (received > STDIN_MAX_BYTES) {
        overflowed = true;
        stream.destroy();
        return;
      }
      chunks.push(buffer);
    }
  })().catch(() => {
    // Torn down at the deadline, or a stream that failed mid-read. Either way
    // what already arrived is all there is to work with.
  });

  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    drained,
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        // Destroying releases the handle as well as the wait: a pipe still
        // being read keeps the process alive after the hook is done with it.
        stream.destroy();
        resolve();
      }, timeoutMs);
      // The deadline must never be the reason the process stays up.
      timer.unref();
    }),
  ]);
  clearTimeout(timer);

  // Too big to be a hook payload, so it is not read as one at all: a prefix of
  // an oversized write is exactly the kind of half-payload the command is
  // meant to stay quiet about.
  if (overflowed) return "";

  return Buffer.concat(chunks).toString("utf8");
}

/** Read the payload out of `raw`. Anything that is not a JSON object is empty. */
export function parseHookInput(raw: string): HookInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Empty stdin, or something that is not JSON. Neither is worth a word.
    return {};
  }

  const result = hookInputSchema.safeParse(parsed);
  return result.success ? result.data : {};
}
