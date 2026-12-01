/**
 * How a run's hooks read on its detail view (ADR-180), and what they changed (ADR-210).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import {
  isRunNotScored,
  type ScenarioHookResult,
  type SimulationRunMetadata,
  type SimulationRunStatus as ScenarioRunStatus,
} from "@langwatch/scenario-contract";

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
  /** What the call block reported on a turn, numbered from one as the conversation numbers it. */
  changesOfTurn: (turnNumber: number) => readonly string[];
}

const NO_CHANGES: readonly string[] = [];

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
    // The record numbers turns from zero; the conversation numbers them from one.
    changesOfTurn: (turnNumber) =>
      hooks?.calls?.find((call) => call.turn === turnNumber - 1)?.changes ?? NO_CHANGES,
  };
}

/** A hook's duration as the band's title line shows it. */
export function formatHookDuration(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/** One state value as a line of text: strings as they are, anything else as JSON. */
export function formatStateValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}
