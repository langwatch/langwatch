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

/**
 * Take the declaration a ref names, or null when there is none (already taken,
 * never written, or unreadable). The unlink is the take, so the hook and the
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
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
    fs.unlinkSync(file);
  } catch {
    return null;
  }
  removeIfEmpty(path.dirname(file));
  removeIfEmpty(path.dirname(path.dirname(file)));
  try {
    const parsed = pendingDeclarationSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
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
