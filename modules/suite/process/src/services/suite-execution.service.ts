import { LimitExceededError } from "@langwatch/enterprise-licensing-contract";
import { createLogger } from "@langwatch/observability";
import {
  type QueueSimulationRunInput,
  type ResolvedRunModels,
  type RunActor,
  type RunEvaluators,
  type RunTargetDeclarations,
  type ScenarioRunConfig,
  type ScenarioApi,
  ScenarioBatchStoppedError,
} from "@langwatch/scenario-contract";
import type {
  SuiteRunParameters,
  SuiteRunQueuedRun,
  SuiteRunResult,
  SuiteTarget,
} from "@langwatch/suite-contract";
import { getSuiteSetId, hasParameterOverrides, targetKeyOf } from "@langwatch/suite-contract";
import { nowInstant } from "@langwatch/time";

import { type SuiteExecution, type SuiteRunCommands } from "../app/suite.app.ts";
import { deriveBatchRunId, deriveScenarioRunId } from "../rules/suite-run-identity.rules.ts";
import type { SuiteRunModelsResolver } from "./suite-run-models.service.ts";
import type { SuiteRunTeardownResolver } from "./suite-run-teardown.service.ts";

const logger = createLogger("langwatch:suite-run:service");

/** What a run the plan's run cap refused to queue closes with. */
export const CAP_REFUSED_RUN_ERROR = "The plan's monthly scenario run cap refused this run.";
export const CANCELLED_BEFORE_START_ERROR = "The suite run was cancelled before this run started.";

/** Everything one suite run needs, resolved by the caller before it starts. */
type SuiteExecutionRequest = {
  suiteId: string;
  projectId: string;
  activeScenarioIds: string[];
  scenarioNames: Map<string, string>;
  scenarioVersions: Map<string, number>;
  scenarioConfigs: ScenarioRunConfig[];
  activeTargets: SuiteTarget[];
  /** What each target's own agent declares, by reference id; absent declares none. */
  targetDeclarations?: ReadonlyMap<string, RunTargetDeclarations>;
  repeatCount: number;
  skippedArchived: SuiteRunResult["skippedArchived"];
  idempotencyKey: string;
  batchRunId?: string;
  parameters?: SuiteRunParameters;
  note?: string;
  /** Who started the run; every run of the batch records it. */
  actor?: RunActor;
  /**
   * The simulation models the plan was configured with. Stamped onto every run so the run
   * dialog can read a configuration back off the runs and not only off the plan row.
   */
  simulatorModel?: string | null;
  judgeModel?: string | null;
  /** The plan's judge trace wait in ms, stamped on every run it queues. */
  traceQuietPeriodMs?: number | null;
  traceWaitTimeoutMs?: number | null;
  /** Queue this many runs only; the suite run's own events queue each next one as a slot frees. */
  maxParallel?: number;
};

/** One scenario, against one target, on one repeat. */
type SuiteExecutionItem = {
  scenarioId: string;
  target: SuiteTarget;
  repeat: number;
  scenarioRunId: string;
};

/** Everything building the batch's queue requests reads. */
type QueueRequestsInput = {
  input: SuiteExecutionRequest;
  items: SuiteExecutionItem[];
  batchRunId: string;
  setId: string;
  parameters: Map<string, Map<string, SuiteRunParameters>>;
  secrets: Map<string, Record<string, string>>;
};

/** What the service asks of the scenario owner: the run cap, run values and queueing each run. */
type SuiteExecutionScenarios = Pick<
  ScenarioApi,
  "assertSimulationRunAllowed" | "resolveRunParametersForScenarios" | "queueSimulationRun"
>;

/** One scenario's evaluators in a suite run: its test suite's, then the plan's own (§9 S2). */
export type SuiteRunEvaluatorsResolver = (params: {
  projectId: string;
  scenarioId: string;
  planId: string;
}) => Promise<RunEvaluators>;

/** Starts the suite run on its own pipeline, then has the scenario owner queue each run of it. */
export class SuiteExecutionService implements SuiteExecution {
  static create(input: {
    commands: SuiteRunCommands;
    scenarios: SuiteExecutionScenarios;
    /**
     * Reads, once per batch, the models each queued run really runs on. Absent in a context
     * with no model-default resolution behind it; the runs then record no resolved model, the
     * same as a run recorded before the field existed.
     */
    resolveRunModels?: SuiteRunModelsResolver;
    /** Pins each run's evaluators as it is queued; absent, scenario reads them when it queues. */
    resolveRunEvaluators?: SuiteRunEvaluatorsResolver;
    /** Reads which targets declare a teardown; absent, no capped run holds its slot for one. */
    resolveTeardowns?: SuiteRunTeardownResolver;
  }): SuiteExecutionService {
    return new SuiteExecutionService(input);
  }

  private readonly commands: SuiteRunCommands;
  private readonly scenarios: SuiteExecutionScenarios;
  private readonly resolveRunModels: SuiteRunModelsResolver | undefined;
  private readonly resolveRunEvaluators: SuiteRunEvaluatorsResolver | undefined;
  private readonly resolveTeardowns: SuiteRunTeardownResolver | undefined;

  private constructor(input: {
    commands: SuiteRunCommands;
    scenarios: SuiteExecutionScenarios;
    resolveRunModels?: SuiteRunModelsResolver;
    resolveRunEvaluators?: SuiteRunEvaluatorsResolver;
    resolveTeardowns?: SuiteRunTeardownResolver;
  }) {
    this.commands = input.commands;
    this.scenarios = input.scenarios;
    this.resolveRunModels = input.resolveRunModels;
    this.resolveRunEvaluators = input.resolveRunEvaluators;
    this.resolveTeardowns = input.resolveTeardowns;
  }

  async execute(input: SuiteExecutionRequest): Promise<SuiteRunResult> {
    // A plan past the run cap is refused whole, before its suite run starts.
    await this.scenarios.assertSimulationRunAllowed({ projectId: input.projectId });
    const { parameters, secrets } = await this.resolveParameters(input);
    // A caller that pinned the run's identity keeps it; everyone else gets the
    // identity their idempotency key and their configuration name, so a retry
    // of the same request is the same run rather than a second one.
    const batchRunId = input.batchRunId ?? deriveBatchRunId(input);
    const setId = getSuiteSetId(input.suiteId);
    const total = input.activeScenarioIds.length * input.activeTargets.length * input.repeatCount;

    logger.debug(
      { suiteId: input.suiteId, projectId: input.projectId, batchRunId, total },
      "Starting suite run",
    );

    const items = SuiteExecutionService.planItems({ input, batchRunId });
    // With runs in flight capped, every run travels whole on the start and the
    // suite run's own events queue each as a slot frees, so nothing is queued from here.
    const maxParallelPlan = input.maxParallel
      ? {
          maxParallel: input.maxParallel,
          runs: await this.planRuns({ input, items, batchRunId, setId, parameters, secrets }),
        }
      : undefined;

    await this.commands.startSuiteRun({
      tenantId: input.projectId,
      batchRunId,
      scenarioSetId: setId,
      suiteId: input.suiteId,
      total,
      scenarioIds: input.activeScenarioIds,
      targetIds: input.activeTargets.map((target) => target.referenceId),
      ...(maxParallelPlan ? { maxParallelPlan } : {}),
      idempotencyKey: input.idempotencyKey,
      occurredAt: nowInstant().epochMilliseconds,
    });

    // A run the queue refused has no run and never will, so it is reported
    // neither in the count nor in the list.
    const queuedItems = maxParallelPlan
      ? items
      : await this.queueAll({ input, items, batchRunId, setId, parameters, secrets });

    logger.debug(
      {
        suiteId: input.suiteId,
        batchRunId,
        itemCount: items.length,
        queuedCount: queuedItems.length,
      },
      "Suite run queued via event-sourcing",
    );

    return {
      batchRunId,
      setId,
      jobCount: queuedItems.length,
      skippedArchived: input.skippedArchived,
      items: queuedItems.map((item) => ({
        scenarioRunId: item.scenarioRunId,
        scenarioId: item.scenarioId,
        target: item.target,
        name: input.scenarioNames.get(item.scenarioId),
      })),
    };
  }

  /**
   * Run parameters per target, per scenario, with the secret-bearing ones kept apart so they
   * can be attached to the queued run rather than to its metadata.
   */
  private async resolveParameters(input: SuiteExecutionRequest): Promise<{
    parameters: Map<string, Map<string, SuiteRunParameters>>;
    secrets: Map<string, Record<string, string>>;
  }> {
    const parameters = new Map<string, Map<string, SuiteRunParameters>>();
    let secrets: Map<string, Record<string, string>> | undefined;

    for (const target of input.activeTargets) {
      const targetKey = targetKeyOf(target);
      if (parameters.has(targetKey)) {
        continue;
      }

      const resolved = await this.scenarios.resolveRunParametersForScenarios({
        scenarios: input.scenarioConfigs,
        values: { ...input.parameters, ...target.runParameters },
        ...input.targetDeclarations?.get(target.referenceId),
      });

      parameters.set(
        targetKey,
        new Map(resolved.map((item) => [item.scenarioId, item.parameters])),
      );
      secrets ??= new Map(
        resolved
          .filter((item) => Object.keys(item.secretParameters).length > 0)
          .map((item) => [item.scenarioId, item.secretParameters]),
      );
    }

    return { parameters, secrets: secrets ?? new Map() };
  }

  /**
   * One run per scenario, per target, per repeat — each one's id derived from
   * the batch it belongs to and the slot it occupies, so the same request
   * planned twice plans the same runs.
   */
  private static planItems({
    input,
    batchRunId,
  }: {
    input: SuiteExecutionRequest;
    batchRunId: string;
  }): SuiteExecutionItem[] {
    return input.activeScenarioIds.flatMap((scenarioId) =>
      input.activeTargets.flatMap((target, targetSlot) =>
        Array.from({ length: input.repeatCount }, (_, repeat) => ({
          scenarioId,
          target,
          repeat,
          scenarioRunId: deriveScenarioRunId({ batchRunId, scenarioId, targetSlot, repeat }),
        })),
      ),
    );
  }

  /** Each scenario's evaluators, read once per batch; one not read is left to scenario. */
  private async pinRunEvaluators({
    input,
  }: {
    input: SuiteExecutionRequest;
  }): Promise<Map<string, RunEvaluators>> {
    const resolve = this.resolveRunEvaluators;
    if (!resolve) return new Map();
    const read = await Promise.allSettled(
      input.activeScenarioIds.map((scenarioId) =>
        resolve({ projectId: input.projectId, scenarioId, planId: input.suiteId }),
      ),
    );
    return new Map(
      input.activeScenarioIds.flatMap((scenarioId, index) => {
        const outcome = read[index];
        if (outcome?.status === "fulfilled") return [[scenarioId, outcome.value] as const];
        logger.warn(
          { projectId: input.projectId, scenarioId, error: outcome?.reason },
          "Could not pin a suite run's evaluators; scenario reads them when it queues the run",
        );
        return [];
      }),
    );
  }

  /**
   * Settles rather than races: one scenario failing to queue must not strand
   * the rest of the suite. Answers the items that were queued.
   */
  private async queueAll(request: QueueRequestsInput): Promise<SuiteExecutionItem[]> {
    const { input, items, batchRunId } = request;
    const queueRequests = await this.queueRequests(request);
    const enqueued = await Promise.allSettled(
      queueRequests.map((queueRequest) => this.scenarios.queueSimulationRun(queueRequest)),
    );
    SuiteExecutionService.logRejected({ items, enqueued, suiteId: input.suiteId, batchRunId });
    // Stop all landed before these were queued: each closes as cancelled so the batch still
    // reaches its total and finishes.
    const stopped = items.filter((_, index) => isBatchStopped(enqueued[index]));
    if (stopped.length > 0) {
      await this.closeUnqueued({
        projectId: input.projectId,
        batchRunId,
        items: stopped,
        status: "CANCELLED",
        error: CANCELLED_BEFORE_START_ERROR,
        notQueued: true,
      });
    }
    // The cap crossed part way through: the queued runs stand, each refused slot closes as an error
    // so the batch still reaches its total, and the caller gets the refusal.
    const capRefusal = enqueued.find(isCapRefusal);
    if (capRefusal) {
      const refused = items.filter((_, index) => isCapRefusal(enqueued[index]));
      await this.closeUnqueued({
        projectId: input.projectId,
        batchRunId,
        items: refused,
        status: "ERROR",
        error: CAP_REFUSED_RUN_ERROR,
      });
      throw capRefusal.reason;
    }

    return items.filter((_, index) => enqueued[index]?.status === "fulfilled");
  }

  /** Every run in plan order, marked when its target declares a teardown its slot waits for. */
  private async planRuns(request: QueueRequestsInput): Promise<SuiteRunQueuedRun[]> {
    const { projectId, activeTargets } = request.input;
    const [runs, tearingDown] = await Promise.all([
      this.queueRequests(request),
      this.resolveTeardowns?.({ projectId, targets: activeTargets }) ?? new Set<string>(),
    ]);
    return runs.map((run) =>
      tearingDown.has(run.target.referenceId) ? { ...run, teardown: true } : run,
    );
  }

  /** What the scenario owner is asked to queue for each item, in plan order. */
  private async queueRequests({
    input,
    items,
    batchRunId,
    setId,
    parameters,
    secrets,
  }: QueueRequestsInput): Promise<QueueSimulationRunInput[]> {
    // Read before the first run is queued: every run of the batch says which
    // models it ran on, and the answer must not change part way through it.
    const resolvedModelsByScenarioId: Map<string, ResolvedRunModels> =
      (await this.resolveRunModels?.({
        projectId: input.projectId,
        scenarioIds: input.activeScenarioIds,
        plan: {
          simulatorModel: input.simulatorModel,
          judgeModel: input.judgeModel,
        },
      })) ?? new Map();
    const evaluatorsByScenarioId = await this.pinRunEvaluators({ input });

    return items.map((item) => {
      const targetKey = targetKeyOf(item.target);

      return {
        projectId: input.projectId,
        scenarioId: item.scenarioId,
        scenarioRunId: item.scenarioRunId,
        batchRunId,
        setId,
        name: input.scenarioNames.get(item.scenarioId),
        target: {
          type: item.target.type,
          referenceId: item.target.referenceId,
          ...(item.target.type === "prompt" && item.target.scenarioMappings
            ? { scenarioMappings: item.target.scenarioMappings }
            : {}),
        },
        targetKey,
        ...SuiteExecutionService.withTargetParameters(item.target.runParameters),
        parameters: parameters.get(targetKey)?.get(item.scenarioId) ?? {},
        secretParameters: secrets.get(item.scenarioId) ?? {},
        note: input.note,
        scenarioVersion: input.scenarioVersions.get(item.scenarioId),
        actor: input.actor,
        simulatorModel: input.simulatorModel,
        judgeModel: input.judgeModel,
        traceQuietPeriodMs: input.traceQuietPeriodMs,
        traceWaitTimeoutMs: input.traceWaitTimeoutMs,
        resolvedModels: resolvedModelsByScenarioId.get(item.scenarioId) ?? null,
        evaluators: evaluatorsByScenarioId.get(item.scenarioId),
      };
    });
  }

  private async closeUnqueued({
    projectId,
    batchRunId,
    items,
    status,
    error,
    notQueued,
  }: {
    projectId: string;
    batchRunId: string;
    items: readonly SuiteExecutionItem[];
    status: "ERROR" | "CANCELLED";
    error: string;
    notQueued?: true;
  }): Promise<void> {
    const occurredAt = nowInstant().epochMilliseconds;
    await Promise.all(
      items.map((item) =>
        this.commands.completeSuiteRunItem({
          tenantId: projectId,
          batchRunId,
          scenarioRunId: item.scenarioRunId,
          scenarioId: item.scenarioId,
          status,
          error,
          ...(notQueued ? { notQueued } : {}),
          occurredAt,
        }),
      ),
    );
  }

  /** A partial enqueue is otherwise invisible: the batch reads smaller with no record of why. */
  private static logRejected({
    items,
    enqueued,
    suiteId,
    batchRunId,
  }: {
    items: readonly SuiteExecutionItem[];
    enqueued: readonly PromiseSettledResult<unknown>[];
    suiteId: string;
    batchRunId: string;
  }): void {
    enqueued.forEach((result, index) => {
      if (result.status !== "rejected" || isBatchStopped(result)) return;
      logger.error(
        {
          suiteId,
          batchRunId,
          scenarioRunId: items[index]?.scenarioRunId,
          scenarioId: items[index]?.scenarioId,
          error: result.reason,
        },
        "Failed to queue a simulation run; it is left out of the batch",
      );
    });
  }

  /**
   * Only the target's OWN overrides. A target with none records the namespace
   * it always did, so a plain run is not told apart by an empty key.
   */
  private static withTargetParameters(runParameters: SuiteTarget["runParameters"]) {
    return hasParameterOverrides(runParameters) ? { targetParameters: runParameters } : {};
  }
}

function isBatchStopped(result: PromiseSettledResult<unknown> | undefined): boolean {
  return result?.status === "rejected" && result.reason instanceof ScenarioBatchStoppedError;
}

function isCapRefusal(
  result: PromiseSettledResult<unknown> | undefined,
): result is PromiseRejectedResult {
  return result?.status === "rejected" && result.reason instanceof LimitExceededError;
}
