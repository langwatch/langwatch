/**
 * Experiment installed the way the worker installs it, over the memory tier and
 * real peer resolution, no queue; the live tier where a row's ClickHouse shape is the claim.
 * @vitest-environment node
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { AnnotationApi } from "@langwatch/annotation-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  ClickHouseQueryClient,
  type InsertRequest,
  type QueryDriver,
  type QueryResult,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  EventSourcing,
  InMemoryProcessStore,
  type ReplayEventSource,
  ReplayService,
} from "@langwatch/eventing";
import { IDLE_REPLAY_CLAIMS_INDEX } from "@langwatch/eventing/testing";
import { ExperimentApi } from "@langwatch/experiment-contract";
import type { ModelCost, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApp } from "@langwatch/process";
import { memoryStores, type StoresMemberSource } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import type { TraceApi } from "@langwatch/trace-contract";
import { isMigrationStep, type MigrationStepReport } from "@langwatch/upgrade/step";
import {
  parseStudioWorkflow,
  type WorkflowApi,
  type WorkflowVersion,
  type WorkflowWithVersion,
} from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { EXPERIMENT_RUN_STATE_PROJECTION_NAME } from "../../eventing/experiment-run-state.projection.ts";
import {
  EXPERIMENT_RUN_STATE_RESTAMP_STEP,
  experimentProcessModule,
} from "../../experiment.module.ts";
import { EXPERIMENT_RUN_EVENT_TYPES } from "../../rules/experiment-run-event-types.rules.ts";

/** A ClickHouse that holds no rows: every read answers empty, every write is kept. */
class EmptyDriver implements QueryDriver {
  readonly inserts: InsertRequest[] = [];

  execute<Row>(): Promise<QueryResult<Row>> {
    return Promise.resolve({ rows: [] });
  }

  insert(request: InsertRequest): Promise<void> {
    this.inserts.push(request);
    return Promise.resolve();
  }

  command(): Promise<void> {
    return Promise.resolve();
  }
}

const customCost: ModelCost = {
  id: "cost_1",
  organizationId: "organization_1",
  projectId: "project_1",
  scopeType: "PROJECT",
  scopeId: "project_1",
  model: "my-fine-tune",
  regex: "^my-fine-tune$",
  inputCostPerToken: 0.001,
  outputCostPerToken: 0.002,
  cacheReadCostPerToken: null,
  cacheCreationCostPerToken: null,
  cacheCreation1hCostPerToken: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

type Discovery = { eventTypes: readonly string[]; sinceMs?: number };

/** The run event log, empty of aggregates, recording what the replay engine asks it. */
class RecordingRunLog implements ReplayEventSource {
  readonly discoveries: Discovery[] = [];

  async discoverAffectedAggregates(input: Discovery) {
    this.discoveries.push({ eventTypes: input.eventTypes, sinceMs: input.sinceMs });
    return [];
  }
  async countEventsForAggregates() {
    return 0;
  }
  async getBoundedCutoffs() {
    return { cutoffs: new Map(), occurredAtBounds: undefined };
  }
  async streamEventsForAggregates() {
    return { eventsApplied: 0 };
  }
  async loadAggregateEvents() {
    return [];
  }
}

const RETAINED = { traces: 91, scenarios: 63, experiments: 126 };

/** The live tier over held clients: an empty ClickHouse, a Postgres and Redis unread at boot. */
function liveStores(driver: EmptyDriver): StoresMemberSource {
  const clients: Record<string, unknown> = {
    prisma: createApiFixture<PrismaClient>({}, "prisma (unused at boot)"),
    clickhouse: new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver }),
    redis: memoryRedisDouble(),
  };
  return { tier: "live", order: Object.keys(clients), read: (name) => clients[name] };
}

async function bootWorker({
  workflow = createApiFixture<WorkflowApi>({}),
  live = false,
  replaySource,
}: { workflow?: WorkflowApi; live?: boolean; replaySource?: ReplayEventSource } = {}) {
  let retentionReads = 0;
  const driver = new EmptyDriver();
  const eventing = new EventSourcing({
    enabled: false,
    participation: "consume",
    processStore: InMemoryProcessStore.createForTesting(),
    ...(replaySource === undefined
      ? {}
      : {
          replayEngine: () => ({
            service: new ReplayService({
              claims: IDLE_REPLAY_CLAIMS_INDEX,
              eventSource: replaySource,
              redis: memoryRedisDouble({
                script: { hdel: async () => 0, hlen: async () => 0, lpush: async () => 0 },
              }),
            }),
            close: async () => void 0,
          }),
        }),
  });
  const runtime = await createApp({ role: "worker" })
    .withModules([experimentProcessModule])
    .withStores(live ? liveStores(driver) : memoryStores())
    .withEventing(eventing)
    .withConfig({
      experiment: {
        foldCacheTtlSeconds: 300,
        blockLocalHttpCalls: false,
        allowedProxyHosts: [],
        runConcurrency: 10,
        projectCellBudget: 24,
        globalCellBudget: undefined,
        publicBaseUrl: undefined,
        legacyPublicBaseUrl: undefined,
        isSaas: false,
      },
    })
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .provide({
      workflow,
      dataset: createApiFixture<DatasetApi>({}),
      monitor: createApiFixture<MonitorApi>({}),
      agent: createApiFixture<AgentApi>({}),
      annotation: createApiFixture<AnnotationApi>({}),
      evaluator: createApiFixture<EvaluatorApi>({}),
      prompt: createApiFixture<PromptApi>({}),
      authz: createApiFixture<AuthzApi>({}),
      presence: createApiFixture<PresenceApi>({}),
      project: createApiFixture<ProjectApi>({}),
      entitlement: createApiFixture<EntitlementApi>({}),
      evaluation: createApiFixture<EvaluationApi>({}),
      "api-key": createApiFixture<ApiKeyApi>({}),
      "stored-object": createApiFixture<StoredObjectApi>({}),
      trace: createApiFixture<TraceApi>({}),
      "model-provider": createApiFixture<ModelProviderApi>({
        listCosts: () => Promise.resolve([customCost]),
      }),
      "data-retention": createApiFixture<DataRetentionApi>({
        getPlatformDefaultRetentionDays: () => {
          retentionReads += 1;
          return 49;
        },
        getRetentionDays: async ({ category }) => RETAINED[category],
        getResolvedForProject: async () => RETAINED,
      }),
    })
    .boot();
  return { runtime, eventing, driver, retentionReads: () => retentionReads };
}

describe("experiment installed in the worker", () => {
  /** @scenario "The worker registers the run pipeline from experiment's own declaration" */
  /** @scenario "The worker mounts the pipeline rather than being handed one" */
  it("registers experiment_run_processing from its own declaration", async () => {
    const { runtime, eventing } = await bootWorker();

    try {
      const pipelines = eventing.definitions.map((definition) => definition.metadata.name);
      expect(pipelines).toContain("experiment_run_processing");
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "Deploy rebuilds every run's summary row from its events with the tenant's retention" */
  it("declares a background refold of the run state lane, from the start of the log", async () => {
    const log = new RecordingRunLog();
    const { runtime } = await bootWorker({ replaySource: log });

    try {
      const step = runtime
        .migrationSteps(isMigrationStep)
        .find((candidate) => candidate.id === EXPERIMENT_RUN_STATE_RESTAMP_STEP);
      const saved: MigrationStepReport[] = [];
      const report = await step?.run({
        checkpoint: { resumeFrom: null, save: async ({ report }) => void saved.push(report) },
        dryRun: false,
        signal: new AbortController().signal,
        log: { info: () => undefined, warn: () => undefined },
      });

      expect(step).toMatchObject({ kind: "data", mode: "background", needsOldWritersGone: true });
      expect(report).toMatchObject({
        lane: EXPERIMENT_RUN_STATE_PROJECTION_NAME,
        aggregatesReplayed: 0,
      });
      expect(log.discoveries[0]?.sinceMs ?? 0).toBe(0);
      expect(log.discoveries[0]?.eventTypes).toEqual(
        expect.arrayContaining([
          EXPERIMENT_RUN_EVENT_TYPES.STARTED,
          EXPERIMENT_RUN_EVENT_TYPES.COMPLETED,
        ]),
      );
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "Building the run pipeline reads no retention from its peer" */
  it("reads no retention from its peer while the pipeline is built", async () => {
    const { runtime, retentionReads } = await bootWorker();

    try {
      expect(retentionReads()).toBe(0);
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "The run pipeline declares each tenant's retention from data retention" */
  it("declares each tenant's retention on experiment_run_processing", async () => {
    const { runtime, eventing } = await bootWorker();

    try {
      const pipeline = eventing.definitions.find(
        (definition) => definition.metadata.name === "experiment_run_processing",
      );
      await expect(
        pipeline?.open((definition) => definition.retentionPolicyResolver?.resolve("project_1")),
      ).resolves.toEqual(RETAINED);
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "A DSPy step is stamped with its tenant's traces retention" */
  it("stamps a DSPy step with the tenant's traces retention, not a fixed one", async () => {
    const { runtime, driver } = await bootWorker({ live: true });

    try {
      await runtime.service(ExperimentApi).upsertDspyStep({
        tenantId: "project_1",
        experimentId: "experiment_1",
        runId: "run_1",
        stepIndex: "0",
        score: 0.5,
        label: "score",
        optimizerName: "MIPROv2",
        optimizerParameters: {},
        predictors: [],
        examples: [],
        llmCalls: [],
        createdAt: 1_000,
        insertedAt: 1_100,
        updatedAt: 1_200,
      });

      expect(driver.inserts.flatMap((insert) => insert.rows)).toEqual([
        expect.objectContaining({ _retention_days: RETAINED.traces }),
      ]);
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "The optimizer log prices against the project's cost rules and the static catalogue" */
  it("lists the project's custom cost rules ahead of the static catalogue", async () => {
    const { runtime } = await bootWorker();

    try {
      const rates = await runtime.service(ExperimentApi).listModelCosts({ projectId: "project_1" });

      expect(rates[0]).toEqual({
        model: "my-fine-tune",
        regex: "^my-fine-tune$",
        inputCostPerToken: 0.001,
        outputCostPerToken: 0.002,
        cacheReadCostPerToken: undefined,
        cacheCreationCostPerToken: undefined,
        cacheCreation1hCostPerToken: undefined,
      });
      expect(rates.length).toBeGreaterThan(1);
    } finally {
      await runtime.stop();
    }
  });

  describe("when the legacy wizard writes its workflow", () => {
    const caller = { id: "user_1" };
    const dsl = parseStudioWorkflow({
      spec_version: "1.4",
      name: "Draft 1 - Workflow",
      icon: "x",
      description: "x",
      version: "1",
      nodes: [],
      edges: [],
      state: {},
    });
    const version: WorkflowVersion = {
      id: "version_1",
      workflowId: "workflow_1",
      projectId: "project_1",
      version: "1",
      autoSaved: false,
      commitMessage: "Autosaved",
      authorId: caller.id,
      parentId: null,
      dsl,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const created: WorkflowWithVersion = {
      id: "workflow_1",
      projectId: "project_1",
      name: dsl.name,
      icon: dsl.icon,
      description: dsl.description,
      latestVersionId: version.id,
      currentVersionId: version.id,
      publishedId: null,
      publishedById: null,
      copiedFromWorkflowId: null,
      isEvaluator: false,
      isComponent: false,
      archivedAt: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      currentVersion: version,
    };

    /** @scenario "A new wizard experiment's first save creates its workflow with one version" */
    it("creates the workflow with its prepared graph as version one, as the caller", async () => {
      const prepared = { ...dsl, description: "prepared" };
      const create = vi.fn(async () => ({ workflow: created, version }));
      const saveStudioVersion = vi.fn(async () => version);
      const { runtime } = await bootWorker({
        workflow: createApiFixture<WorkflowApi>({
          prepareStudioDsl: async () => prepared,
          create,
          saveStudioVersion,
        }),
      });

      try {
        await expect(
          runtime
            .service(ExperimentApi)
            .createWorkflow(
              { projectId: "project_1", dsl, commitMessage: "Autosaved", autoSaved: true },
              caller,
            ),
        ).resolves.toEqual({ id: "workflow_1" });
        expect(create).toHaveBeenCalledWith(
          { projectId: "project_1", dsl: prepared, commitMessage: "Autosaved", autoSaved: true },
          caller,
        );
        expect(saveStudioVersion).not.toHaveBeenCalled();
      } finally {
        await runtime.stop();
      }
    });

    it("saves a later version through the Studio's own save, as the caller", async () => {
      const saveStudioVersion = vi.fn(async () => version);
      const { runtime } = await bootWorker({
        workflow: createApiFixture<WorkflowApi>({ saveStudioVersion }),
      });
      const input = {
        projectId: "project_1",
        workflowId: "workflow_1",
        dsl,
        autoSaved: true,
        commitMessage: "Autosaved",
        setAsLatestVersion: true,
      };

      try {
        await runtime.service(ExperimentApi).saveWorkflowVersion(input, caller);
        expect(saveStudioVersion).toHaveBeenCalledWith(input, caller);
      } finally {
        await runtime.stop();
      }
    });
  });
});
