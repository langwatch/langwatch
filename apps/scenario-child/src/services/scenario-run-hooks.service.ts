/**
 * The setup and teardown hooks around a scenario run's turns, as the child calls them (ADR-180),
 * and what they and the call blocks report they changed (ADR-237).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { type AgentHooks, checkChangesLimits } from "@langwatch/agent-contract";
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  type ScenarioCallChanges,
  type ScenarioHookResult,
  type ScenarioHookStatus,
  type ScenarioRunHooks,
} from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";
import { isSpanContextValid, type Span, SpanStatusCode, trace } from "@opentelemetry/api";

import { isStateOverCap } from "../rules/connector-block.rules.ts";

type HookKind = "setup" | "teardown";
type RunState = Record<string, unknown>;

/** A hook's answer: setup's state or teardown's returned object, and what it changed. */
export type ScenarioHookAnswer = { state?: RunState; changes?: string[] };

/** The agent the hooks are called on: the connected agent's channel, which holds the state. */
export interface ScenarioHookCaller {
  readonly runState: RunState | null;
  /** What setup said it changed; absent when it reported none, so the judge reads the state. */
  readonly setupChanges?: readonly string[];
  /** The turns whose call block reported changes, in turn order. */
  readonly callChanges?: readonly ScenarioCallChanges[];
  callHook(input: { kind: HookKind; timeoutMs: number }): Promise<ScenarioHookAnswer>;
}

/** The span event each reported change is recorded as (ADR-237). */
export const CHANGE_EVENT_NAME = "scenario.change";

/** Each change as a `scenario.change` event on the span, so traces carry what the run changed. */
export function recordChangeEvents({
  span,
  changes,
}: {
  span: Span | undefined;
  changes: readonly string[] | undefined;
}): void {
  for (const summary of changes ?? []) span?.addEvent(CHANGE_EVENT_NAME, { summary });
}

/** Setup did not answer with a state, so the run plays no turn. */
export class ScenarioSetupFailedError extends Error {
  constructor(result: ScenarioHookResult) {
    super(
      result.status === "timed_out"
        ? `Scenario setup timed out: ${result.error ?? "no answer"}`
        : `Scenario setup failed: ${result.error ?? "no state"}`,
    );
    this.name = "ScenarioSetupFailedError";
  }
}

/** A run that failed after its hooks ran; carries what they did to the child's result line. */
export class ScenarioRunHooksError extends Error {
  readonly hooks: ScenarioRunHooks;
  readonly reason: unknown;

  constructor({ reason, hooks }: { reason: unknown; hooks: ScenarioRunHooks }) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = "ScenarioRunHooksError";
    this.reason = reason;
    this.hooks = hooks;
  }
}

// Looked up per call: a tracer taken at import keeps the first provider it served, even after the
// global provider is replaced.
const TRACER_NAME = "langwatch-scenario-child";

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : null;
}

function statusOf(error: unknown): ScenarioHookStatus {
  const code = codeOf(error);
  if (code === "agent_call_timeout") return "timed_out";
  // No instance took the call, or a refused connector ran no block, so the hook never ran.
  if (code === "agent_offline" || code === "hook_refused") return "not_run";
  return "failed";
}

/**
 * Setup's answer is the run's state; teardown's is its returned object, beside the given state.
 * Either keeps the changes it reported.
 */
function answeredResult({
  kind,
  base,
  answer,
}: {
  kind: HookKind;
  base: ScenarioHookResult;
  answer: ScenarioHookAnswer;
}): ScenarioHookResult {
  const withChanges = answer.changes ? { ...base, changes: answer.changes } : base;
  if (!answer.state) return withChanges;
  return kind === "setup"
    ? { ...withChanges, state: answer.state }
    : { ...withChanges, returned: answer.state };
}

/**
 * What a failed setup's record keeps of what its caller holds: the state, within the cap, and the
 * changes, within their limits or marked as over one (ADR-237).
 */
function failedSetupKept({ caller }: { caller: ScenarioHookCaller }): Partial<ScenarioHookResult> {
  const { runState, setupChanges } = caller;
  const state = runState && !isStateOverCap(runState) ? { state: runState } : {};
  if (!setupChanges) return state;
  const fits = checkChangesLimits({ subject: "setup hook", changes: setupChanges }).ok;
  return { ...state, ...(fits ? { changes: [...setupChanges] } : { changesTooLarge: true }) };
}

/** A hook that threw: its span marked failed, its status read from the error's code. */
function failedResult({
  kind,
  error,
  span,
  base,
  caller,
}: {
  kind: HookKind;
  error: unknown;
  span: Span;
  base: (status: ScenarioHookStatus) => ScenarioHookResult;
  caller: ScenarioHookCaller;
}): ScenarioHookResult {
  const message = error instanceof Error ? error.message : String(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message });
  const refused = codeOf(error) === "hook_refused";
  return {
    ...base(statusOf(error)),
    ...(kind === "setup" ? failedSetupKept({ caller }) : {}),
    error: message,
    ...(refused ? { refused } : {}),
  };
}

/** Calls a run's setup before its turns and its teardown after them, recording each (ADR-180). */
export class ScenarioRunHooksService {
  static create(options: {
    caller: ScenarioHookCaller;
    declared: AgentHooks;
    /** Skip teardown so the run's test data stays. */
    keepData?: boolean;
    timeoutMs?: number;
    /** A red team run: the record says so on every outcome, so the run page places no call. */
    turnsRollBack?: boolean;
  }): ScenarioRunHooksService {
    return new ScenarioRunHooksService(options);
  }

  private constructor(
    private readonly options: {
      caller: ScenarioHookCaller;
      declared: AgentHooks;
      keepData?: boolean;
      timeoutMs?: number;
      turnsRollBack?: boolean;
    },
  ) {}

  /**
   * Setup, then the turns, then teardown. Teardown runs in a `finally`: after a pass, a failure,
   * and a setup that failed or timed out. @throws ScenarioRunHooksError when setup or the turns
   * failed, carrying the hook results.
   */
  async around<T>(turns: () => Promise<T>): Promise<{ value: T; hooks: ScenarioRunHooks }> {
    const { declared } = this.options;
    // One record, filled by the finally after the return value or the error already holds it.
    const hooks: ScenarioRunHooks = this.options.turnsRollBack ? { turnsRollBack: true } : {};
    try {
      if (declared.setup) {
        hooks.setup = await this.call("setup");
        if (hooks.setup.status !== "ok") throw new ScenarioSetupFailedError(hooks.setup);
      }
      return { value: await turns(), hooks };
    } catch (error) {
      throw new ScenarioRunHooksError({ reason: error, hooks });
    } finally {
      const calls = this.options.caller.callChanges;
      if (calls?.length) hooks.calls = [...calls];
      if (declared.teardown) hooks.teardown = await this.teardown();
    }
  }

  private teardown(): Promise<ScenarioHookResult> {
    if (!this.options.keepData) return this.call("teardown");
    const state = this.options.caller.runState;
    return Promise.resolve({ status: "skipped", durationMs: 0, ...(state ? { state } : {}) });
  }

  /** Calls one hook inside its own span; never throws, the outcome is the result. */
  private call(kind: HookKind): Promise<ScenarioHookResult> {
    const { caller, timeoutMs = DEFAULT_HOOK_TIMEOUT_MS } = this.options;
    const given = kind === "teardown" ? caller.runState : null;
    const startedAt = nowInstant().epochMilliseconds;
    return trace.getTracer(TRACER_NAME).startActiveSpan(`scenario.${kind}`, async (span) => {
      const spanContext = span.spanContext();
      const base = (status: ScenarioHookStatus): ScenarioHookResult => ({
        status,
        durationMs: nowInstant().epochMilliseconds - startedAt,
        ...(isSpanContextValid(spanContext) ? { traceId: spanContext.traceId } : {}),
        ...(given ? { state: given } : {}),
      });
      try {
        const answer = await caller.callHook({ kind, timeoutMs });
        const { changes, ...rest } = answer;
        // Over a limit the hook still worked: its changes are dropped whole and marked (ADR-237).
        if (!checkChangesLimits({ subject: `${kind} hook`, changes }).ok) {
          const answered = answeredResult({ kind, base: base("ok"), answer: rest });
          return { ...answered, changesTooLarge: true };
        }
        recordChangeEvents({ span, changes });
        return answeredResult({ kind, base: base("ok"), answer });
      } catch (error) {
        return failedResult({ kind, error, span, base, caller });
      } finally {
        span.end();
      }
    });
  }
}
