/**
 * Which runs call scenario hooks, and how their results are kept on the run (ADR-180).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { createHash } from "node:crypto";

import { changesSchema, HOOK_CALLS_MAX_BYTES, STATE_MAX_BYTES } from "@langwatch/agent-contract";
import type {
  ScenarioCallChanges,
  ScenarioHookResult,
  ScenarioRunHooks,
  TargetAdapterData,
} from "@langwatch/scenario-contract";

/**
 * Whether a run against this target calls a setup or a teardown hook: a connected agent's own
 * (ADR-180), or a connector agent's blocks (ADR-194), whose refusal is recorded as its setup.
 */
export function adapterDeclaresHooks(adapterData: TargetAdapterData): boolean {
  if (adapterData.type === "connector") {
    return Boolean(adapterData.setup || adapterData.teardown || adapterData.refusal);
  }
  if (adapterData.type !== "connected") return false;
  return Boolean(adapterData.hooks?.setup || adapterData.hooks?.teardown);
}

/** The longest hook error a run record keeps; an SDK's own error text can be any length. */
export const MAX_HOOK_ERROR_LENGTH = 1000;

/** The child environment flag a run that calls hooks needs; an empty object for any other run. */
export function hookCallsEnvironment(adapterData: TargetAdapterData): { callsHooks?: true } {
  return adapterDeclaresHooks(adapterData) ? { callsHooks: true } : {};
}

function isOverCap(value: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(value), "utf8") > STATE_MAX_BYTES;
}

function withinChangesLimits(changes: readonly string[]): boolean {
  return changesSchema.validate(changes);
}

/** One hook result with a value over the cap dropped whole and marked, never cut; the error cut. */
function capHookResult(result: ScenarioHookResult): ScenarioHookResult {
  const { state, returned, changes, error, ...rest } = result;
  const kept: ScenarioHookResult = { ...rest };
  if (error !== undefined) kept.error = error.slice(0, MAX_HOOK_ERROR_LENGTH);
  if (changes !== undefined) {
    // The scenario-events route takes changes unchecked, so both ingest paths check them here.
    if (withinChangesLimits(changes)) kept.changes = changes;
    else kept.changesTooLarge = true;
  }
  if (state !== undefined) {
    if (isOverCap(state)) kept.stateTooLarge = true;
    else kept.state = state;
  }
  if (returned !== undefined) {
    if (isOverCap(returned)) kept.returnedTooLarge = true;
    else kept.returned = returned;
  }
  return kept;
}

/** One call's changes, dropped whole and marked when they break a limit, as a hook's are. */
function capCallChanges(call: ScenarioCallChanges): ScenarioCallChanges {
  if (withinChangesLimits(call.changes)) return call;
  return { turn: call.turn, changes: [], changesTooLarge: true };
}

/** Each call's changes within their limits, and the calls within 64 KiB in all. */
function capCalls(
  calls: readonly ScenarioCallChanges[],
): Pick<ScenarioRunHooks, "calls" | "callsTooLarge"> {
  const kept: ScenarioCallChanges[] = [];
  let bytes = 2; // the list's brackets
  for (const call of calls.map(capCallChanges)) {
    bytes += Buffer.byteLength(JSON.stringify(call), "utf8") + (kept.length > 0 ? 1 : 0);
    if (bytes > HOOK_CALLS_MAX_BYTES) break;
    kept.push(call);
  }
  return {
    ...(kept.length > 0 ? { calls: kept } : {}),
    ...(kept.length < calls.length ? { callsTooLarge: true } : {}),
  };
}

/** The run's hook results as the run record keeps them, each value within its limit. */
export function capRunHooks(hooks: ScenarioRunHooks): ScenarioRunHooks {
  return {
    ...(hooks.setup ? { setup: capHookResult(hooks.setup) } : {}),
    ...(hooks.teardown ? { teardown: capHookResult(hooks.teardown) } : {}),
    ...capCalls(hooks.calls ?? []),
    ...(hooks.turnsRollBack ? { turnsRollBack: true } : {}),
  };
}

/** Whether a child's result line carried hook results or call block changes worth recording. */
export function hasHookResults(hooks: ScenarioRunHooks | undefined): hooks is ScenarioRunHooks {
  return Boolean(hooks?.setup || hooks?.teardown || hooks?.calls?.length || hooks?.callsTooLarge);
}

/** A short digest of hook results, blind to key order, so an unchanged resend digests the same. */
export function hooksFingerprint(hooks: ScenarioRunHooks): string {
  return createHash("sha256")
    .update(JSON.stringify(sortKeys(hooks)))
    .digest("hex")
    .slice(0, 16);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
  );
}
