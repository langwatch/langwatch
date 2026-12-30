/** Spec: modules/ops/specs/model-shutdown-mail.feature */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import type { ModelShutdownUsePeers } from "../model-shutdown-use.service.ts";
import {
  evaluatorsWith,
  mailWorld,
  modelProvidersWith,
  projectOf,
  ranOf,
  STOPPING_MODEL,
  usesOver,
} from "./model-shutdown-mail.fixture.ts";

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
    /** @scenario "A prompt shared with the organization counts where another project runs it" */
    it("names it under its own project when another project ran it", async () => {
      const html = await mailHtml({
        projects: [projectOf(), projectOf({ id: "project_other", name: "Other", slug: "other" })],
        peers: {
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

      expect(html).toContain(
        'href="https://app.acme.test/support-agent/prompts?promptId=prompt_shared"',
      );
      expect(html).not.toContain(">Other<");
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
              return [
                {
                  model: STOPPING_MODEL,
                  projectId: "project_support",
                  workflowId: "workflow_refund",
                  name: "Refund check",
                },
              ];
            },
          }),
        },
      });

      expect(new Set(asked)).toEqual(new Set([true]));
      expect(html).toContain("https://app.acme.test/support-agent/studio/workflow_refund");
      expect(html).toContain("Publish a workflow again after you change it.");
    });
  });

  describe("given the project's default model shuts down", () => {
    const defaultPeers = ({
      lastRunAt,
      used,
    }: {
      lastRunAt: number | null;
      used: readonly string[];
    }): Partial<ModelShutdownUsePeers> => ({
      modelProviders: modelProvidersWith({
        countDefaultsByModel: async () => [
          { model: STOPPING_MODEL, organizationId: "organization_acme", configs: 1 },
        ],
        findResolvedDefault: async ({ featureKey }) => ({
          model: featureKey.endsWith("embeddings") ? "openai/some-embedding" : STOPPING_MODEL,
          source: "role_default",
          scope: "project",
        }),
      }),
      evaluators: evaluatorsWith({
        findOnDefaultModel: async () =>
          ["one", "two", "three", "four"].map((evaluatorId) => ({
            evaluatorId,
            name: evaluatorId,
            usesChatModel: true,
            usesEmbeddingsModel: false,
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
          } as Awaited<ReturnType<MonitorApi["list"]>>[number],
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

    /** @scenario "The default model is named with what runs on it" */
    it("names it with topic clustering and the evaluators used on it", async () => {
      const html = await mailHtml({
        peers: defaultPeers({ lastRunAt: RUN_AT - DAY_MS, used: ["one", "two"] }),
      });

      expect(html).toContain("(topic clustering and 3 evaluators without their own model use it)");
      expect(html).toContain("https://app.acme.test/settings/model-providers");
    });

    /** @scenario "A default model that nothing runs on is not named" */
    it("does not name it when nothing ran on it lately", async () => {
      const html = await mailHtml({
        peers: defaultPeers({ lastRunAt: RUN_AT - 31 * DAY_MS, used: [] }),
      });

      expect(html).toBe("");
    });
  });
});
