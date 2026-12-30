/**
 * A declaration a Claude Code Bash call made, held until that call ends. Its
 * output carries a ref; the PostToolUse hook for the same call (which names
 * the subagent, if any) takes exactly the refs it printed. No session-wide order.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { z } from "zod";

/** How a declaration's ref appears in the Bash call's output. */
const REF_IN_OUTPUT = /\[langwatch-ref ([0-9a-f]{16})\]/g;

/** A Bash call that runs the declaration; only such a call's hook takes refs. */
export const DECLARATION_COMMAND = /\b(?:langwatch|lw)\s+ingest\s+context\b/;

const repositorySchema = z.object({ host: z.string(), owner: z.string(), name: z.string() });

const pendingDeclarationSchema = z.object({
  agent: z.string(),
  sessionId: z.string(),
  fingerprint: z.string(),
  /** The line the declaration describes itself with, without the subagent. */
  declared: z.string(),
  context: z.object({
    repository: repositorySchema.optional(),
    branch: z.string().optional(),
    worktree: z.string().optional(),
  }),
  timeUnixNano: z.string(),
  trace: z.object({ traceId: z.string(), spanId: z.string() }).nullable(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  /** Where the declaring command would have posted, so a later seam posts there too. */
  target: z.object({
    endpoint: z.string(),
    headers: z.record(z.string(), z.string()),
    source: z.enum(["environment", "pin", "personal"]),
  }),
  /** Set once the call's hook has named the thread; kept until the send is settled. */
  subagentId: z.string().nullable().optional(),
});

export type PendingDeclaration = z.infer<typeof pendingDeclarationSchema>;

/** A fresh ref, unguessable enough that two calls never share one. */
export function newDeclarationRef(): string {
  return randomBytes(8).toString("hex");
}

/** The marker printed with a declaration, for the call's hook to find. */
export function declarationRefLabel(ref: string): string {
  return `[langwatch-ref ${ref}]`;
}

/** Every ref one Bash call printed, in the order it printed them. */
export function declarationRefsIn(output: string | undefined): string[] {
  return output ? [...output.matchAll(REF_IN_OUTPUT)].map((match) => match[1]!) : [];
}

function pendingPath({
  stateDir,
  sessionId,
  ref,
}: {
  stateDir: string;
  sessionId: string;
  ref: string;
}): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return path.join(stateDir, "pending-declarations", safe, `${ref}.json`);
}

/** Hold a declaration until its call ends. Throws when it cannot be written. */
export function writePendingDeclaration({
  stateDir,
  ref,
  declaration,
}: {
  stateDir: string;
  ref: string;
  declaration: PendingDeclaration;
}): void {
  const file = pendingPath({ stateDir, sessionId: declaration.sessionId, ref });
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(declaration), { mode: 0o600 });
}

function readPending(file: string): PendingDeclaration | null {
  try {
    const parsed = pendingDeclarationSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 60_000;

/**
 * Run `step` holding the ref's lock, so a hook's claim and the fallback's take never interleave
 * (a claim could otherwise recreate a file the fallback took). Null when another holds it.
 */
function withRefLock<T>(file: string, step: () => T | null): T | null {
  const lock = `${file}.lock`;
  try {
    fs.mkdirSync(lock);
  } catch {
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs < STALE_LOCK_MS) return null;
      fs.rmdirSync(lock);
      fs.mkdirSync(lock);
    } catch {
      return null;
    }
  }
  try {
    return step();
  } finally {
    removeIfEmpty(lock);
  }
}

/** When the declaration ran, in epoch milliseconds. */
function declaredAtMs(declaration: PendingDeclaration): number {
  return Math.floor(Number(declaration.timeUnixNano) / 1_000_000);
}

/**
 * Record which thread a held declaration belongs to before it is sent, so a hook cut off
 * mid-send leaves it for the fallback with its thread. Null when there is none to claim (taken,
 * claimed, declared before `declaredSinceMs`, locked or unreadable). Never throws.
 */
export function claimPendingDeclaration({
  stateDir,
  sessionId,
  ref,
  subagentId,
  declaredSinceMs,
}: {
  stateDir: string;
  sessionId: string;
  ref: string;
  subagentId: string | null;
  declaredSinceMs?: number;
}): PendingDeclaration | null {
  const file = pendingPath({ stateDir, sessionId, ref });
  return withRefLock(file, () => {
    const declaration = readPending(file);
    if (!declaration || declaration.subagentId !== undefined) return null;
    if (declaredSinceMs !== undefined && declaredAtMs(declaration) < declaredSinceMs) return null;
    const claimed = { ...declaration, subagentId };
    try {
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(claimed), { mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch {
      return null;
    }
    return claimed;
  });
}

/**
 * Take the declaration a ref names, or null when there is none (already taken, never written,
 * locked or unreadable). The unlink is the take, under the ref's lock, so the hook and the
 * fallback can race for one and only one of them gets it. Never throws.
 */
export function takePendingDeclaration({
  stateDir,
  sessionId,
  ref,
}: {
  stateDir: string;
  sessionId: string;
  ref: string;
}): PendingDeclaration | null {
  const file = pendingPath({ stateDir, sessionId, ref });
  const declaration = withRefLock(file, () => {
    const held = readPending(file);
    try {
      fs.unlinkSync(file);
    } catch {
      return null;
    }
    return held;
  });
  removeIfEmpty(path.dirname(file));
  removeIfEmpty(path.dirname(path.dirname(file)));
  return declaration;
}

/** Leaves no empty folder behind once a session's last declaration is taken. */
function removeIfEmpty(dir: string): void {
  try {
    fs.rmdirSync(dir);
  } catch {
    // Not empty, or already gone: either way there is nothing to tidy.
    void 0;
  }
}
