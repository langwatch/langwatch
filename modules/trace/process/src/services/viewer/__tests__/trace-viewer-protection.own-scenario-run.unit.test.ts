/**
 * ADR-228: a scenario run's own key reads restricted content, as Admins do, on a trace carrying
 * its run's ingest mark, when the run's target is http or connected. Every other read stays as
 * the public. @see modules/trace/specs/scenario-run-own-trace-content.feature
 */
import type { ApiKeyApi, ScenarioRunKeyBinding } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { PlanProvider } from "@langwatch/entitlement-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  SCENARIO_RUN_MARK_ATTRIBUTE,
  traceSummaryDataSchema,
  type Protections,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceSummaryReaderRepository } from "../../../repositories/trace-summary-reader.repository.ts";
import { TraceViewerProtectionService } from "../../trace-viewer-protection.service.ts";

const PROJECT_ID = "project-1";
const OWN_TRACE = "0af7651916cd43dd8448eb211c80319c";
const OTHER_RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const CLAIMING_TRACE = "5ce0e9a56015fec5aadfa328ae398115";
const CODE_RUN_TRACE = "6d1f0ab67126ffd6bbe0b439bf4a9226";

const forAdmins: ResolvedCategory = {
  disposition: "restrict",
  audience: { ...EMPTY_AUDIENCE, admins: true },
};
const forNoOne: ResolvedCategory = { disposition: "restrict", audience: EMPTY_AUDIENCE };

function policyOf(restriction: ResolvedCategory): ResolvedDataPrivacy {
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: {
      input: restriction,
      output: restriction,
      system: restriction,
      tools: restriction,
    },
  };
}

function summaryOf({
  traceId,
  attributes,
}: {
  traceId: string;
  attributes: Record<string, string>;
}): TraceSummaryData {
  return traceSummaryDataSchema.parse({
    traceId,
    spanCount: 1,
    totalDurationMs: 10,
    computedIOSchemaVersion: "v1",
    computedInput: "the user's question",
    computedOutput: "the agent's answer",
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: null,
    nonBilledCost: null,
    tokensEstimated: false,
    totalPromptTokenCount: null,
    totalCompletionTokenCount: null,
    outputFromRootSpan: true,
    outputSpanEndTimeMs: 1010,
    blockedByGuardrail: false,
    rootSpanType: "agent",
    containsAi: true,
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    attributes,
    traceName: "agent",
    occurredAt: 1000,
    createdAt: 1000,
    updatedAt: 1010,
    LastEventOccurredAt: 1010,
  });
}

/** The folded summaries a project holds, keyed by trace id. */
class InMemoryTraceSummaries extends TraceSummaryReaderRepository {
  constructor(private readonly byTraceId: ReadonlyMap<string, TraceSummaryData>) {
    super();
  }

  async findSummary({ traceId }: { tenantId: string; traceId: string }) {
    return this.byTraceId.get(traceId) ?? null;
  }
}

const summaries = new InMemoryTraceSummaries(
  new Map([
    [
      OWN_TRACE,
      summaryOf({
        traceId: OWN_TRACE,
        attributes: {
          [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_1",
          "scenario.run_id": "scenariorun_1",
        },
      }),
    ],
    [
      OTHER_RUN_TRACE,
      summaryOf({
        traceId: OTHER_RUN_TRACE,
        attributes: { [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_2" },
      }),
    ],
    [
      CLAIMING_TRACE,
      summaryOf({
        traceId: CLAIMING_TRACE,
        attributes: {
          "scenario.run_id": "scenariorun_1",
          "langwatch.origin": "simulation",
          "langwatch.labels": JSON.stringify(["scenario-runner"]),
          "metadata.scenario_run_id": "scenariorun_1",
        },
      }),
    ],
    [
      CODE_RUN_TRACE,
      summaryOf({
        traceId: CODE_RUN_TRACE,
        attributes: { [SCENARIO_RUN_MARK_ATTRIBUTE]: "scenariorun_3" },
      }),
    ],
  ]),
);

const BINDINGS: Record<string, ScenarioRunKeyBinding> = {
  "key-run-1": { runId: "scenariorun_1", targetType: "http" },
  "key-run-1-connected": { runId: "scenariorun_1", targetType: "connected" },
  "key-run-2": { runId: "scenariorun_2", targetType: "http" },
  "key-run-3-code": { runId: "scenariorun_3", targetType: "code" },
  "key-run-3-workflow": { runId: "scenariorun_3", targetType: "workflow" },
};

function protectionsWith({
  restriction = forAdmins,
  findScenarioRunBinding = async ({ apiKeyId }) => BINDINGS[apiKeyId] ?? null,
}: {
  restriction?: ResolvedCategory;
  findScenarioRunBinding?: ApiKeyApi["findScenarioRunBinding"];
} = {}) {
  const { logger, lines } = createTestLogger();
  const service = TraceViewerProtectionService.create({
    authz: createApiFixture<AuthzApi>({
      hasPermission: async () => false,
      can: async () => false,
    }),
    projects: createApiFixture<ProjectApi>({
      findWithTeam: async () => null,
      findIdentity: async () => null,
    }),
    plans: createApiFixture<PlanProvider>({}),
    dataPrivacy: createApiFixture<DataPrivacyApi>({
      getResolvedForProjects: async () => policyOf(restriction),
    }),
    fallbackVisibilityDays: 30,
    logger,
    runKeys: createApiFixture<ApiKeyApi>({ findScenarioRunBinding }),
    summaries,
  });
  const read = ({ apiKeyId, traceId }: { apiKeyId: string; traceId?: string }) =>
    service.resolveForApiKey({
      projectId: PROJECT_ID,
      principal: { type: "apiKey", id: apiKeyId },
      ...(traceId === undefined ? {} : { traceId }),
    });
  return { read, lines };
}

function visibleCategories(protections: Protections): string[] {
  return Object.entries(protections.contentCategories ?? {})
    .filter(([, visibility]) => visibility.canSee)
    .map(([category]) => category);
}

const EVERY_CATEGORY = ["input", "output", "system", "tools"];

describe("TraceViewerProtectionService.resolveForApiKey for a scenario run's own trace", () => {
  describe("given trace content restricted to Admins", () => {
    describe("when the run's own key reads a trace marked with its run", () => {
      /** @scenario "A scenario run's own key reads restricted content on its own run's trace" */
      it("shows all four categories, as Admins see them", async () => {
        const { read } = protectionsWith();

        const protections = await read({ apiKeyId: "key-run-1", traceId: OWN_TRACE });

        expect(visibleCategories(protections)).toEqual(EVERY_CATEGORY);
        expect(protections.canSeeCapturedInput).toBe(true);
        expect(protections.canSeeCapturedOutput).toBe(true);
      });

      it("shows them to a connected agent's run too", async () => {
        const { read } = protectionsWith();

        const protections = await read({ apiKeyId: "key-run-1-connected", traceId: OWN_TRACE });

        expect(visibleCategories(protections)).toEqual(EVERY_CATEGORY);
      });

      it("matches the trace id in any case the reader sends it", async () => {
        const { read } = protectionsWith();

        const protections = await read({
          apiKeyId: "key-run-1",
          traceId: OWN_TRACE.toUpperCase(),
        });

        expect(visibleCategories(protections)).toEqual(EVERY_CATEGORY);
      });
    });

    describe("when another scenario run's key reads the trace", () => {
      /** @scenario "Another scenario run's key reads the trace as the public" */
      it("hides all four", async () => {
        const { read } = protectionsWith();

        const protections = await read({ apiKeyId: "key-run-2", traceId: OWN_TRACE });

        expect(visibleCategories(protections)).toEqual([]);
      });
    });

    describe("when a project key minted for no run reads the trace", () => {
      /** @scenario "A project key reads a scenario run's trace as the public" */
      it("hides all four", async () => {
        const { read } = protectionsWith();

        const protections = await read({ apiKeyId: "key-project", traceId: OWN_TRACE });

        expect(visibleCategories(protections)).toEqual([]);
      });
    });

    describe("when the trace only claims the run through what a sender writes", () => {
      /** @scenario "A trace that only claims a run through what its sender writes stays redacted" */
      it("hides all four from the run's own key", async () => {
        const { read } = protectionsWith();

        const protections = await read({ apiKeyId: "key-run-1", traceId: CLAIMING_TRACE });

        expect(visibleCategories(protections)).toEqual([]);
      });
    });

    describe("when the run's target is code or a workflow", () => {
      /** @scenario "A code or workflow run's key reads its own run's trace as the public" */
      it("hides all four from the run's own key", async () => {
        const { read } = protectionsWith();

        const code = await read({ apiKeyId: "key-run-3-code", traceId: CODE_RUN_TRACE });
        const workflow = await read({ apiKeyId: "key-run-3-workflow", traceId: CODE_RUN_TRACE });

        expect(visibleCategories(code)).toEqual([]);
        expect(visibleCategories(workflow)).toEqual([]);
      });
    });

    describe("when the read names no one trace", () => {
      it("hides all four from the run's own key", async () => {
        const { read } = protectionsWith();

        const protections = await read({ apiKeyId: "key-run-1" });

        expect(visibleCategories(protections)).toEqual([]);
      });
    });

    describe("when the key's run binding cannot be read", () => {
      /** @scenario "A run binding that cannot be read keeps the run's trace redacted" */
      it("hides all four and logs the failure", async () => {
        const { read, lines } = protectionsWith({
          findScenarioRunBinding: async () => {
            throw new Error("postgres is down");
          },
        });

        const protections = await read({ apiKeyId: "key-run-1", traceId: OWN_TRACE });

        expect(visibleCategories(protections)).toEqual([]);
        expect(lines.findLine("error", "scenario run key binding read failed")).toBeDefined();
      });
    });
  });

  describe("given trace content restricted to no one", () => {
    /** @scenario "A scenario run's own key reads its own run's trace as Admins do, no further" */
    it("hides all four from the run's own key, as from Admins", async () => {
      const { read } = protectionsWith({ restriction: forNoOne });

      const protections = await read({ apiKeyId: "key-run-1", traceId: OWN_TRACE });

      expect(visibleCategories(protections)).toEqual([]);
    });
  });
});
