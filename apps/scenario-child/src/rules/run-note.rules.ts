/**
 * The note the simulated user and the judge read each turn: parameters and setup's changes. State
 * stays out, except after a setup that reported none, until the next major release (ADR-237).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { checkChangesLimits } from "@langwatch/agent-contract";
import type { RunParameterValues } from "@langwatch/scenario-contract";

/** What a run's note is built from, read afresh each turn. */
export type RunNote = {
  params: RunParameterValues;
  state: Record<string, unknown> | null;
  /** What setup said it changed; absent when it reported none, so the state is shown instead. */
  setupChanges?: readonly string[];
};

/** The note's text, or null when there are no parameters, state or changes to tell. */
export function runNoteText({ params, state, setupChanges }: RunNote): string | null {
  const lines: string[] = [];
  const entries = Object.entries(params);
  if (entries.length > 0) {
    // Object and list values are test data (ADR-230): JSON, not "[object Object]".
    const pairs = entries.map(
      ([name, value]) => `${name}=${typeof value === "string" ? value : JSON.stringify(value)}`,
    );
    lines.push(`Parameters: ${pairs.join(", ")}`);
  }
  if (setupChanges) {
    // Over a limit the run keeps none of them; the state stays out, as setup reported changes.
    const kept = checkChangesLimits({ subject: "setup hook", changes: setupChanges }).ok;
    if (kept && setupChanges.length > 0) lines.push(`Setup changed: ${setupChanges.join("; ")}`);
  } else if (state) {
    lines.push(`Current test state: ${JSON.stringify(state)}`);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}
