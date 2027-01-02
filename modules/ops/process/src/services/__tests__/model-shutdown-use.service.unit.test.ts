/** Spec: modules/ops/specs/model-shutdown-mail.feature */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type {
  Evaluator,
  EvaluatorApi,
  EvaluatorOnDefaultModel,
} from "@langwatch/evaluator-contract";
import type { ModelProviderExecution } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import type { ModelShutdownUsePeers } from "../model-shutdown-use.service.ts";
import {
  evaluatorsWith,
  gatewayRunning,
  mailWorld,
  modelProvidersWith,
  monitorOn,
  projectOf,
  providerRow,
  ranOf,
  STOPPING_MODEL,
  usesOver,
} from "./model-shutdown-mail.fixture.ts";

type ListedMonitor = Awaited<ReturnType<MonitorApi["list"]>>[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const RUN_AT = Date.parse("2026-12-31T09:00:00Z");

/** ACME without its online evaluation, so only what a test adds is named. */
const noMonitors = createApiFixture<MonitorApi>({
  findEnabledOnModels: async () => [],
  list: async () => [],
});

/** The html of the email the run of 31 December 2026 sends, empty when it sends none. */
async function mailHtml({
  projects,
  peers,
}: {
  projects?: Parameters<typeof usesOver>[0]["projects"];
  peers: Partial<ModelShutdownUsePeers>;
}): Promise<string> {
  const { sent, runOn, findSkipped, findUnsent } = mailWorld({
    uses: usesOver({ projects, peers: { monitors: noMonitors, ...peers } }),
  });
  await runOn("2026-12-31");
  expect([findSkipped(), findUnsent()]).toEqual([undefined, undefined]);
  return sent[0]?.html ?? "";
}

const savedOn = (evaluatorId: string) => ({
  model: STOPPING_MODEL,
  projectId: "project_support",
  evaluatorId,
  isLatest: true,
  labels: [],
  otherLabels: [],
});

const promptOn = (promptId: string, name: string, overrides = {}) => ({
  model: STOPPING_MODEL,
  projectId: "project_support",
  promptId,
  name,
  isOrganizationWide: false,
  ...overrides,
});

const evaluatorRow = (id: string, name: string) => ({ id, name }) as Evaluator;

const refundCheck = {
  model: STOPPING_MODEL,
  projectId: "project_support",
  workflowId: "workflow_refund",
  isPinned: false,
  name: "Refund check",
};

const defaultPeers = ({
  lastRunAt,
  used,
  model = STOPPING_MODEL,
  threeAt = {},
}: {
  lastRunAt: number | null;
  used: readonly string[];
  model?: string;
  /** Which versions of evaluator three run on the default, and the one its evaluation pins. */
  threeAt?: Partial<EvaluatorOnDefaultModel> & { pinned?: string };
}): Partial<ModelShutdownUsePeers> => ({
  modelProviders: modelProvidersWith({
    countDefaultsByModel: async ({ models }) =>
      models.includes(model) ? [{ model, organizationId: "organization_acme", configs: 1 }] : [],
    findResolvedDefault: async ({ featureKey }) => ({
      model: featureKey.endsWith("embeddings") ? "openai/some-embedding" : model,
      source: "role_default",
      scope: "project",
    }),
  }),
  evaluators: evaluatorsWith({
    findOnDefaultModel: async () =>
      ["one", "two", "three", "four"].map((evaluatorId) => ({
        evaluatorId,
        isLatest: true,
        labels: [],
        otherLabels: [],
        ...(evaluatorId === "three" ? threeAt : {}),
      })),
  } satisfies Partial<EvaluatorApi>),
  evaluations: createApiFixture<EvaluationApi>({
    countEvaluatorOutcomes: async () => used.map(ranOf),
  }),
  monitors: createApiFixture<MonitorApi>({
    findEnabledOnModels: async () => [],
    list: async () => [
      {
        id: "monitor_three",
        enabled: used.length > 0,
        executionMode: "ON_MESSAGE",
        checkType: "langevals/llm_judge",
        evaluatorId: "three",
        evaluatorLabel: threeAt.pinned ?? null,
      } as ListedMonitor,
    ],
  }),
  topics: createApiFixture<TopicApi>({
    findDefaultEvaluations: async () => [],
    getClusteringStatus: async () => ({
      lastRequestedAt: null,
      lastRequestTrigger: null,
      lastRunAt,
      lastRunOutcome: null,
      lastRunMode: null,
      lastRunSkippedReason: null,
      lastRunErrorCode: null,
      isLastRunErrorUserActionable: false,
      lastRunTracesProcessed: 0,
      lastRunTopicsCount: 0,
      lastRunSubtopicsCount: 0,
      isInProgress: false,
      isRunInFlight: false,
      nextRunAt: null,
      topicsEvaluationId: null,
    }),
  }),
});

/** Each kind of thing the email lists, saved on the model and used, answered only when asked. */
const kinds: { kind: string; peersOn: (model: string) => Partial<ModelShutdownUsePeers> }[] = [
  {
    kind: "online evaluation",
    peersOn: (model) => ({
      monitors: createApiFixture<MonitorApi>({
        findEnabledOnModels: async ({ models }) =>
          models.includes(model) ? [monitorOn({ ownModels: [model] })] : [],
      }),
    }),
  },
  {
    kind: "published workflow",
    peersOn: (model) => ({
      workflows: createApiFixture<WorkflowApi>({
        findOnModels: async ({ models }) =>
          models.includes(model) ? [{ ...refundCheck, model }] : [],
      }),
    }),
  },
  {
    kind: "prompt",
    peersOn: (model) => ({
      prompts: createApiFixture<PromptApi>({
        findOnModels: async ({ models }) =>
          models.includes(model) ? [promptOn("prompt_summary", "claims-summary", { model })] : [],
      }),
      traces: createApiFixture<TraceApi>({ findUsedPromptIds: async () => ["prompt_summary"] }),
    }),
  },
  {
    kind: "evaluator",
    peersOn: (model) => ({
      evaluators: evaluatorsWith({
        findModelUses: async ({ models }) =>
          models.includes(model) ? [{ ...savedOn("evaluator_tone"), model }] : [],
        getAll: async () => [evaluatorRow("evaluator_tone", "Tone")],
      }),
      evaluations: createApiFixture<EvaluationApi>({
        countEvaluatorOutcomes: async () => [ranOf("evaluator_tone")],
      }),
    }),
  },
  {
    kind: "default model",
    peersOn: (model) => defaultPeers({ lastRunAt: RUN_AT - DAY_MS, used: ["one"], model }),
  },
];

const bareModel = STOPPING_MODEL.replace("openai/", "");
/** Every way not to call the model at OpenAI's own API. */
const routes: {
  route: string;
  model: string;
  rows: Record<string, Partial<ModelProviderExecution>>;
}[] = [
  {
    route: "an own address",
    model: STOPPING_MODEL,
    rows: { openai: { customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" } } },
  },
  {
    route: "a custom model at an own address",
    model: STOPPING_MODEL,
    rows: {
      openai: {
        customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" },
        customModels: [{ id: bareModel, label: "Ours", type: "chat" }],
      },
    },
  },
  { route: "a provider switched off", model: STOPPING_MODEL, rows: { openai: { enabled: false } } },
  { route: "no provider at all", model: STOPPING_MODEL, rows: {} },
  ...["azure", "bedrock", "vertex_ai"].map((provider) => ({
    route: provider,
    model: `${provider}/${bareModel}`,
    rows: { openai: {}, [provider]: { provider } },
  })),
];

/** The peers of a kind, with the project's provider rows as given. */
function peersThrough({
  peers,
  rows,
}: {
  peers: Partial<ModelShutdownUsePeers>;
  rows: Record<string, Partial<ModelProviderExecution>>;
}): Partial<ModelShutdownUsePeers> {
  const modelProviders = {
    ...modelProvidersWith(),
    ...peers.modelProviders,
    getExecutionProviders: async () =>
      Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, providerRow(row)])),
  };
  return { ...peers, modelProviders };
}

describe("what an email before a model shutdown names", () => {
  describe("given evaluators and prompts on the model", () => {
    /** @scenario "Only evaluators and prompts used in the last 30 days are named" */
    it("names the ones used in the last 30 days", async () => {
      const windows: { from: number; to: number }[] = [];

      const html = await mailHtml({
        peers: {
          evaluators: evaluatorsWith({
            findModelUses: async () => [savedOn("evaluator_tone"), savedOn("evaluator_old")],
            getAll: async () => [
              evaluatorRow("evaluator_tone", "Tone"),
              evaluatorRow("evaluator_old", "Forgotten check"),
            ],
          }),
          evaluations: createApiFixture<EvaluationApi>({
            countEvaluatorOutcomes: async ({ since, until }) => {
              windows.push({ from: since, to: until });
              return [ranOf("evaluator_tone")];
            },
          }),
          prompts: createApiFixture<PromptApi>({
            findOnModels: async () => [
              promptOn("prompt_summary", "claims-summary"),
              promptOn("prompt_old", "forgotten-prompt"),
            ],
          }),
          traces: createApiFixture<TraceApi>({
            findUsedPromptIds: async ({ from, to }) => {
              windows.push({ from, to });
              return ["claims-summary:4"];
            },
          }),
        },
      });

      expect(html).toContain("Tone");
      expect(html).toContain("claims-summary");
      expect(html).not.toContain("Forgotten check");
      expect(html).not.toContain("forgotten-prompt");
      const window = { from: RUN_AT - 30 * DAY_MS, to: RUN_AT };
      expect(windows).toEqual(windows.map(() => window));
    });
  });

  describe("given a prompt the whole organization can use", () => {
    const ownAddress = { customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" } };
    const sharedPromptHtml = (rows: Record<string, Partial<ModelProviderExecution>>) =>
      mailHtml({
        projects: [projectOf(), projectOf({ id: "project_other", name: "Other", slug: "other" })],
        peers: {
          modelProviders: modelProvidersWith({
            getExecutionProviders: async ({ projectId }) => ({
              openai: providerRow(rows[projectId]),
            }),
          }),
          prompts: createApiFixture<PromptApi>({
            findOnModels: async () => [
              promptOn("prompt_shared", "house-style", { isOrganizationWide: true }),
            ],
          }),
          traces: createApiFixture<TraceApi>({
            findUsedPromptIds: async ({ projectId }) =>
              projectId === "project_other" ? ["prompt_shared"] : [],
          }),
        },
      });

    /** @scenario "A prompt shared with the organization counts where another project runs it" */
    it("names it under its own project when another project ran it", async () => {
      const html = await sharedPromptHtml({ project_support: ownAddress });

      expect(html).toContain(
        'href="https://app.acme.test/support-agent/prompts?promptId=prompt_shared"',
      );
      expect(html).not.toContain(">Other<");
    });

    /** @scenario "A prompt shared with the organization counts where another project runs it" */
    it("leaves it out when the project that ran it calls an address of its own", async () => {
      expect(await sharedPromptHtml({ project_other: ownAddress })).toBe("");
    });
  });

  describe("given guardrails on the model", () => {
    /** @scenario "A guardrail a virtual key runs is listed without a run" */
    it("names the one a virtual key runs, and not the one nothing ran", async () => {
      const guardrail = (name: string) =>
        monitorOn({ monitorId: `monitor_${name}`, name, evaluatorId: name, isGuardrail: true });
      const html = await mailHtml({
        peers: {
          gateway: gatewayRunning("on-key"),
          monitors: createApiFixture<MonitorApi>({
            findEnabledOnModels: async () => [guardrail("on-key"), guardrail("unused")],
          }),
        },
      });

      expect(html).toContain(">on-key<");
      expect(html).not.toContain(">unused<");
    });
  });

  describe("given the runs of the last 30 days cannot be read", () => {
    /** @scenario "What needs no run is still named when the runs cannot be read" */
    it("names the online evaluation and the workflow, and logs the rest", async () => {
      const { logger, lines } = createTestLogger();
      const unreadable = () => Promise.reject(new Error("too large"));
      const { sent, runOn } = mailWorld({
        uses: usesOver({
          logger,
          peers: {
            evaluators: evaluatorsWith({ findModelUses: async () => [savedOn("evaluator_tone")] }),
            evaluations: createApiFixture<EvaluationApi>({ countEvaluatorOutcomes: unreadable }),
            traces: createApiFixture<TraceApi>({ findUsedPromptIds: unreadable }),
            workflows: createApiFixture<WorkflowApi>({ findOnModels: async () => [refundCheck] }),
            prompts: createApiFixture<PromptApi>({
              findOnModels: async () => [promptOn("prompt_summary", "claims-summary")],
            }),
          },
        }),
      });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toContain("Answer relevancy");
      expect(sent[0]?.html).toContain("Refund check");
      expect(sent[0]?.html).not.toContain("claims-summary");
      expect(lines.findLine("warn", "could not check which evaluators")).toMatchObject({
        organizationId: "organization_acme",
      });
    });
  });

  describe("given a published workflow on the model", () => {
    /** @scenario "A published workflow is named and has to be published again" */
    it("names it and says to publish it again", async () => {
      const asked: (boolean | undefined)[] = [];
      const html = await mailHtml({
        peers: {
          workflows: createApiFixture<WorkflowApi>({
            findOnModels: async ({ publishedOnly }) => {
              asked.push(publishedOnly);
              return [refundCheck];
            },
          }),
        },
      });

      expect(new Set(asked)).toEqual(new Set([true]));
      expect(html).toContain("https://app.acme.test/support-agent/studio/workflow_refund");
      expect(html).toContain("Publish a workflow again after you change it.");
      expect(html).not.toContain("An evaluator that stays on");
    });

    /** @scenario "A published workflow is named and has to be published again" */
    it("says to move the evaluator that stays on a version on the model", async () => {
      const html = await mailHtml({
        peers: {
          evaluators: evaluatorsWith({ findPinnedWorkflowVersionIds: async () => ["version_1"] }),
          workflows: createApiFixture<WorkflowApi>({
            findOnModels: async ({ pinnedVersionIds }) => [
              { ...refundCheck, isPinned: pinnedVersionIds.includes("version_1") },
            ],
          }),
        },
      });

      expect(html).toContain("Refund check");
      expect(html).toContain("An evaluator that stays on an older version of it");
    });
  });

  describe("given the project's default model shuts down", () => {
    /** @scenario "The default model is named with what runs on it" */
    it("names it with topic clustering and the evaluators used on it", async () => {
      const html = await mailHtml({
        peers: defaultPeers({ lastRunAt: RUN_AT - DAY_MS, used: ["one", "two"] }),
      });

      expect(html).toContain("(topic clustering and 3 evaluators without their own model use it)");
      expect(html).toContain("https://app.acme.test/settings/model-providers");
    });

    /** @scenario "An evaluation without a saved evaluator counts for the default model" */
    it("counts an older evaluation that names no model itself", async () => {
      const older = (id: string, row: Partial<ListedMonitor>) => {
        const judge: Partial<ListedMonitor> = {
          id,
          enabled: true,
          executionMode: "ON_MESSAGE",
          checkType: "langevals/llm_boolean",
          evaluatorId: null,
          parameters: { prompt: "Is it polite?" },
          ...row,
        };
        return judge as ListedMonitor;
      };
      const html = await mailHtml({
        peers: {
          ...defaultPeers({ lastRunAt: null, used: [] }),
          monitors: createApiFixture<MonitorApi>({
            findEnabledOnModels: async () => [],
            list: async () => [
              older("monitor_older", {}),
              older("monitor_own", { parameters: { model: "openai/gpt-6-luna" } }),
              older("monitor_rule", { checkType: "langevals/basic", parameters: {} }),
              older("monitor_off", { enabled: false }),
            ],
          }),
        },
      });

      expect(html).toContain("(1 evaluator without its own model uses it)");
    });

    /** @scenario "A guardrail a virtual key runs is listed without a run" */
    it("counts a guardrail on the default model that a virtual key runs", async () => {
      const peers = defaultPeers({ lastRunAt: null, used: [] });
      const html = await mailHtml({
        peers: {
          ...peers,
          gateway: gatewayRunning("three"),
          monitors: createApiFixture<MonitorApi>({
            findEnabledOnModels: async () => [],
            list: async () => [
              {
                id: "monitor_three",
                projectId: "project_support",
                enabled: true,
                executionMode: "AS_GUARDRAIL",
                checkType: "langevals/llm_judge",
                evaluatorId: "three",
              } as ListedMonitor,
            ],
          }),
        },
      });

      expect(html).toContain("(1 evaluator without its own model uses it)");
    });

    /** @scenario "An evaluator runs on the default model at the version its evaluation pins" */
    it.each([
      { version: "on the default", isLatest: false, labels: ["production"], runs: 3 },
      { version: "on its own model", isLatest: true, otherLabels: ["production"], runs: 2 },
    ])("counts $runs evaluators when the pinned version is $version", async (row) => {
      const { isLatest, labels = [], otherLabels = [], runs } = row;
      const threeAt = { isLatest, labels, otherLabels, pinned: "production" };

      const html = await mailHtml({
        peers: defaultPeers({ lastRunAt: null, used: ["one", "two"], threeAt }),
      });

      expect(html).toContain(`(${runs} evaluators without their own model use it)`);
    });

    /** @scenario "A default model that nothing runs on is not named" */
    it("does not name it when nothing ran on it lately", async () => {
      const html = await mailHtml({
        peers: defaultPeers({ lastRunAt: RUN_AT - 31 * DAY_MS, used: [] }),
      });

      expect(html).toBe("");
    });
  });

  describe.each(kinds)("given a $kind on the model", ({ peersOn }) => {
    it("names it when the project calls the provider's own API", async () => {
      const peers = peersThrough({ peers: peersOn(STOPPING_MODEL), rows: { openai: {} } });

      expect(await mailHtml({ peers })).toContain("Support agent");
    });

    /** @scenario "What calls OpenAI at a regional address is listed" */
    it("names it when OpenAI's EU address added the model as a custom one", async () => {
      const openai: Partial<ModelProviderExecution> = {
        customKeys: { OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
        customModels: [{ id: bareModel, label: bareModel, type: "chat" }],
      };
      const peers = peersThrough({ peers: peersOn(STOPPING_MODEL), rows: { openai } });

      expect(await mailHtml({ peers })).toContain("Support agent");
    });

    /** @scenario "Nothing on a model called through another provider or an own address is listed" */
    /** @scenario "Nothing on a provider that is switched off is listed" */
    it.each(routes)("leaves it out when the project calls it through $route", async (route) => {
      const peers = peersThrough({ peers: peersOn(route.model), rows: route.rows });

      expect(await mailHtml({ peers })).toBe("");
    });
  });
});
