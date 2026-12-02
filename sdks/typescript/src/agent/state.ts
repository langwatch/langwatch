/**
 * The state a scenario hook or a turn answers with: a JSON object under the
 * platform's cap (ADR-180).
 * @see dev/docs/adr/180-scenario-run-hooks.md
 */

import type { ScenarioState } from "./protocol";

/** The cap on a state and on teardown's returned object, the `session` cap. */
export const STATE_MAX_BYTES = 64 * 1024;

/** A state the platform would refuse, answered with its own error code. */
export class AgentStateError extends Error {
  constructor(
    readonly code: "agent_call_failed" | "agent_payload_too_large",
    message: string,
  ) {
    super(message);
    this.name = "AgentStateError";
  }
}

/** A hook's changes with an item that is not a string; carries the state so teardown gets it. */
export class AgentChangesError extends AgentStateError {
  readonly state: ScenarioState | undefined;

  constructor({ message, state }: { message: string; state: ScenarioState | undefined }) {
    super("agent_call_failed", message);
    this.name = "AgentChangesError";
    this.state = state;
  }
}

const isPlainObject = (value: unknown): value is ScenarioState =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A hook's answer split into its state and its changes (ADR-210). The new shape is an object with
 * at least one key, every key `changes` or `state`, `changes` absent, null or a list, and `state`
 * absent, null or an object. Anything else is old-style state, the whole answer.
 */
export function splitHookAnswer(value: unknown): { state?: unknown; changes?: unknown[] } {
  if (!isPlainObject(value)) return { state: value };
  const keys = Object.keys(value);
  const { changes, state } = value;
  const isNewShape =
    keys.length > 0 &&
    keys.every((key) => key === "changes" || key === "state") &&
    (changes === undefined || changes === null || Array.isArray(changes)) &&
    (state === undefined || state === null || isPlainObject(state));
  if (!isNewShape) return { state: value };
  return { state, ...(Array.isArray(changes) ? { changes } : {}) };
}

/**
 * The changes to send, each a string; the platform checks their limits.
 * @throws AgentChangesError naming the first item that is not a string, with the state kept.
 */
export function checkChanges({
  changes,
  state,
}: {
  changes: unknown[] | undefined;
  state: ScenarioState | undefined;
}): string[] | undefined {
  if (changes === undefined) return undefined;
  const index = changes.findIndex((line) => typeof line !== "string");
  if (index === -1) return changes as string[];
  const found = changes[index] === null ? "null" : typeof changes[index];
  throw new AgentChangesError({
    message: `changes[${index}] must be a string, got ${found}`,
    state,
  });
}

/** The state to send, undefined for none; throws `AgentStateError` for one the platform refuses. */
export function checkState(value: unknown): ScenarioState | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) {
    throw new AgentStateError(
      "agent_call_failed",
      `the state must be a JSON object, got ${Array.isArray(value) ? "an array" : typeof value}`,
    );
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch (error) {
    throw new AgentStateError(
      "agent_call_failed",
      `the state is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const sizeBytes = Buffer.byteLength(encoded, "utf8");
  if (sizeBytes > STATE_MAX_BYTES) {
    throw new AgentStateError(
      "agent_payload_too_large",
      `The state is ${sizeBytes} bytes, above the limit of ${STATE_MAX_BYTES} bytes.`,
    );
  }
  return value;
}
