/**
 * Which Claude Code thread is running `langwatch ingest context`.
 *
 * A subagent runs inside its parent's session: its shell exports the same
 * session id, and nothing in its environment says which subagent it is. Claude
 * Code does put the subagent's `agent_id` on the PreToolUse hook it fires just
 * before the command runs, so that hook leaves a claim here and the command
 * takes it. A claim from the main thread carries no agent id, so a main-thread
 * declaration takes its own claim rather than a subagent's.
 *
 * One file per claim, so concurrent hooks never overwrite each other, and
 * taking a claim is an unlink, so two commands never take the same one.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** A claim older than this was left by a command that never ran, and is dropped. */
const CLAIM_MAX_AGE_MS = 2 * 60 * 1_000;

/** The command a claim is made for. Other Bash calls leave nothing behind. */
const CLAIMED_COMMAND = /\blangwatch\s+ingest\s+context\b/;

/** Whether a Bash command line runs the context declaration. */
export function runsContextDeclaration(command: string | undefined): boolean {
  return command !== undefined && CLAIMED_COMMAND.test(command);
}

function claimsDir({ stateDir, sessionId }: { stateDir: string; sessionId: string }): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return path.join(stateDir, "subagent-claims", safe);
}

/**
 * Leave a claim for the declaration about to run. `agentId` is absent on the
 * main thread. Throws when the claim cannot be written.
 */
export function writeSubagentClaim({
  stateDir,
  sessionId,
  agentId,
  now,
}: {
  stateDir: string;
  sessionId: string;
  agentId?: string;
  now: () => number;
}): void {
  const dir = claimsDir({ stateDir, sessionId });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Zero-padded time first, so a plain sort is the order the hooks ran in.
  const name = `${String(now()).padStart(15, "0")}-${process.pid}-${Math.random()
    .toString(36)
    .slice(2, 10)}.json`;
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ agent_id: agentId ?? "" }), {
    mode: 0o600,
  });
}

/**
 * Take the oldest live claim for this session: the subagent id it names, an
 * empty string for the main thread, or null when there is no claim (a client
 * without the hook, or the command run by hand). Never throws.
 */
export function takeSubagentClaim({
  stateDir,
  sessionId,
  now,
}: {
  stateDir: string;
  sessionId: string;
  now: () => number;
}): string | null {
  const dir = claimsDir({ stateDir, sessionId });
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return null;
  }

  for (const name of names.toSorted()) {
    const file = path.join(dir, name);
    const writtenAtMs = Number(name.split("-", 1)[0]);
    const stale = !Number.isFinite(writtenAtMs) || now() - writtenAtMs > CLAIM_MAX_AGE_MS;
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
      // The unlink is what takes the claim: a command that lost the race to
      // another moves on to the next claim instead of sharing this one.
      fs.unlinkSync(file);
    } catch {
      continue;
    }
    if (stale) continue;
    try {
      const agentId: unknown = (JSON.parse(raw) as { agent_id?: unknown }).agent_id;
      return typeof agentId === "string" ? agentId.trim() : "";
    } catch {
      continue;
    }
  }
  return null;
}
