/**
 * How a run's hooks read on its detail view (ADR-180), and what they changed (ADR-210).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import {
  isRunNotScored,
  type ScenarioCallChanges,
  type ScenarioHookResult,
  type SimulationRunMetadata,
  type SimulationRunStatus as ScenarioRunStatus,
} from "@langwatch/scenario-contract";
import type { DisplayPart } from "@langwatch/trace-contract/conversation";

import { isFinishedRunStatus } from "./scenario-run-status.utils.ts";

export type HookTone = "ok" | "warn" | "danger" | "muted";

/** The one tag a run's hooks earn in its header. The verdict stays the conversation's. */
export interface RunHooksTag {
  text:
    | "Setup failed"
    | "Setup timed out"
    | "Teardown failed"
    | "Teardown not run"
    | "Teardown skipped";
  tone: HookTone;
}

/** What the run detail draws for its hooks. */
export interface RunHooksView {
  setup: ScenarioHookResult | null;
  teardown: ScenarioHookResult | null;
  /** A finished run on an agent that declared no hooks. */
  noHooks: boolean;
  notScored: boolean;
  tag: RunHooksTag | null;
  /** An old-style setup: it returned a state and no changes, so the judge still reads the state. */
  asksForChanges: boolean;
  /** What the call block reported it changed, by the turn it reported it on. */
  calls: readonly ScenarioCallChanges[];
  /** The record dropped the later turns' changes as over the cap. */
  callsTooLarge: boolean;
}

const NO_CALLS: readonly ScenarioCallChanges[] = [];

/** Whether setup returned a state and no changes, so the judge reads the state until it does. */
export function setupAsksForChanges(setup: ScenarioHookResult | null): boolean {
  if (setup?.status !== "ok" || setup.changes !== undefined) return false;
  return Object.keys(setup.state ?? {}).length > 0;
}

function tagOf({
  setup,
  teardown,
}: {
  setup: ScenarioHookResult | null;
  teardown: ScenarioHookResult | null;
}): RunHooksTag | null {
  if (setup?.status === "timed_out") return { text: "Setup timed out", tone: "warn" };
  if (setup && setup.status !== "ok") return { text: "Setup failed", tone: "danger" };
  // A teardown that timed out keeps `timed_out` in the record but reads as failed.
  if (teardown?.status === "failed" || teardown?.status === "timed_out") {
    return { text: "Teardown failed", tone: "danger" };
  }
  if (teardown?.status === "not_run") return { text: "Teardown not run", tone: "warn" };
  if (teardown?.status === "skipped") return { text: "Teardown skipped", tone: "muted" };
  return null;
}

/** Reads the hooks off a run's metadata; a prompt target never has hooks to speak of. */
export function runHooksViewOf({
  metadata,
  status,
}: {
  metadata: SimulationRunMetadata | undefined;
  status: ScenarioRunStatus | undefined;
}): RunHooksView {
  const reserved = metadata?.langwatch;
  const hooks = reserved?.hooks;
  const setup = hooks?.setup ?? null;
  const teardown = hooks?.teardown ?? null;
  const isAgentTarget = reserved?.targetType !== undefined && reserved.targetType !== "prompt";
  return {
    setup,
    teardown,
    noHooks: !setup && !teardown && isAgentTarget && isFinishedRunStatus(status),
    notScored: isRunNotScored(hooks),
    tag: tagOf({ setup, teardown }),
    asksForChanges: setupAsksForChanges(setup),
    calls: hooks?.calls ?? NO_CALLS,
    callsTooLarge: hooks?.callsTooLarge ?? false,
  };
}

/** Where a call block's changes sit in the conversation. */
export interface PlacedCallChanges {
  /** The id of each reply's last text part, with what that turn's call block changed. */
  underPart: ReadonlyMap<string, readonly string[]>;
  /** Turns with no reply to sit under: a reply of tools only, or one not stored yet. */
  unplaced: readonly ScenarioCallChanges[];
}

/**
 * Places each turn's changes under the agent's reply on that turn. A reply, what the agent said
 * between two simulated user messages, is one call, so the record's turn is its position. Trace
 * ids cannot tell turns apart: a run's turns may share one trace.
 */
export function placeCallChanges({
  parts,
  calls,
}: {
  parts: readonly DisplayPart[];
  calls: readonly ScenarioCallChanges[];
}): PlacedCallChanges {
  const replies: DisplayPart[][] = [];
  let isReplyOpen = false;
  for (const part of parts) {
    const role = "role" in part ? part.role : undefined;
    if (role === "user") {
      isReplyOpen = false;
      continue;
    }
    if (role === "system") continue;
    if (!isReplyOpen) {
      replies.push([]);
      isReplyOpen = true;
    }
    replies.at(-1)?.push(part);
  }
  const underPart = new Map<string, readonly string[]>();
  const unplaced: ScenarioCallChanges[] = [];
  for (const call of calls) {
    const anchor = replies[call.turn]?.findLast((part) => part.kind === "text");
    if (anchor) underPart.set(anchor.id, call.changes);
    else unplaced.push(call);
  }
  return { underPart, unplaced };
}

/** A hook's duration as the band's title line shows it. */
export function formatHookDuration(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/** One state value as a line of text: strings as they are, anything else as JSON. */
export function formatStateValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}
