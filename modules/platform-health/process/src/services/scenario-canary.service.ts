/** The scenario canary, ported from main's `health-probes/scenario-canary.service.ts`. */
import { createLogger } from "@langwatch/observability";
import { isTerminalStatus, type RunActor, type ScenarioApi } from "@langwatch/scenario-contract";
import type { SuiteApi } from "@langwatch/suite-contract";
import { nowInstant } from "@langwatch/time";

import { deriveProbeCause } from "../rules/probe-cause.rules.ts";
import {
  type CanaryConfig,
  type CanaryOutcome,
  type CanaryResult,
  type CanaryVerdict,
  classifyCanaryOutcome,
  isNamedLivePlan,
  parseRunPlanConfig,
  SCENARIO_CANARY_ATTEMPT_BUDGET_MS,
  SCENARIO_CANARY_POLL_INTERVAL_MS,
  SCENARIO_CANARY_TOTAL_BUDGET_MS,
} from "../rules/scenario-canary.rules.ts";

/** What the canary logs through; a test hands in its own capture. */
type CanaryLogger = Pick<ReturnType<typeof createLogger>, "info" | "warn" | "error">;

type LaunchConfig = CanaryConfig & Readonly<{ actor: RunActor | undefined }>;

type AttemptInput = Readonly<{
  config: LaunchConfig;
  hardDeadline: number;
  signal: AbortSignal | undefined;
}>;

type ScenarioCanaryPeers = Readonly<{
  scenarios: Pick<ScenarioApi, "launchRun" | "findScenarioRunData">;
  suites: Pick<SuiteApi, "listByIds" | "list">;
}>;

/** Bounds one boundary await by a real deadline, which the logical clock cannot move. */
type DeadlineRace = <T>(options: {
  ms: number;
  work: Promise<T>;
}) => Promise<{ timedOut: true } | { value: T }>;

export type CanaryClock = Readonly<{
  now: () => number;
  /** Ends early when `signal` aborts, so a canary whose request ended stops at once. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  raceDeadline: DeadlineRace;
}>;

const raceAgainstRealDeadline: DeadlineRace = ({ ms, work }) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  const settled = work.then((value) => ({ value }));
  void settled.catch(() => undefined);
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
};

const REAL_CLOCK: CanaryClock = {
  now: () => nowInstant().epochMilliseconds,
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    }),
  raceDeadline: raceAgainstRealDeadline,
};

const TIMED_OUT: CanaryVerdict = { healthy: false, reason: "timeout" };

/** Nobody reads the answer once the request ends, so it is not a failure to alert on. */
const INTERRUPTED: CanaryVerdict = { healthy: false, reason: "interrupted" };

/** Settles with `work`, or rejects as soon as `signal` aborts, so no wait outlives its request. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  if (signal.aborted) {
    // Nobody awaits `work` any more, so its own failure must not surface as unhandled.
    work.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const settle = () => signal.removeEventListener("abort", onAbort);
    work
      .then(resolve, reject)
      .finally(settle)
      .catch(() => undefined);
  });
}

/** Launches one run of a named plan, waits for its judge, retries once, and names what broke. */
export class ScenarioCanaryService {
  readonly #inFlight = new Map<string, Promise<CanaryOutcome>>();

  private constructor(
    private readonly peers: ScenarioCanaryPeers,
    private readonly clock: CanaryClock,
    private readonly logger: CanaryLogger,
  ) {}

  static create(options: {
    peers: ScenarioCanaryPeers;
    clock?: CanaryClock;
    logger?: CanaryLogger;
  }): ScenarioCanaryService {
    return new ScenarioCanaryService(
      options.peers,
      options.clock ?? REAL_CLOCK,
      options.logger ?? createLogger("langwatch:scenario-canary"),
    );
  }

  #logInterrupted(scenarioRunId: string | undefined): void {
    this.logger.warn({ scenarioRunId }, "Scenario canary stopped: its request ended");
  }

  /** `actor` is the probe's own key: the run starts as it, and nobody when it names no person. */
  async run({
    projectId,
    runPlanId,
    actor,
    signal,
  }: {
    projectId: string;
    runPlanId: string;
    actor: RunActor | undefined;
    /** The caller's request: once it ends (a shutdown, a monitor gone) nobody reads the answer. */
    signal?: AbortSignal | undefined;
  }): Promise<CanaryResult> {
    this.logger.info({ projectId, runPlanId }, "Running scenario canary health check");
    const hardDeadline = this.clock.now() + SCENARIO_CANARY_TOTAL_BUDGET_MS;
    const resolved = await this.#resolveConfig({ projectId, runPlanId, hardDeadline, signal });
    if ("failed" in resolved) return { healthy: false, reason: resolved.failed, durationMs: 0 };

    const key = `${projectId}/${resolved.runPlanId}`;
    if (this.#inFlight.has(key)) return { busy: true };
    const attempt = this.#runWithRetry({
      config: { ...resolved, actor },
      hardDeadline,
      signal,
    }).finally(() => {
      this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, attempt);
    return attempt;
  }

  async #resolveConfig(input: {
    projectId: string;
    runPlanId: string;
    hardDeadline: number;
    signal: AbortSignal | undefined;
  }): Promise<CanaryConfig | { failed: "timeout" | "run_failed" | "interrupted" }> {
    const { projectId, runPlanId, signal } = input;
    try {
      const raced = await this.clock.raceDeadline({
        ms: input.hardDeadline - this.clock.now(),
        work: untilAborted(this.#findRunPlan({ projectId, runPlanId }), signal),
      });
      if ("timedOut" in raced) {
        this.logger.error({ projectId, runPlanId }, "Scenario canary run plan lookup timed out");
        return { failed: "timeout" };
      }
      const config = parseRunPlanConfig(raced.value);
      if ("invalid" in config) {
        this.logger.error(
          { projectId, runPlanId, reason: config.invalid },
          "Scenario canary run plan invalid",
        );
        return { failed: "run_failed" };
      }
      return config;
    } catch (error) {
      if (signal?.aborted) {
        this.#logInterrupted(undefined);
        return { failed: "interrupted" };
      }
      this.logger.error({ error, projectId, runPlanId }, "Scenario canary run plan lookup failed");
      return { failed: "run_failed" };
    }
  }

  async #findRunPlan({ projectId, runPlanId }: { projectId: string; runPlanId: string }) {
    const byId = await this.peers.suites.listByIds({ projectId, ids: [runPlanId] });
    const hit = byId.find((suite) => isNamedLivePlan({ suite, runPlanId, by: "id" }));
    if (hit) return hit;
    const all = await this.peers.suites.list({ projectId });
    return all.find((suite) => isNamedLivePlan({ suite, runPlanId, by: "slug" }));
  }

  async #runWithRetry(attempt: AttemptInput): Promise<CanaryOutcome> {
    const startedAt = this.clock.now();
    const first = await this.#attempt(attempt);
    const settled =
      first.verdict.healthy || this.clock.now() >= attempt.hardDeadline || attempt.signal?.aborted
        ? first
        : await this.#attempt(attempt);
    return {
      ...settled.verdict,
      ...(settled.scenarioRunId ? { scenarioRunId: settled.scenarioRunId } : {}),
      durationMs: this.clock.now() - startedAt,
    };
  }

  async #attempt({
    config,
    hardDeadline,
    signal,
  }: AttemptInput): Promise<{ scenarioRunId?: string; verdict: CanaryVerdict }> {
    if (signal?.aborted) {
      this.#logInterrupted(undefined);
      return { verdict: INTERRUPTED };
    }
    const deadline = Math.min(this.clock.now() + SCENARIO_CANARY_ATTEMPT_BUDGET_MS, hardDeadline);
    let scenarioRunId: string | undefined;
    try {
      const queued = await this.clock.raceDeadline({
        ms: deadline - this.clock.now(),
        work: untilAborted(this.#launch(config), signal),
      });
      if ("timedOut" in queued) return { verdict: TIMED_OUT };
      scenarioRunId = queued.value;
      const verdict = await this.#poll({
        projectId: config.projectId,
        scenarioRunId,
        deadline,
        signal,
      });
      if (verdict === INTERRUPTED) this.#logInterrupted(scenarioRunId);
      return { scenarioRunId, verdict };
    } catch (error) {
      const withRun = scenarioRunId ? { scenarioRunId } : {};
      if (signal?.aborted) {
        this.#logInterrupted(scenarioRunId);
        return { ...withRun, verdict: INTERRUPTED };
      }
      this.logger.error(
        { error, scenarioRunId },
        "Scenario canary attempt failed to launch or read the run",
      );
      const cause = deriveProbeCause(error);
      return {
        ...withRun,
        verdict: { healthy: false, reason: "run_failed", ...(cause && { cause }) },
      };
    }
  }

  /** Polls the run until it is terminal, the attempt's deadline passes, or its request ends. */
  async #poll({
    projectId,
    scenarioRunId,
    deadline,
    signal,
  }: {
    projectId: string;
    scenarioRunId: string;
    deadline: number;
    signal: AbortSignal | undefined;
  }): Promise<CanaryVerdict> {
    while (this.clock.now() < deadline) {
      if (signal?.aborted) return INTERRUPTED;
      const read = await this.clock.raceDeadline({
        ms: deadline - this.clock.now(),
        work: untilAborted(
          this.peers.scenarios.findScenarioRunData({ projectId, scenarioRunId }),
          signal,
        ),
      });
      if ("timedOut" in read) break;
      if (read.value && isTerminalStatus(read.value.status)) {
        return classifyCanaryOutcome(read.value);
      }
      await this.clock.sleep(
        Math.min(SCENARIO_CANARY_POLL_INTERVAL_MS, deadline - this.clock.now()),
        signal,
      );
    }
    return TIMED_OUT;
  }

  async #launch({ projectId, scenarioId, target, actor }: LaunchConfig): Promise<string> {
    const { scenarioRunId } = await this.peers.scenarios.launchRun({
      projectId,
      scenarioId,
      target: { type: target.type, referenceId: target.referenceId },
      note: "scenario canary health check",
      actor,
    });
    return scenarioRunId;
  }
}
