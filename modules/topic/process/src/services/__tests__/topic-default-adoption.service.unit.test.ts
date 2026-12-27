/**
 * The evaluation a project's topics will come from, named before its first result.
 * @see modules/topic/specs/topic-readers-switch.feature
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { TopicDefaultEvaluationRow } from "../../repositories/topic-default-evaluation.repository.ts";
import { TopicDefaultAdoptionService } from "../topic-default-adoption.service.ts";

const PROJECT = "project_1";

function monitor(overrides: Partial<MonitorWithEvaluator> = {}): MonitorWithEvaluator {
  return {
    id: "monitor_added",
    projectId: PROJECT,
    evaluatorId: "evaluator_added",
    checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
    level: "batch",
    enabled: true,
    ...overrides,
  } as MonitorWithEvaluator;
}

function row(movedAtMs: number | null): TopicDefaultEvaluationRow {
  return {
    projectId: PROJECT,
    evaluatorId: "evaluator_topics",
    monitorId: "monitor_deleted",
    monitorCreated: true,
    backfillAfter: null,
    movedAtMs,
    version: 1,
  };
}

function awaitingFirstResult({
  monitors = [monitor()],
  saved = null,
  hasTopics = false,
}: {
  monitors?: MonitorWithEvaluator[];
  saved?: TopicDefaultEvaluationRow | null;
  hasTopics?: boolean;
} = {}) {
  return TopicDefaultAdoptionService.create({
    defaults: {
      find: async () => saved,
      create: async () => false,
      save: async () => ({ saved: false }),
    },
    provisioning: { isActive: async () => false },
    monitors: createApiFixture<MonitorApi>({ list: async () => monitors }),
    now: () => 0,
  }).findAwaitingFirstResult({ projectId: PROJECT, hasTopics });
}

describe("given a topic clustering evaluation a member just added", () => {
  const ADDED = {
    projectId: PROJECT,
    monitorId: "monitor_added",
    evaluatorId: "evaluator_added",
  };

  /** @scenario "The clustering status names an evaluation a member just added" */
  it("names it while the project waits for no move", async () => {
    await expect(awaitingFirstResult()).resolves.toEqual([ADDED]);
    await expect(awaitingFirstResult({ saved: row(1), hasTopics: true })).resolves.toEqual([ADDED]);
  });

  /** @scenario "The clustering status names an evaluation a member just added" */
  it("names none while the evaluation is paused or another kind", async () => {
    const monitors = [
      monitor({ enabled: false }),
      monitor({ level: "trace" }),
      monitor({ checkType: "langevals/llm_boolean" }),
    ];
    await expect(awaitingFirstResult({ monitors })).resolves.toEqual([]);
  });

  /** @scenario "The clustering status names an evaluation a member just added" */
  it("names none while the project waits for its move", async () => {
    await expect(awaitingFirstResult({ hasTopics: true })).resolves.toEqual([]);
    await expect(awaitingFirstResult({ saved: row(null) })).resolves.toEqual([]);
  });
});
