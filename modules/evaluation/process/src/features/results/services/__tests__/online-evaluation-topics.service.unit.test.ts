/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 * The Results tab's topics read over the memory twin of the `evaluation_runs` read.
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import {
  MonitorNotFoundError,
  type MonitorApi,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationRepositories } from "../../../../repositories/memory/memory.evaluation.repositories.ts";
import { OnlineEvaluationResultsService } from "../online-evaluation-results.service.ts";

const PROJECT = "project-topics";
const NOW_MS = Date.parse("2026-12-13T10:00:00Z");
const HOUR_MS = 60 * 60 * 1000;
const TOPICS = "monitor-topics";
const OUTCOME = "monitor-outcome";

let sequence = 0;

function run(overrides: Partial<EvaluationRunData> & { evaluatorId: string }): EvaluationRunData {
  sequence += 1;
  const at = NOW_MS - HOUR_MS;
  return {
    evaluationId: `evaluation-${sequence}`,
    evaluatorType: "langwatch/topic_clustering",
    evaluatorName: null,
    traceId: `trace-${sequence}`,
    isGuardrail: false,
    status: "processed",
    score: null,
    passed: null,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: at,
    updatedAt: at,
    LastEventOccurredAt: at,
    archivedAt: null,
    startedAt: at,
    completedAt: at,
    costId: null,
    origin: "online",
    scheduledAt: at,
    ...overrides,
  };
}

const RUNS = [
  run({ evaluatorId: TOPICS, conversationId: "conv-1", label: "Refund requests" }),
  run({ evaluatorId: TOPICS, conversationId: "conv-2", label: "Refund requests" }),
  run({ evaluatorId: TOPICS, conversationId: "conv-3", label: "Other" }),
  run({ evaluatorId: OUTCOME, conversationId: "conv-1", passed: true }),
  run({ evaluatorId: OUTCOME, conversationId: "conv-2", passed: false }),
];

async function serviceOver() {
  const repositories = MemoryEvaluationRepositories.create();
  for (const data of RUNS) await repositories.runs.upsert({ tenantId: PROJECT, data });
  const repository = repositories.onlineResults;
  const monitors: MonitorWithEvaluator[] = [TOPICS, OUTCOME].map((id) =>
    buildMonitor({ id, name: `Evaluation ${id}`, projectId: PROJECT }),
  );
  const service = OnlineEvaluationResultsService.create({
    repository,
    windows: repositories.batchWindows,
    monitors: createApiFixture<MonitorApi>({
      list: async () => monitors,
      getById: async ({ id }) => {
        const found = monitors.find((candidate) => candidate.id === id);
        if (!found) throw new MonitorNotFoundError(id);
        return found;
      },
    }),
    readers: {
      protectionsOf: async () => ({ canSeeCosts: true }),
    },
    traces: createApiFixture<TraceApi>({}),
  });
  return { service, findTopicCounts: vi.spyOn(repository, "findTopicCounts") };
}

const input = { projectId: PROJECT, monitorId: TOPICS, start: NOW_MS - 24 * HOUR_MS, end: NOW_MS };

describe("OnlineEvaluationResultsService.listTopics", () => {
  describe("when the evaluation answers with topics", () => {
    it("reads the memory twin's topics with the default outcome, Other last", async () => {
      const { service } = await serviceOver();

      const read = await service.listTopics(input);

      expect(read.totalItems).toBe(3);
      expect(read.outcome?.monitorId).toBe(OUTCOME);
      expect(read.topics).toEqual([
        {
          name: "Refund requests",
          items: 2,
          share: 2 / 3,
          resolved: { share: 0.5, passed: 1, judged: 2 },
        },
        { name: "Other", items: 1, share: 1 / 3, resolved: null },
      ]);
    });

    it("refuses an evaluation the project does not have", async () => {
      const { service } = await serviceOver();

      await expect(service.listTopics({ ...input, monitorId: "elsewhere" })).rejects.toMatchObject({
        code: new MonitorNotFoundError("elsewhere").code,
      });
    });
  });
});
