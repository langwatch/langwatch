/** @see modules/evaluation/specs/online-evaluation-microbatch.feature */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/support/tools-restricted-project.fixture.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import { queuedTraceOf } from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const PROJECT = "project-1";
const MONITOR = "monitor-1";
const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "microbatch",
  conditions: [],
  end: null,
  reads: [],
  dependsOn: [],
  variables: [
    { name: "messages", appFunction: "llm_messages", text: "llm_messages(TraceId)", source: null },
  ],
};

const COMMAND: ExecuteEvaluationCommandData = {
  tenantId: PROJECT,
  traceId: "trace-1",
  evaluationId: "evaluation-1",
  evaluatorId: MONITOR,
  evaluatorType: "langevals/llm_boolean",
  occurredAt: Date.UTC(2026, 11, 18, 10, 0, 0),
};

describe("given an evaluation whose query selects tool calls the project restricts", () => {
  describe("when the project's micro-batch runs over a trace it matches", () => {
    /** @scenario "A saved evaluation keeps matching in a project that restricts tool calls" */
    it("sends the trace to be judged", async () => {
      const queue = MemoryEvaluationMicrobatchQueueRepository.create();
      await queue.enqueue({
        projectId: PROJECT,
        monitorId: MONITOR,
        slot: "trace-1",
        entry: queuedTraceOf(COMMAND),
        now: 0,
        maxQueued: 10,
      });
      const sent: ExecuteEvaluationCommandData[] = [];
      const refused: string[] = [];
      const runner = EvaluationMicrobatchRunService.create({
        queue,
        flag: { isOnStrictly: async () => true },
        monitors: createApiFixture<MonitorApi>({
          findById: async () =>
            buildMonitor({
              id: MONITOR,
              projectId: PROJECT,
              executionMode: "ON_MESSAGE",
              query: "SELECT TraceId, llm_messages(TraceId) AS messages FROM traces",
              matchPlan: PLAN,
            }),
        }),
        projects: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization-1",
        }),
        authz: createApiFixture<AuthzApi>({
          getStanding: async () => ({ person: true, organization: true }),
        }),
        analytics: createApiFixture<AnalyticsApi>({
          ...TOOLS_RESTRICTED_PROJECT,
          resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
          assertLangWatchQLWithinBounds: async () => undefined,
          validateLangWatchQL: ({ protections }) => {
            refuseHiddenTools(protections);
            return { parameters: [], appFunctions: [] };
          },
          hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
            rows: traceIds.map((TraceId) => ({ TraceId, messages: "[]" })),
            isComplete: true,
          }),
        }),
        traces: createApiFixture<TraceApi>({ findExistingTraceIds: async () => [] }),
        lifecycle: {
          monitorQueryRefused: async ({ monitorId }) => {
            refused.push(monitorId);
          },
        },
        dispatch: async (data) => {
          sent.push(data);
        },
        now: () => 1_000,
      });

      await runner.runProject({ projectId: PROJECT });

      expect(sent.map((data) => data.traceId)).toEqual(["trace-1"]);
      expect(refused).toEqual([]);
    });
  });
});
