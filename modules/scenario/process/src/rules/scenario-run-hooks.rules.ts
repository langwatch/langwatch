/**
 * Which runs call scenario hooks, and how their results are kept on the run (ADR-180).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { STATE_MAX_BYTES } from "@langwatch/agent-contract";
import type {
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

/** The child environment flag a run that calls hooks needs; nothing for any other run. */
export function hookCallsEnvironment(adapterData: TargetAdapterData): { callsHooks?: true } {
  return adapterDeclaresHooks(adapterData) ? { callsHooks: true } : {};
}

function isOverCap(value: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(value), "utf8") > STATE_MAX_BYTES;
}

/** One hook result with a value over the cap dropped whole and marked, never cut; the error cut. */
function capHookResult(result: ScenarioHookResult): ScenarioHookResult {
  const { state, returned, error, ...rest } = result;
  const kept: ScenarioHookResult = { ...rest };
  if (error !== undefined) kept.error = error.slice(0, MAX_HOOK_ERROR_LENGTH);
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

/** The run's hook results as the run record may keep them; changes come in within their limits. */
export function capRunHooks(hooks: ScenarioRunHooks): ScenarioRunHooks {
  return {
    ...(hooks.setup ? { setup: capHookResult(hooks.setup) } : {}),
    ...(hooks.teardown ? { teardown: capHookResult(hooks.teardown) } : {}),
    ...(hooks.calls?.length ? { calls: hooks.calls } : {}),
  };
}

/** Whether a child's result line carried hook results or call block changes worth recording. */
export function hasHookResults(hooks: ScenarioRunHooks | undefined): hooks is ScenarioRunHooks {
  return Boolean(hooks?.setup || hooks?.teardown || hooks?.calls?.length);
}
