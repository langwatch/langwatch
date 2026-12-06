/**
 * One custom-attribute declaration for one session, skipped when unchanged.
 * Shared by the prompt hook and `langwatch ingest attributes`.
 * Spec: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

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
 * A non-secret name for where a declaration goes: the endpoint and a hash of
 * the headers that pick the project, so a session moved to another project
 * declares its set there again.
 */
export function declarationDestination(target: {
  endpoint: string;
  headers: Record<string, string>;
}): string {
  const headers = Object.entries(target.headers)
    .map(([name, value]) => `${name.toLowerCase()}:${value}`)
    .toSorted();
  const digest = createHash("sha256").update(headers.join("\n")).digest("hex");
  return `${target.endpoint}#${digest.slice(0, 16)}`;
}

/** What the state file keeps: the time, destination and set of the last declaration. */
interface DeclarationState {
  atMs: number;
  destination: string;
  set: string;
}

function readState(stateFile: string): DeclarationState | null {
  const raw = readFingerprint(stateFile);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DeclarationState>;
    if (
      typeof parsed.atMs !== "number" ||
      typeof parsed.destination !== "string" ||
      typeof parsed.set !== "string"
    ) {
      return null;
    }
    return { atMs: parsed.atMs, destination: parsed.destination, set: parsed.set };
  } catch {
    return null;
  }
}

const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 15_000;
const LOCK_POLL_MS = 50;

/**
 * Run `work` holding the session's declaration lock, so one turn's providers,
 * comparison and post finish before the next turn compares. A lock left by a
 * crashed run is taken over once stale; after the wait, the work runs anyway.
 */
async function withSessionLock<T>(lockFile: string, work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  let held = false;
  while (!held) {
    try {
      fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 });
      fs.closeSync(fs.openSync(lockFile, "wx", 0o600));
      held = true;
    } catch {
      if (isStale(lockFile)) {
        fs.rmSync(lockFile, { force: true });
        continue;
      }
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
  }
  try {
    return await work();
  } finally {
    if (held) fs.rmSync(lockFile, { force: true });
  }
}

function isStale(lockFile: string): boolean {
  try {
    return Date.now() - fs.statSync(lockFile).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/**
 * Post the set as the one in effect for `sessionId` from `atMs` on, skipped
 * when it equals the set last declared for the session to the same
 * destination. `attributes` may be a function, run under the session's lock.
 */
export async function declareSessionAttributes({
  sessionId,
  agent,
  attributes,
  atMs,
  destination,
  clearWhenUnknown = false,
  env,
  stateDir,
  now,
  post,
}: {
  sessionId: string;
  agent: string;
  attributes: SessionAttributes | (() => Promise<SessionAttributes>);
  /** When the set starts to apply: the moment the turn began, not when the post went out. */
  atMs: number;
  /** From `declarationDestination`. */
  destination: string;
  /** Post an empty set even when this machine has no record of a declaration. */
  clearWhenUnknown?: boolean;
  env: NodeJS.ProcessEnv;
  stateDir: string;
  now: () => number;
  post: (payload: OtlpLogsPayload) => Promise<{ ok: boolean }>;
}): Promise<DeclarationOutcome> {
  const stateFile = attributesStateFile({ stateDir, agent, sessionId });
  const declare = (declared: SessionAttributes, at: number) =>
    post(
      buildSessionContextLogPayload({
        sessionId,
        agent,
        context: {},
        timeUnixNano: `${Math.round(at)}000000`,
        scopeVersion: LANGWATCH_SDK_VERSION,
        trace: parseTraceparent(env.TRACEPARENT),
        attributes: declared,
      }),
    );
  return withSessionLock(`${stateFile}.lock`, async () => {
    const set = typeof attributes === "function" ? await attributes() : attributes;
    return declareAgainstRecord({
      set,
      atMs,
      destination,
      clearWhenUnknown,
      last: readState(stateFile),
      record: (state) => recordState({ stateFile, state, now }),
      declare,
    });
  });
}

function recordState({
  stateFile,
  state,
  now,
}: {
  stateFile: string;
  state: DeclarationState;
  now: () => number;
}): void {
  try {
    writeFingerprint({ stateFile, fingerprint: JSON.stringify(state), now });
  } catch {
    // An unrecorded set costs one repeated post next turn.
    void 0;
  }
}

/** The declaration itself, decided against what this machine last recorded for the session. */
async function declareAgainstRecord({
  set,
  atMs,
  destination,
  clearWhenUnknown,
  last,
  record,
  declare,
}: {
  set: SessionAttributes;
  atMs: number;
  destination: string;
  clearWhenUnknown: boolean;
  last: DeclarationState | null;
  record: (state: DeclarationState) => void;
  declare: (declared: SessionAttributes, at: number) => Promise<{ ok: boolean }>;
}): Promise<DeclarationOutcome> {
  const serialized = serializeSessionAttributes(set);
  const sameDestination = last !== null && last.destination === destination;
  if (sameDestination && last.set === serialized) {
    // Confirmed as in effect from this turn on: an older turn that posts
    // late must put this set back after its own.
    if (atMs > last.atMs) record({ ...last, atMs });
    return "unchanged";
  }
  // A session that never declared anything here has nothing to clear.
  if (last === null && serialized === "{}" && !clearWhenUnknown) return "unchanged";

  if (!(await declare(set, atMs)).ok) return "failed";
  if (!sameDestination || last.atMs <= atMs) {
    record({ atMs, destination, set: serialized });
    return "posted";
  }
  // A later turn already stood here with another set: the server orders by
  // time, so declaring that set again at its own time keeps it in effect.
  await declare(JSON.parse(last.set) as SessionAttributes, last.atMs);
  return "posted";
}
