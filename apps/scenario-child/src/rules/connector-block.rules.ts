/**
 * A Scenario Connector block as the code runner runs it (ADR-194): what it is sent, the one-node
 * workflow that carries it, and what its answer means.
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import {
  CONNECTOR_SECRET_NAMES_MAX,
  CONNECTOR_TIMEOUT_MIN_MS,
  CONNECTOR_SETUP_SECRETS_MAX_BYTES,
  HOOK_CHANGE_MAX_LENGTH,
  HOOK_CHANGES_MAX_BYTES,
  HOOK_CHANGES_MAX_LINES,
  STATE_MAX_BYTES,
} from "@langwatch/agent-contract";
import { generate } from "@langwatch/ksuid";
import type { ConnectorBlockData, RunParameterValues } from "@langwatch/scenario-contract";
import { SECRET_NAME_PATTERN } from "@langwatch/secret-contract";
import { LATEST_SPEC_VERSION } from "@langwatch/workflow-contract";

import { REDACTED_PLACEHOLDER } from "./scenario-secret-reference.rules.ts";

export type ConnectorBlockKind = "setup" | "call" | "teardown";
export type ConnectorObject = Record<string, unknown>;

/** The scenario run every block names; each id is absent outside a scenario run. */
export interface ConnectorRun {
  scenarioRunId?: string;
  scenarioName?: string;
  batchRunId?: string;
}

/** The code node's id; its outputs are the block's answer. */
export const CONNECTOR_BLOCK_NODE_ID = "connector_block";

/** How much sooner than its budget the code runner stops a block, so it reports why. */
export const CODE_TIMEOUT_HEADROOM_MS = 5_000;

/** The engine's error type for code stopped at its time limit. */
const CODE_BLOCK_TIMEOUT = "code_block_timeout";

/**
 * How the hook service records a block error: `agent_call_timeout` as "timed out", `hook_refused`
 * (a teardown on a connector refused before any block ran) as "not run" and refused, `hook_failed`
 * as "failed".
 */
export type ConnectorBlockErrorCode = "agent_call_timeout" | "hook_refused" | "hook_failed";

/** A block that did not answer with what it must, or that was never run. */
export class ConnectorBlockError extends Error {
  readonly code: ConnectorBlockErrorCode;

  constructor({
    message,
    code = "hook_failed",
  }: {
    message: string;
    code?: ConnectorBlockErrorCode;
  }) {
    super(message);
    this.name = "ConnectorBlockError";
    this.code = code;
  }
}

/** The error a block that ran out of its budget records, in whole seconds. */
export function connectorTimeoutMessage({
  kind,
  timeoutMs,
}: {
  kind: ConnectorBlockKind;
  timeoutMs: number;
}): string {
  return `The ${kind} block did not finish within ${Math.round(timeoutMs / 1000)} s.`;
}

/**
 * `<scenarioRunId>:<attemptId>:<kind>`, or `<attemptId>:<kind>` outside a run; a call block adds
 * `:<turn>` so each turn is its own request. The job queue delivers at least once, so a
 * re-executed run gets a new attempt and a new key.
 */
export function connectorIdempotencyKey({
  run,
  attemptId,
  kind,
  turn,
}: {
  run: ConnectorRun;
  attemptId: string;
  kind: ConnectorBlockKind;
  /** Zero-based turn index; set for `call` only. */
  turn?: number;
}): string {
  return [run.scenarioRunId, attemptId, kind, turn?.toString()].filter(Boolean).join(":");
}

/**
 * A connector run's conversation id; undefined for other targets, so the library mints theirs.
 * Setup runs before the library would mint one, so the child does and hands the library the id.
 * Ids are opaque: only that a run's blocks and turns share one matters, not the library's format.
 */
export function connectorRunThreadId({ adapterType }: { adapterType: string }): string | undefined {
  return adapterType === "connector" ? generate("scenariothread").toString() : undefined;
}

/** One message of the conversation as a call block receives it. */
export type ConnectorMessage = { role: string; content: unknown };

/** What a block's code is called with. Setup gets no state; call and teardown get the run's. */
export function connectorBlockInput({
  kind,
  run,
  threadId,
  idempotencyKey,
  params,
  rows,
  state,
  turn,
}: {
  kind: ConnectorBlockKind;
  run: ConnectorRun;
  /** The conversation id the scenario plays its turns under; absent outside a scenario run. */
  threadId?: string;
  idempotencyKey: string;
  params: RunParameterValues;
  rows: ConnectorObject[] | undefined;
  state: ConnectorObject | null;
  turn?: { message: string; history: ConnectorMessage[] };
}): ConnectorObject {
  return {
    kind,
    run,
    ...(threadId ? { threadId } : {}),
    idempotencyKey,
    params,
    ...(rows ? { rows } : {}),
    ...(kind === "setup" ? {} : { state: state ?? {} }),
    ...(turn ? { message: turn.message, history: turn.history } : {}),
  };
}

/**
 * The code runner's time limit for a block, just under its budget. A call budget is never under
 * CONNECTOR_TIMEOUT_MIN_MS; a setup or teardown budget comes from the scenario's hook timeout,
 * which can be, so the limit never drops below what that minimum leaves (1 s).
 */
export function connectorCodeTimeoutMs(budgetMs: number): number {
  const floor = CONNECTOR_TIMEOUT_MIN_MS - CODE_TIMEOUT_HEADROOM_MS;
  return Math.max(floor, budgetMs - CODE_TIMEOUT_HEADROOM_MS);
}

/**
 * The `entry -> code -> end` workflow one block runs as, the shape a code agent's turn uses.
 * The secrets ride `workflow.secrets`, which the engine redacts from what it reports.
 */
export function connectorBlockWorkflow({
  workflowId,
  block,
  input,
  params,
  secrets,
  projectApiKey,
  codeTimeoutMs,
}: {
  workflowId: string;
  block: ConnectorBlockData;
  input: ConnectorObject;
  params: RunParameterValues;
  secrets: Record<string, string>;
  projectApiKey: string;
  codeTimeoutMs: number;
}): Record<string, unknown> {
  const inputField = { identifier: "input", type: "dict" };
  return {
    api_key: projectApiKey,
    workflow_id: workflowId,
    spec_version: LATEST_SPEC_VERSION,
    name: "Scenario Connector block",
    icon: "🔧",
    description: "One Scenario Connector setup, call or teardown block",
    version: "1.0",
    template_adapter: "default",
    secrets,
    params,
    nodes: [
      {
        id: "entry",
        type: "entry",
        position: { x: 0, y: 0 },
        data: {
          name: "Entry",
          outputs: [inputField],
          entry_selection: "first",
          train_size: 1,
          test_size: 1,
          seed: 42,
          dataset: { id: "connector-input", name: "Connector input", inline: null },
        },
      },
      {
        id: CONNECTOR_BLOCK_NODE_ID,
        type: "code",
        position: { x: 200, y: 0 },
        data: {
          name: "ConnectorBlock",
          inputs: [{ ...inputField, value: input }],
          outputs: [],
          parameters: [
            { identifier: "code", type: "code", value: block.code },
            { identifier: "timeout_ms", type: "int", value: codeTimeoutMs },
          ],
          cls: "Code",
        },
      },
      { id: "end", type: "end", position: { x: 400, y: 0 }, data: { name: "End", inputs: [] } },
    ],
    edges: [
      {
        id: `entry-${CONNECTOR_BLOCK_NODE_ID}-input`,
        source: "entry",
        sourceHandle: "outputs.input",
        target: CONNECTOR_BLOCK_NODE_ID,
        targetHandle: "inputs.input",
        type: "default",
      },
    ],
    state: { execution: { status: "idle" } },
  };
}

type EngineError = { type?: string; message?: string; traceback?: string };
type EngineAnswer = {
  status?: string;
  error?: EngineError;
  nodes?: Record<string, { outputs?: unknown; error?: EngineError } | null>;
};

function isObject(value: unknown): value is ConnectorObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * The block's outputs from the engine's answer.
 * @throws ConnectorBlockError when it failed, its detail uncut so it is scrubbed before it is cut.
 */
export function connectorBlockOutputs({
  kind,
  rawBody,
}: {
  kind: ConnectorBlockKind;
  rawBody: string;
}): ConnectorObject {
  let answer: EngineAnswer;
  try {
    answer = JSON.parse(rawBody) as EngineAnswer;
  } catch {
    throw new ConnectorBlockError({
      message: `The code runner answered the ${kind} block with no JSON.`,
    });
  }
  if (answer.status === "error") {
    const error = answer.nodes?.[CONNECTOR_BLOCK_NODE_ID]?.error ?? answer.error;
    const code = error?.type === CODE_BLOCK_TIMEOUT ? "agent_call_timeout" : "hook_failed";
    const rawDetail = error?.traceback || error?.message || error?.type || "no error detail";
    // Left raw: the service scrubs secrets first, then strips noise and redacts addresses.
    throw new ConnectorBlockError({ message: `The ${kind} block failed: ${rawDetail}`, code });
  }
  const outputs = answer.nodes?.[CONNECTOR_BLOCK_NODE_ID]?.outputs;
  return isObject(outputs) ? outputs : {};
}

function isChangeList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((line) => typeof line === "string");
}

/** Why a block's `changes` break their shape or a limit (ADR-210), naming no value. */
function changesProblem({
  kind,
  changes,
}: {
  kind: ConnectorBlockKind;
  changes: unknown;
}): string | undefined {
  if (changes === undefined || changes === null) return undefined;
  if (!isChangeList(changes)) {
    return `The ${kind} block's changes must be a list of strings.`;
  }
  if (changes.length > HOOK_CHANGES_MAX_LINES) {
    return `The ${kind} block returned ${changes.length} changes; at most ${HOOK_CHANGES_MAX_LINES} may be returned.`;
  }
  if (changes.some((line) => Array.from(line).length > HOOK_CHANGE_MAX_LENGTH)) {
    return `A change the ${kind} block returned is over ${HOOK_CHANGE_MAX_LENGTH} characters.`;
  }
  if (byteLength(changes) > HOOK_CHANGES_MAX_BYTES) {
    return `The ${kind} block's changes are over the ${HOOK_CHANGES_MAX_BYTES / 1024} KiB a hook may report.`;
  }
  return undefined;
}

/**
 * A call or teardown block's `changes`, or undefined when it returned none. Only a list of strings
 * counts: a block written before ADR-210 may return a `changes` field that means something else.
 * @throws ConnectorBlockError naming the limit they break.
 */
export function connectorChanges({
  kind,
  outputs,
}: {
  kind: ConnectorBlockKind;
  outputs: ConnectorObject;
}): string[] | undefined {
  const { changes } = outputs;
  if (!isChangeList(changes)) return undefined;
  const problem = changesProblem({ kind, changes });
  if (problem) throw new ConnectorBlockError({ message: problem });
  return changes;
}

/** Setup's answer: what teardown can still use, and why setup fails when it breaks its shape. */
export type ConnectorSetupAnswer = {
  /** What setup said it changed, when it is within its limits. */
  changes?: string[];
  /** The state when it is an object, kept even over the cap so teardown can clean up. */
  state?: ConnectorObject;
  /** The run-scoped secrets with a valid name that no project secret already holds. */
  secrets: Record<string, string>;
  /** Every string secret value setup returned, usable or not, to scrub from what is shown. */
  secretValues: string[];
  /** Set when setup must fail; names no secret value. */
  problem?: string;
};

/**
 * Setup's answer, checked: `changes` (ADR-210), `state` (an object, at most 64 KiB) and run-scoped
 * `secrets` (a valid name, not a project secret's, to a string), nothing else. Never throws: the
 * usable part is kept beside the first problem, so a failed setup's data can still be torn down.
 */
export function connectorSetupAnswer({
  outputs,
  projectSecretNames,
}: {
  outputs: ConnectorObject;
  projectSecretNames: readonly string[];
}): ConnectorSetupAnswer {
  const { changes, state, secrets, ...rest } = outputs;
  const entries = isObject(secrets) ? Object.entries(secrets) : [];
  const named = entries.filter((entry): entry is [string, string] => typeof entry[1] === "string");
  // Over the cap no secret is handed on, but the state is kept so teardown can still clean up.
  const overCap = secretMapOverCap(named);
  const names = named.map(([name]) => name);
  const badNames = names.filter((name) => !SECRET_NAME_PATTERN.test(name));
  const clashes = names.filter((name) => projectSecretNames.includes(name));
  const isSecretMap =
    secrets === undefined ||
    secrets === null ||
    (isObject(secrets) && named.length === entries.length);
  const problem =
    overCap ??
    setupProblem({
      unknownKeys: Object.keys(rest),
      state,
      changesIssue: changesProblem({ kind: "setup", changes }),
      isSecretMap,
      badNames,
      clashes,
    });
  const keptChanges = isChangeList(changes) && !problem ? changes : undefined;
  return {
    ...(keptChanges ? { changes: keptChanges } : {}),
    ...(isObject(state) ? { state } : {}),
    secrets: overCap
      ? {}
      : Object.fromEntries(
          named.filter(([name]) => !badNames.includes(name) && !clashes.includes(name)),
        ),
    secretValues: named.map(([, value]) => value),
    ...(problem ? { problem } : {}),
  };
}

/** Why setup's run-scoped secrets are more than a run takes, naming no value. */
function secretMapOverCap(named: readonly [string, string][]): string | undefined {
  if (named.length > CONNECTOR_SECRET_NAMES_MAX) {
    return `The setup block returned ${named.length} secrets; at most ${CONNECTOR_SECRET_NAMES_MAX} may be returned.`;
  }
  const bytes = named.reduce((total, [, value]) => total + Buffer.byteLength(value, "utf8"), 0);
  if (bytes > CONNECTOR_SETUP_SECRETS_MAX_BYTES) {
    return `The setup block's secrets are over the ${CONNECTOR_SETUP_SECRETS_MAX_BYTES / 1024} KiB a run takes.`;
  }
  return undefined;
}

/** The first way setup's answer breaks its shape, naming keys and secret names, never values. */
function setupProblem({
  unknownKeys,
  state,
  changesIssue,
  isSecretMap,
  badNames,
  clashes,
}: {
  unknownKeys: string[];
  state: unknown;
  changesIssue: string | undefined;
  isSecretMap: boolean;
  badNames: string[];
  clashes: string[];
}): string | undefined {
  // A bare `{"accountId": ...}` would otherwise record ok with an empty state.
  if (unknownKeys.length > 0) {
    return `The setup block must return { changes?, state?, secrets? }; it also returned: ${unknownKeys.join(", ")}.`;
  }
  if (state !== undefined && state !== null && !isObject(state)) {
    return "The setup block's state must be a JSON object.";
  }
  if (isObject(state) && byteLength(state) > STATE_MAX_BYTES) {
    return `The setup block's state is over the ${STATE_MAX_BYTES / 1024} KiB a run keeps.`;
  }
  if (changesIssue) return changesIssue;
  if (!isSecretMap) return "The setup block's secrets must map each name to a string.";
  if (badNames.length > 0) {
    return `Setup returned the secret name ${badNames.join(", ")}, which must be capital letters, digits and underscores, starting with a letter.`;
  }
  if (clashes.length > 0) {
    return `Setup returned secret ${clashes.join(", ")}, which is already a project secret.`;
  }
  return undefined;
}

/**
 * The call block's reply text. `scrubbed` is applied to the reply alone, before an object reply is
 * turned into text (where each secret would be JSON-escaped), never to the `{ reply }` envelope.
 * @throws ConnectorBlockError without a `reply`.
 */
export function connectorCallReply({
  outputs,
  scrubbed = (value) => value,
}: {
  outputs: ConnectorObject;
  scrubbed?: (value: unknown) => unknown;
}): string {
  const { reply } = outputs;
  if (reply === undefined || reply === null) {
    throw new ConnectorBlockError({ message: "The call block must return { reply }." });
  }
  const clean = scrubbed(reply);
  return typeof clean === "string" ? clean : JSON.stringify(clean);
}

/**
 * The run state a call block's `state` replaces, or undefined when it sends none, so the state
 * stays as it was (as a connected agent's turn does).
 * @throws ConnectorBlockError when the state is not a JSON object or is over the cap.
 */
export function connectorCallState(outputs: ConnectorObject): ConnectorObject | undefined {
  const { state } = outputs;
  if (state === undefined || state === null) return undefined;
  if (!isObject(state)) {
    throw new ConnectorBlockError({ message: "The call block's state must be a JSON object." });
  }
  if (byteLength(state) > STATE_MAX_BYTES) {
    throw new ConnectorBlockError({
      message: `The call block's state is over the ${STATE_MAX_BYTES / 1024} KiB a run keeps.`,
    });
  }
  return state;
}

/**
 * Teardown's answer, which the run only shows: its `changes`, and whatever else it returned. A
 * `state` returned alone is the new shape (ADR-210), so the returned object is what it holds.
 * @throws ConnectorBlockError when its changes break a limit.
 */
export function connectorTeardownAnswer(outputs: ConnectorObject): {
  state?: ConnectorObject;
  changes?: string[];
} {
  const changes = connectorChanges({ kind: "teardown", outputs });
  const rest = changes
    ? Object.fromEntries(Object.entries(outputs).filter(([key]) => key !== "changes"))
    : outputs;
  const { state, ...others } = rest;
  const returned = Object.keys(others).length === 0 && isObject(state) ? state : rest;
  return {
    ...(Object.keys(returned).length > 0 ? { state: returned } : {}),
    ...(changes ? { changes } : {}),
  };
}

/**
 * Each secret as written, JSON-escaped (so a multi-line secret in a JSON body or a stringified
 * reply is caught), base64 (standard and URL-safe, padded or not) and URL-encoded.
 */
export function secretVariants(values: readonly string[]): string[] {
  const variants = new Set<string>();
  for (const value of values) {
    if (value === "") continue;
    const base64 = Buffer.from(value).toString("base64");
    const urlSafe = base64.replaceAll("+", "-").replaceAll("/", "_");
    const jsonEscaped = JSON.stringify(value).slice(1, -1);
    for (const form of [value, jsonEscaped, base64, urlSafe, encodeURIComponent(value)]) {
      variants.add(form);
      variants.add(form.replace(/=+$/, ""));
    }
  }
  variants.delete("");
  return [...variants];
}

/** Replaces every known secret in text and JSON; its variants are built once, longest first. */
export interface SecretScrubber {
  text(text: string): string;
  json<T>(value: T): T;
}

const DECIMAL = /^-?[1-9]\d*$|^0$/;

/**
 * Whether a number leaf is a known secret. Parsed JSON rounds a decimal past 15 digits, so its
 * String() no longer equals the secret; the secret's own Number() rounds the same way.
 */
function secretNumberMatcher(values: readonly string[]): (item: number) => boolean {
  const known = new Set(values);
  const knownNumbers = new Set(values.filter((value) => DECIMAL.test(value)).map(Number));
  return (item) => known.has(String(item)) || knownNumbers.has(item);
}

export function secretScrubberOf(values: readonly string[]): SecretScrubber {
  const variants = secretVariants(values).toSorted((a, b) => b.length - a.length);
  const text = (input: string): string => {
    let scrubbed = input;
    for (const variant of variants) {
      if (scrubbed.includes(variant)) scrubbed = scrubbed.split(variant).join(REDACTED_PLACEHOLDER);
    }
    return scrubbed;
  };
  const isSecretNumber = secretNumberMatcher(values);
  const scrub = (item: unknown): unknown => {
    if (typeof item === "string") return text(item);
    // A number leaf holds no text to search, so a numeric secret matches it whole.
    if (typeof item === "number" && isSecretNumber(item)) return REDACTED_PLACEHOLDER;
    if (Array.isArray(item)) return item.map(scrub);
    if (isObject(item)) {
      return Object.fromEntries(
        Object.entries(item).map(([key, inner]) => [text(key), scrub(inner)]),
      );
    }
    return item;
  };
  return { text, json: <T>(value: T) => scrub(value) as T };
}
