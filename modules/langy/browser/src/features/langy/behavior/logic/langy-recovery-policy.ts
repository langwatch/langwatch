import { KNOWN_LANGY_ERROR_KINDS } from "./langy-error-explainer.ts";

/**
 * The CLIENT half of Langy's turn-recovery policy (ADR-045/046 follow-on).
 */

/**
 * HOW a failure gets out of its hole. "Don't auto-retry" is not one answer, it is two
 * very different ones, and collapsing them is how a setup step ends up painted red:
 */
export type LangyRecoveryDisposition = "auto" | "awaiting-user" | "terminal";

/** A retry plan for one error kind. `delayMs` is keyed on the 1-based attempt. */
export interface LangyRecoveryPolicy {
  kind: string;
  /** What KIND of way out this failure has. See LangyRecoveryDisposition. */
  disposition: LangyRecoveryDisposition;
  /** Whether an AUTOMATIC retry is allowed. Only ever true for `auto`. */
  retry: boolean;
  /** Maximum AUTOMATIC attempts. 0 unless `retry`. */
  attempts: number;
  /** Wait before attempt N (1-based). Returns 0 for a non-retrying policy. */
  delayMs: (attempt: number) => number;
  /** The calm line shown in the message flow while the retry is pending. */
  recoveringMessage: string;
  /** When set, the line counts down: the whole seconds left until the retry. */
  countdownMessage?: (secondsLeft: number) => string;
}

/** Genuinely stuck: show the error card, let the user decide. */
function terminal(kind: string): LangyRecoveryPolicy {
  return {
    kind,
    disposition: "terminal",
    retry: false,
    attempts: 0,
    delayMs: () => 0,
    recoveringMessage: "",
  };
}

/**
 * Blocked on a human, not on a fault.
 */
function awaitingUser(kind: string): LangyRecoveryPolicy {
  return {
    kind,
    disposition: "awaiting-user",
    retry: false,
    attempts: 0,
    delayMs: () => 0,
    recoveringMessage: "",
  };
}

/** A fixed schedule of waits — index 0 is the wait before attempt 1. */
function schedule(waits: readonly number[]): (attempt: number) => number {
  return (attempt) => waits[Math.min(Math.max(attempt, 1), waits.length) - 1]!;
}

/**
 * The first wait for a worker restart is not "as fast as possible" on purpose. The
 * conversation fold is projected asynchronously off the event log, and the chat route's
 * busy-guard 409s while it still reads `running`.
 */
const WORKER_RESTART_WAITS = [1_500, 4_000] as const;

/** A timeout is expensive to repeat — one more go, then hand it to the user. */
const TIMEOUT_WAITS = [2_000] as const;

/** A failed spawn is usually transient; give it a moment and one more go. */
const SPAWN_RETRY_WAITS = [2_000, 6_000] as const;

/** A busy or unreachable agent: each wait is longer than the last. */
const BUSY_RETRY_WAITS = [5_000, 10_000, 20_000] as const;

function counting({ waits, say }: { waits: readonly number[]; say: string }) {
  return {
    attempts: waits.length,
    delayMs: schedule(waits),
    recoveringMessage: `${say} Trying again shortly…`,
    countdownMessage: (secondsLeft: number) => `${say} Trying again in ${secondsLeft}s…`,
  };
}

const POLICIES: Record<string, LangyRecoveryPolicy> = {
  // A deploy drained the worker mid-turn. Nothing was lost — the user's message
  // is already on record and the answer had not been finalized. This is the one
  // failure the user should never even have to acknowledge.
  langy_worker_restarting: {
    kind: "langy_worker_restarting",
    disposition: "auto",
    retry: true,
    attempts: WORKER_RESTART_WAITS.length,
    delayMs: schedule(WORKER_RESTART_WAITS),
    recoveringMessage: "Langy restarted — picking up where it left off…",
  },

  // The turn blew its budget. Worth exactly one more go: if the question is
  // genuinely too big, a second timeout is 2 more minutes of the user's life,
  // and the card's copy already tells them to narrow the ask.
  langy_turn_timeout: {
    kind: "langy_turn_timeout",
    disposition: "auto",
    retry: true,
    attempts: TIMEOUT_WAITS.length,
    delayMs: schedule(TIMEOUT_WAITS),
    recoveringMessage: "Taking another run at that…",
  },

  // The worker STOPPED and the control plane already exhausted its own recovery: the
  // liveness sweep re-dispatched the silent turn across its whole grace budget (or the
  // manager watched the worker's stream die) and it never came back.
  langy_worker_stopped: terminal("langy_worker_stopped"),

  // The worker finished but its answer never reached the control plane: resending reruns it.
  langy_turn_result_undelivered: terminal("langy_turn_result_undelivered"),

  // The agent reported its own failure — deterministic (e.g. the provider
  // rejected its LLM call), so an auto-retry would just fail the same way
  // behind a spinner. The user gets the card and decides.
  langy_agent_errored: terminal("langy_agent_errored"),

  // A turn on an aggregate project, which takes no writes: the identical turn is refused
  // identically for as long as the project is an aggregate, so there is nothing to retry.
  aggregate_project_is_read_only: terminal("aggregate_project_is_read_only"),

  // A spawn that failed is usually transient (a slow skill install, a readiness
  // timeout under load) and the next one succeeds. Retry it here, bounded — the
  // SERVER cannot, because the spawn it would retry is the one that just died.
  langy_worker_spawn_failed: {
    kind: "langy_worker_spawn_failed",
    disposition: "auto",
    retry: true,
    attempts: SPAWN_RETRY_WAITS.length,
    delayMs: schedule(SPAWN_RETRY_WAITS),
    recoveringMessage: "Langy is starting up…",
  },

  // A rate limit or a temporary failure: a quiet line counts down to the retry
  // (specs/langy/langy-turn-recovery.feature). Waits grow; once spent, the card.
  langy_agent_unavailable: {
    kind: "langy_agent_unavailable",
    disposition: "auto",
    retry: true,
    ...counting({ waits: BUSY_RETRY_WAITS, say: "Langy is temporarily unavailable." }),
  },
  langy_agent_at_capacity: {
    kind: "langy_agent_at_capacity",
    disposition: "auto",
    retry: true,
    ...counting({ waits: BUSY_RETRY_WAITS, say: "Langy is busy right now." }),
  },

  // TERMINAL. The opencode session backing this turn is gone; the manager
  // recycles the worker and the next turn gets a fresh session. Re-driving the
  // SAME turn walks straight back into the same wall. The user sends again — a
  // new turn, a new session — and the card says exactly that.
  langy_agent_session_lost: terminal("langy_agent_session_lost"),

  // Not turn failures — the conversation itself is gone or isn't theirs.
  // Retrying cannot change either fact.
  langy_conversation_not_found: terminal("langy_conversation_not_found"),
  langy_conversation_not_owned: terminal("langy_conversation_not_owned"),

  // NOT a failure and NOT a dead end: Langy needs GitHub and the user hasn't connected
  // it.
  langy_github_not_connected: awaitingUser("langy_github_not_connected"),

  // GitHub access exists but the app installation doesn't cover the repository
  // the agent reached for. Deterministic — the identical request 404s
  // identically — so no auto-retry: the explainer's card points the user at
  // granting the app access, and they resend once it's granted.
  langy_github_repo_not_accessible: terminal("langy_github_repo_not_accessible"),

  // Turn-START rejections from the control plane (LangyTurnService), not worker
  // failures: they reach the browser as coded TRPCErrors from the create/continue
  // mutations.
  langy_model_not_configured: terminal("langy_model_not_configured"),
  langy_model_not_allowed: terminal("langy_model_not_allowed"),

  // The same wall, found later: the turn started because the model passed the
  // allowlist, and the gateway then answered that no provider serves it. The
  // explainer re-keys that reason chain to this kind. Deterministic in the way
  // that matters — the identical turn asks for the identical model and gets the
  // identical answer — so the card offers the model settings and no retry.
  langy_model_unavailable: terminal("langy_model_unavailable"),
  langy_egress_misconfigured: terminal("langy_egress_misconfigured"),
  langy_insufficient_scope: terminal("langy_insufficient_scope"),
  langy_turn_in_progress: terminal("langy_turn_in_progress"),

  // Throttled by the per-user message limit.
  langy_rate_limited: terminal("langy_rate_limited"),

  // Codex (sign-in-with-OpenAI). Both TERMINAL: an auto-retry re-drives the SAME
  // failure.
  langy_codex_session_expired: terminal("langy_codex_session_expired"),
  langy_codex_plan_limit: terminal("langy_codex_plan_limit"),

  // Unhandled. We do not know what we would be retrying INTO, so we don't.
  unknown: terminal("unknown"),
};

/** The kinds with an explicit, deliberate policy. Pinned by the unit test. */
export const LANGY_RECOVERY_POLICIES: Readonly<Record<string, LangyRecoveryPolicy>> = POLICIES;

/**
 * The policy for an error kind. Anything unrecognised — including a kind the
 * backend adds tomorrow — is terminal, never retried.
 */
export function langyRecoveryPolicy(kind: string): LangyRecoveryPolicy {
  return POLICIES[kind] ?? terminal(kind);
}

/**
 * Whether THIS failure, in THIS turn, may be re-driven automatically.
 */
export function canAutoRecover({
  kind,
  attemptsUsed,
  sideEffectsObserved,
}: {
  kind: string;
  /** Auto-retries already spent on this failure chain (0 on the first failure). */
  attemptsUsed: number;
  /** Did the failed turn already run a project-mutating tool? */
  sideEffectsObserved: boolean;
}): boolean {
  if (sideEffectsObserved) return false;
  const policy = langyRecoveryPolicy(kind);
  return policy.retry && attemptsUsed < policy.attempts;
}

/**
 * Tool names that CHANGE something.
 */
const MUTATING_TOOL_PREFIXES = ["create_", "update_", "delete_", "run_"] as const;
const MUTATING_TOOL_NAMES = new Set(["bash", "write", "edit", "patch", "multiedit"]);

/** Whether a tool call, by name, may have changed the project. */
export function isMutatingLangyTool(toolName: string): boolean {
  const name = toolName
    .trim()
    .toLowerCase()
    .replace(/^tool-/, "");
  if (MUTATING_TOOL_NAMES.has(name)) return true;
  const touchesGithub = name.includes("github") || name.includes("pull_request");
  if (touchesGithub) return true;
  return MUTATING_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Every kind the explainer knows about — the guard test's input set. */
export const RECOVERY_POLICY_KINDS = [...KNOWN_LANGY_ERROR_KINDS, "unknown"] as const;
