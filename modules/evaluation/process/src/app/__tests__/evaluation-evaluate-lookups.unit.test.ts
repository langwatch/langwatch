import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { type BatchEvaluationEntry, type Dataset, DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
/**
 * @vitest-environment node
 * What the public evaluate doors read beyond the module, composed by the real
 * installer and answered by each owner's own `*Api`.
 * @see modules/evaluation/specs/evaluation-service.feature
 */
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorNotFoundError, EvaluatorApi } from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi, type MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { type Workflow, WorkflowApi, type WorkflowVersion } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { EVALUATION_TEST_CONFIG, installableEvaluation } from "./evaluation.fixture.ts";

const PROJECT_ID = "project-1";

const TOXICITY_MONITOR: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: PROJECT_ID,
  experimentId: null,
  evaluatorId: null,
  checkType: "azure/content_safety",
  name: "Toxicity",
  slug: "toxicity",
  executionMode: "AS_GUARDRAIL",
  enabled: false,
  preconditions: [],
  parameters: { severity: 3 },
  mappings: null,
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  evaluator: null,
};

async function boot({
  monitors = createApiFixture<MonitorApi>(),
  evaluators = createApiFixture<EvaluatorApi>(),
  modelProviders = createApiFixture<ModelProviderApi>(),
  workflows = createApiFixture<WorkflowApi>(),
  datasets = createApiFixture<DatasetApi>(),
  featureFlags = createApiFixture<FeatureFlagApi>(),
}: {
  monitors?: MonitorApi;
  evaluators?: EvaluatorApi;
  modelProviders?: ModelProviderApi;
  workflows?: WorkflowApi;
  datasets?: DatasetApi;
  featureFlags?: FeatureFlagApi;
} = {}) {
  const runtime = await bootInstalledProcess({
    role: "api",
    modules: [installableEvaluation],
    config: { evaluation: EVALUATION_TEST_CONFIG },
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: WorkflowApi, instance: workflows }),
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
      testPeer({ token: ModelProviderApi, instance: modelProviders }),
      testPeer({ token: FeatureFlagApi, instance: featureFlags }),
      testPeer({ token: EvaluatorApi, instance: evaluators }),
      testPeer({ token: MonitorApi, instance: monitors }),
      testPeer({ token: DatasetApi, instance: datasets }),
      testPeer({ token: InstantEvalJudgeApi, instance: createApiFixture<InstantEvalJudgeApi>() }),
      testPeer({ token: AnalyticsApi, instance: createApiFixture<AnalyticsApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: NotificationService, instance: createApiFixture<NotificationService>() }),
      testPeer({ token: StoredObjectApi, instance: createApiFixture<StoredObjectApi>() }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({ token: AnnotationApi, instance: createApiFixture<AnnotationApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({
        token: DataRetentionApi,
        instance: createApiFixture<DataRetentionApi>({
          getPlatformDefaultRetentionDays: () => 30,
        }),
      }),
    ],
  });

  return { runtime, evaluation: runtime.service(EvaluationApi) };
}

describe("given an evaluate call names a monitor by slug", () => {
  const monitors = createApiFixture<MonitorApi>({
    findBySlug: async ({ projectId, slug }) =>
      projectId === PROJECT_ID && slug === "toxicity" ? [TOXICITY_MONITOR] : [],
  });

  describe("when the project holds that monitor", () => {
    /** @scenario "An evaluate call reads the monitor it names by slug from the monitor module" */
    it("answers the monitor the evaluate doors read", async () => {
      const { runtime, evaluation } = await boot({ monitors });

      try {
        await expect(
          evaluation.findMonitorBySlug({ projectId: PROJECT_ID, slug: "toxicity" }),
        ).resolves.toEqual({
          id: "monitor-1",
          name: "Toxicity",
          checkType: "azure/content_safety",
          parameters: { severity: 3 },
          enabled: false,
          level: "trace",
          evaluatorId: null,
          evaluatorVersion: null,
          verdictEngine: null,
        });
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the project holds no monitor with that slug", () => {
    /** @scenario "An evaluate call reads the monitor it names by slug from the monitor module" */
    it("answers no monitor, so the slug is read as an evaluator type", async () => {
      const { runtime, evaluation } = await boot({ monitors });

      try {
        await expect(
          evaluation.findMonitorBySlug({ projectId: PROJECT_ID, slug: "langevals/exact_match" }),
        ).resolves.toBeNull();
      } finally {
        await runtime.stop();
      }
    });
  });
});

describe("given an evaluate call names a monitor that runs a saved evaluator", () => {
  function monitorOn({
    slug,
    evaluatorLabel,
    config = { evaluatorType: "langevals/exact_match", settings: { case_sensitive: true } },
  }: {
    slug: string;
    evaluatorLabel: string | null;
    config?: NonNullable<MonitorWithEvaluator["evaluator"]>["config"];
  }): MonitorWithEvaluator {
    return {
      ...TOXICITY_MONITOR,
      slug,
      checkType: "presidio/pii_detection",
      parameters: { severity: 3 },
      evaluatorId: "evaluator-1",
      evaluatorLabel,
      evaluator: {
        id: "evaluator-1",
        projectId: PROJECT_ID,
        name: "Pinned",
        slug: "pinned-evaluator",
        type: "evaluator",
        config,
        workflowId: null,
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        version: 2,
      },
    };
  }
  const bySlug = {
    pinned: monitorOn({ slug: "pinned", evaluatorLabel: "production" }),
    latest: monitorOn({ slug: "latest", evaluatorLabel: null }),
    // Settings saved at the top of config, which only an active recovery hands the judge.
    recovered: monitorOn({
      slug: "recovered",
      evaluatorLabel: "production",
      config: { evaluatorType: "langevals/exact_match", case_sensitive: true },
    }),
  };
  const monitors = createApiFixture<MonitorApi>({
    findBySlug: async ({ slug }) => {
      const monitor = bySlug[slug as keyof typeof bySlug];
      return monitor ? [monitor] : [];
    },
  });
  const featureFlags = createApiFixture<FeatureFlagApi>({ isEnabled: async () => false });
  const resolvedVersion = {
    checkType: "langevals/exact_match",
    parameters: { case_sensitive: true },
    evaluatorVersion: 2,
  };

  describe("when the label points at a version with another engine and settings", () => {
    /** @scenario "An evaluate call by monitor slug runs the labelled or latest evaluator version" */
    it("answers the labelled version's engine, settings and number", async () => {
      const { runtime, evaluation } = await boot({ monitors, featureFlags });

      try {
        await expect(
          evaluation.findMonitorBySlug({ projectId: PROJECT_ID, slug: "pinned" }),
        ).resolves.toMatchObject(resolvedVersion);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the monitor follows the evaluator's latest version", () => {
    /** @scenario "An evaluate call by monitor slug runs the labelled or latest evaluator version" */
    it("answers the latest version's engine, settings and number, as an online run does", async () => {
      const { runtime, evaluation } = await boot({ monitors, featureFlags });

      try {
        await expect(
          evaluation.findMonitorBySlug({ projectId: PROJECT_ID, slug: "latest" }),
        ).resolves.toMatchObject(resolvedVersion);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the settings-recovery flag cannot be read", () => {
    /** @scenario "An evaluate call by monitor slug still answers when the settings-recovery flag cannot be read" */
    it("answers the resolved version with recovery left active", async () => {
      const unreadable = createApiFixture<FeatureFlagApi>({
        isEnabled: async () => {
          throw new Error("flag store unreachable");
        },
      });
      const { runtime, evaluation } = await boot({ monitors, featureFlags: unreadable });

      try {
        await expect(
          evaluation.findMonitorBySlug({ projectId: PROJECT_ID, slug: "recovered" }),
        ).resolves.toMatchObject(resolvedVersion);
      } finally {
        await runtime.stop();
      }
    });
  });
});

describe("given an evaluate call names a saved evaluator", () => {
  const evaluators = createApiFixture<EvaluatorApi>({
    resolveForExecution: async ({ idOrSlug, projectId }) => {
      if (projectId !== PROJECT_ID || idOrSlug !== "my-judge") {
        throw new EvaluatorNotFoundError(idOrSlug);
      }

      return {
        evaluatorId: "evaluator-1",
        name: "My judge",
        checkType: "custom/workflow-1",
        requiredFields: ["input"],
        version: 3,
      };
    },
  });

  describe("when the project holds it", () => {
    /** @scenario "An evaluate call resolves a saved evaluator through the evaluator module" */
    it("answers what running it needs", async () => {
      const { runtime, evaluation } = await boot({ evaluators });

      try {
        await expect(
          evaluation.resolveSavedEvaluator({ projectId: PROJECT_ID, idOrSlug: "my-judge" }),
        ).resolves.toEqual({
          checkType: "custom/workflow-1",
          settings: {},
          name: "My judge",
          evaluatorId: "evaluator-1",
          evaluatorVersion: 3,
          requiredFields: ["input"],
          verdictEngine: null,
        });
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the project does not hold it", () => {
    /** @scenario "An evaluate call resolves a saved evaluator through the evaluator module" */
    it("refuses with the evaluator module's own code", async () => {
      const { runtime, evaluation } = await boot({ evaluators });

      try {
        await expect(
          evaluation.resolveSavedEvaluator({ projectId: PROJECT_ID, idOrSlug: "absent" }),
        ).rejects.toMatchObject({ code: "evaluator_not_found" });
      } finally {
        await runtime.stop();
      }
    });
  });
});

describe("given an evaluate call reads the project's default models", () => {
  const modelProviders = createApiFixture<ModelProviderApi>({
    findResolvedDefault: async ({ featureKey }) =>
      featureKey === "evaluator.create_default"
        ? { model: "anthropic/claude-sonnet", source: "role_default", scope: "project" }
        : null,
  });

  /** @scenario "An evaluate call reads the project's default models from the cascade" */
  it("answers the cascade's model, and nothing where the cascade sets none", async () => {
    const { runtime, evaluation } = await boot({ modelProviders });

    try {
      await expect(
        evaluation.findModelForFeature({
          projectId: PROJECT_ID,
          featureKey: "evaluator.create_default",
        }),
      ).resolves.toBe("anthropic/claude-sonnet");
      await expect(
        evaluation.findModelForFeature({
          projectId: PROJECT_ID,
          featureKey: "analytics.topic_clustering_embeddings",
        }),
      ).resolves.toBeNull();
    } finally {
      await runtime.stop();
    }
  });
});

describe("given an evaluate call's evaluator reported a cost", () => {
  /** @scenario "A public evaluate call writes its cost to the ledger" */
  it("records it under the id the call chose", async () => {
    const { runtime, evaluation } = await boot();

    try {
      await expect(
        evaluation.recordEvaluationCost({
          id: "cost_1",
          projectId: PROJECT_ID,
          costType: "TRACE_CHECK",
          costName: "Toxicity",
          referenceType: "CHECK",
          referenceId: "monitor-1",
          amount: 0.01,
          currency: "USD",
          extraInfo: { trace_id: "trace-1" },
        }),
      ).resolves.toEqual({ id: "cost_1" });
    } finally {
      await runtime.stop();
    }
  });
});

const JUDGE_VERSION: WorkflowVersion = {
  id: "version-1",
  workflowId: "workflow-1",
  projectId: PROJECT_ID,
  version: "1",
  autoSaved: false,
  commitMessage: "first",
  authorId: null,
  parentId: null,
  dsl: { name: "Judge", version: "1", nodes: [], edges: [] },
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const JUDGE_WORKFLOW: Workflow = {
  id: "workflow-1",
  projectId: PROJECT_ID,
  name: "Judge",
  icon: null,
  description: null,
  latestVersionId: "version-1",
  currentVersionId: "version-1",
  publishedId: "version-1",
  publishedById: null,
  copiedFromWorkflowId: null,
  isEvaluator: true,
  isComponent: false,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe("given an evaluate call names a custom workflow evaluator", () => {
  /** @scenario "An evaluate call reads the project's custom evaluators from the workflow module" */
  it("answers the project's published evaluator workflows", async () => {
    const workflows = createApiFixture<WorkflowApi>({
      findEvaluatorWorkflows: async ({ projectId }) =>
        projectId === PROJECT_ID ? [{ ...JUDGE_WORKFLOW, versions: [JUDGE_VERSION] }] : [],
    });
    const { runtime, evaluation } = await boot({ workflows });

    try {
      const [judge, ...rest] = await evaluation.listCustomEvaluators({ projectId: PROJECT_ID });

      expect(rest).toEqual([]);
      expect(judge).toMatchObject({
        id: "workflow-1",
        name: "Judge",
        versions: [{ id: "version-1", dsl: JUDGE_VERSION.dsl }],
      });
    } finally {
      await runtime.stop();
    }
  });
});

const GOLDEN_SET: Dataset = {
  id: "dataset-1",
  projectId: PROJECT_ID,
  name: "Golden set",
  slug: "golden-set",
  columnTypes: [{ name: "input", type: "string" }],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  archivedAt: null,
  mapping: null,
  useS3: false,
  s3RecordCount: null,
  contentLayout: "postgres",
  status: "ready",
  statusError: null,
  stagingKey: null,
  uploadFilename: null,
  rowCount: null,
  sizeBytes: null,
  chunkCount: null,
  chunkOffsets: null,
};

describe("given a dataset evaluation names a dataset by slug", () => {
  const written: BatchEvaluationEntry[] = [];
  const datasets = createApiFixture<DatasetApi>({
    findBySlug: async ({ projectId, slug }) =>
      projectId === PROJECT_ID && slug === "golden-set" ? [GOLDEN_SET] : [],
    createBatchEvaluation: async (entry) => {
      written.push(entry);
    },
  });

  /** @scenario "A dataset evaluation reads its dataset and writes its rows through the dataset module" */
  it("answers the dataset's id, and nothing for a slug the project does not hold", async () => {
    const { runtime, evaluation } = await boot({ datasets });

    try {
      await expect(
        evaluation.findDatasetBySlug({ projectId: PROJECT_ID, slug: "golden-set" }),
      ).resolves.toEqual({ id: "dataset-1" });
      await expect(
        evaluation.findDatasetBySlug({ projectId: PROJECT_ID, slug: "absent" }),
      ).resolves.toBeNull();
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "A dataset evaluation reads its dataset and writes its rows through the dataset module" */
  it("writes each scored entry as a batch-evaluation row", async () => {
    const { runtime, evaluation } = await boot({ datasets });
    const row = {
      id: "batch-1",
      experimentId: "experiment-1",
      projectId: PROJECT_ID,
      data: { input: "hello" },
      status: "processed",
      score: 1,
      passed: true,
      label: null,
      details: "",
      cost: 0,
      evaluation: "langevals/exact_match",
      datasetSlug: "golden-set",
      datasetId: "dataset-1",
    };

    try {
      await evaluation.recordDatasetEvaluationRow(row);

      expect(written).toEqual([row]);
    } finally {
      await runtime.stop();
    }
  });
});
