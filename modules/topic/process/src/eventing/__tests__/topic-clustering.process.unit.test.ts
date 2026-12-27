/**
 * What an earlier release's daily clustering left behind ends without a run.
 * Spec: modules/topic/specs/daily-clustering-retired.feature
 */
import {
  buildIntentHandlers,
  buildProcessDefinition,
  buildProcessManager,
  InMemoryProcessStore,
  OutboxDispatcherService,
  ProcessManagerService,
} from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryTopicRepositories } from "../../repositories/memory/memory.topic.repositories.ts";
import { TOPIC_CLUSTERING_PROCESS_NAME } from "../../rules/topic-clustering-process.rules.ts";
import type { TopicEvaluationAssignmentService } from "../../services/topic-evaluation-assignment.service.ts";
import { createTopicClusteringProcessingPipeline } from "../topic-clustering-processing.pipeline.ts";
import type { TopicClusteringSeeds } from "../topic-clustering-seed.intent.ts";
import type { TopicClusteringProcessingEvent } from "../topic-clustering.events.ts";
import { topicClusteringProcessManager } from "../topic-clustering.process.ts";

const PROJECT = "project_1";
const REF = {
  processName: TOPIC_CLUSTERING_PROCESS_NAME,
  projectId: PROJECT,
  processKey: PROJECT,
};
const DUE = 1_800_000_000_000;

/** A project halfway through a run, as the releases that ran the daily clustering stored it. */
async function leftByTheDailyClustering() {
  const store = InMemoryProcessStore.createForTesting();
  await store.commit({
    ref: REF,
    tenantId: PROJECT,
    sourceEventId: null,
    expectedRevision: 0,
    state: {
      projectId: PROJECT,
      enabled: true,
      currentRun: {
        runId: "20270115T093000",
        page: 2,
        updatedAtMs: DUE - 1_000,
        startedAtMs: DUE - 5_000,
        untilMs: DUE - 3_600_000,
        topicsRecorded: true,
      },
      clusteredThroughMs: DUE - 86_400_000,
    },
    nextWakeAt: DUE,
    messages: [
      {
        messageKey: "run:20270115T093000:page-2",
        intentType: "run",
        payload: {
          runId: "20270115T093000",
          page: 2,
          searchAfter: [DUE - 4_000_000, "trace_1"],
          window: { sinceMs: null, untilMs: DUE - 3_600_000 },
        },
        traceCarrier: {},
      },
    ],
    now: DUE - 1_000,
  });
  const { config } = buildProcessManager<TopicClusteringProcessingEvent>({
    name: TOPIC_CLUSTERING_PROCESS_NAME,
    applier: topicClusteringProcessManager(),
  });
  return { store, config };
}

describe("the retired daily clustering process", () => {
  describe("given a project an earlier release scheduled", () => {
    /** @scenario "A daily schedule an earlier release stored ends at its next wake" */
    it("runs nothing at the due wake and schedules no other", async () => {
      const { store, config } = await leftByTheDailyClustering();
      const manager = new ProcessManagerService({
        definition: buildProcessDefinition(config),
        store,
      });
      const [wake] = await store.findDueWakes({ now: DUE, limit: 10 });

      const result = await manager.handleWake({ wake: wake!, now: DUE });

      expect(result.outcome).toBe("committed");
      const instance = await store.findByRef({ ref: REF });
      expect(instance).toMatchObject({
        nextWakeAt: null,
        state: { projectId: PROJECT, enabled: true, currentRun: null },
      });
      // Only the page the earlier release queued is there; the wake added none.
      expect(await store.findMessagesByRef({ ref: REF })).toHaveLength(1);
    });

    /** @scenario "A clustering page an earlier release queued is accepted without a run" */
    it("dispatches the queued page once and leaves no retry or dead letter", async () => {
      const { store, config } = await leftByTheDailyClustering();
      const dispatcher = new OutboxDispatcherService({
        store,
        handlers: buildIntentHandlers(config),
        processNames: [TOPIC_CLUSTERING_PROCESS_NAME],
      });

      const report = await dispatcher.runOnce({ now: DUE });

      expect(report.dispatched).toHaveLength(1);
      const messages = await store.findMessagesByRef({ ref: REF });
      expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
    });
  });

  describe("given commands and trace milestones an earlier release queued", () => {
    /** @scenario "Queued commands and trace milestones of the daily clustering are acknowledged" */
    it("acknowledges each of their lanes with the reason", () => {
      const repositories = MemoryTopicRepositories.create();
      const pipeline = createTopicClusteringProcessingPipeline({
        topicClusteringRunStatusStore: repositories.runStatus,
        topicClusteringRunHistoryStore: repositories.runHistory,
        topicModelStore: repositories.topicModel,
        seeds: createApiFixture<TopicClusteringSeeds>({}),
        evaluationTopics: createApiFixture<Pick<TopicEvaluationAssignmentService, "assign">>({}),
      });

      expect(pipeline.laneAliases?.map((alias) => alias.from)).toEqual([
        "topic_clustering_processing:command:requestClustering",
        "topic_clustering_processing:command:recordClusteringRunStarted",
        "topic_clustering_processing:command:recordClusteringRunCompleted",
        "topic_clustering_processing:command:recordClusteringRunFailed",
        "global:subscriber:topic_clustering_processing.topicClusteringFirstTraceBootstrap",
        "global:subscriber:topic_clustering_processing.topicClusteringTraceReceivedBootstrap",
      ]);
      expect(pipeline.laneAliases?.every((alias) => "tombstone" in alias)).toBe(true);
    });
  });
});
