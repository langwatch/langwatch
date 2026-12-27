/**
 * The default topic evaluation's results land on the topic read model the readers use.
 * Spec: modules/topic/specs/topic-readers-switch.feature
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  type Topic,
  TOPIC_MODEL_RECORD_MODE,
  TOPIC_MODEL_RECORD_SOURCE,
  topicClusteringTopicsRecordedEventDataSchema,
} from "@langwatch/topic-contract";
import type { AssignEvaluationTopicInput, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationTopicRepository } from "../../repositories/memory/memory.evaluation-topic.repository.ts";
import { MemoryTopicDefaultEvaluationRepository } from "../../repositories/memory/memory.topic-default-evaluation.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import type { TopicDefaultEvaluationDraft } from "../../repositories/topic-default-evaluation.repository.ts";
import { evaluationTopicIdOf } from "../../rules/topic-evaluation-assignment.rules.ts";
import { isTopicMoveMonitor } from "../../rules/topic-move.rules.ts";
import type { EventingTopicClusteringCommandsService } from "../topic-clustering-commands.service.ts";
import { TopicDefaultAdoptionService } from "../topic-default-adoption.service.ts";
import {
  TOPIC_ASSIGNMENT_CACHE_MS,
  TopicEvaluationAssignmentService,
  type TopicResultEvent,
} from "../topic-evaluation-assignment.service.ts";

const PROJECT = "project_1";
const MONITOR = "monitor_topics";
const ENVIRONMENT = "test";
const NOW = 1_800_000_000_000;

type RecordedTopics = Parameters<EventingTopicClusteringCommandsService["recordTopics"]>[0];

/** An online evaluation as the monitor module answers it: a member's enabled topic one. */
function monitor(id: string, overrides: Partial<MonitorWithEvaluator> = {}): MonitorWithEvaluator {
  return {
    id,
    projectId: PROJECT,
    evaluatorId: `evaluator_of_${id}`,
    checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
    level: "batch",
    enabled: true,
    ...overrides,
  } as MonitorWithEvaluator;
}

const MOVED: TopicDefaultEvaluationDraft = {
  projectId: PROJECT,
  evaluatorId: "evaluator_topics",
  monitorId: MONITOR,
  monitorCreated: true,
  backfillAfter: null,
  movedAtMs: null,
};

async function harness({
  topics = [],
  row = MOVED,
  monitors = [],
  keptBy = MONITOR,
  kept = [],
  centroid = [0.1, 0.2],
}: {
  topics?: Topic[];
  /** The project's default topic evaluation; null when it never had one. */
  row?: TopicDefaultEvaluationDraft | null;
  monitors?: MonitorWithEvaluator[];
  /** The evaluation `kept` belongs to. */
  keptBy?: string;
  kept?: string[];
  centroid?: number[];
} = {}) {
  const defaults = MemoryTopicDefaultEvaluationRepository.create(TopicMemoryStore.create());
  if (row) await defaults.create(row);
  const find: MonitorApi["findById"] = ({ id }) =>
    Promise.resolve(monitors.find((each) => each.id === id));
  const evaluationTopics = MemoryEvaluationTopicRepository.create();
  await evaluationTopics.replaceForEvaluation({
    projectId: PROJECT,
    monitorId: keptBy,
    topics: kept.map((name) => ({
      name,
      centroid,
      p95Distance: 0.3,
      embeddingsModel: "openai/text-embedding-3-small",
    })),
  });
  const assigned: AssignEvaluationTopicInput[] = [];
  const recorded: RecordedTopics[] = [];
  const seeded: string[] = [];
  const reads = { rows: 0, topics: 0 };
  let nowMs = NOW;
  const service = TopicEvaluationAssignmentService.create({
    defaults: {
      find: (input) => {
        reads.rows += 1;
        return defaults.find(input);
      },
    },
    adoption: TopicDefaultAdoptionService.create({
      defaults,
      monitors: createApiFixture<MonitorApi>({ findById: find }),
      provisioning: {
        isActive: async ({ projectId, monitorId, evaluatorId }) => {
          const found = await find({ id: monitorId, projectId });
          return found?.enabled === true && isTopicMoveMonitor({ monitor: found, evaluatorId });
        },
      },
      now: () => nowMs,
    }),
    topics: {
      findAll: () => {
        reads.topics += 1;
        return Promise.resolve(topics);
      },
    },
    evaluationTopics,
    seed: {
      seedProjectTopicModel: (projectId) => {
        seeded.push(projectId);
        return Promise.resolve("skipped");
      },
    },
    commands: {
      recordTopics: (input) => {
        recorded.push(input);
        return Promise.resolve();
      },
    },
    traces: createApiFixture<TraceApi>({
      assignEvaluationTopic: (input) => {
        assigned.push(input);
        return Promise.resolve();
      },
    }),
    now: () => nowMs,
    environment: () => ENVIRONMENT,
  });
  const advance = (ms: number) => {
    nowMs += ms;
  };
  return { service, defaults, assigned, recorded, seeded, reads, advance };
}

function result(overrides: Partial<TopicResultEvent["result"]> = {}): TopicResultEvent {
  return {
    projectId: PROJECT,
    eventId: "event_1",
    occurredAt: NOW,
    result: {
      evaluatorId: MONITOR,
      evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
      traceId: "trace_1",
      status: "processed",
      label: "Billing",
      origin: null,
      ...overrides,
    },
  };
}

const derivedId = (name: string, monitorId = MONITOR) =>
  evaluationTopicIdOf({
    name,
    monitorId,
    projectId: PROJECT,
    environment: ENVIRONMENT,
    topLevelTopics: [],
  }).id;

const topic = (id: string, name: string, parentId: string | null = null): Topic => ({
  id,
  name,
  parentId,
  automaticallyGenerated: true,
});

describe("TopicEvaluationAssignmentService", () => {
  describe("when the default topic evaluation reports a topic", () => {
    /** @scenario "A result of the default topic evaluation lands on its trace's topic" */
    it("asks trace to label the trace near the time the result was reported", async () => {
      const h = await harness({ kept: ["Billing"] });

      await h.service.assign(result());

      expect(h.assigned).toEqual([
        {
          projectId: PROJECT,
          traceId: "trace_1",
          topicId: derivedId("Billing"),
          topicName: "Billing",
          nearMs: NOW,
          sourceEventId: "event_1",
        },
      ]);
    });

    /** @scenario "A topic the daily clustering had keeps its id" */
    it("labels under the daily clustering's top-level id and adds no topic", async () => {
      const h = await harness({
        topics: [topic("topic_old", "billing "), topic("sub_1", "Billing", "topic_old")],
      });

      await h.service.assign(result());

      expect(h.assigned.map((each) => each.topicId)).toEqual(["topic_old"]);
      expect(h.recorded).toEqual([]);
    });

    /** @scenario "A new topic is added to the project's topics under an id derived from its name" */
    it("merges the new topic with the evaluation's centroid under its derived id", async () => {
      const h = await harness({ kept: ["Refunds"] });

      await h.service.assign(result({ label: "Refunds" }));

      const id = derivedId("Refunds");
      expect(h.seeded).toEqual([PROJECT]);
      expect(h.recorded).toEqual([
        {
          tenantId: PROJECT,
          occurredAt: NOW,
          mode: "merge",
          source: "clustering",
          dedupeKey: `evaluation:${MONITOR}:${id}`,
          topics: [
            {
              id,
              name: "Refunds",
              parentId: null,
              embeddingsModel: "openai/text-embedding-3-small",
              centroid: [0.1, 0.2],
              p95Distance: 0.3,
              automaticallyGenerated: true,
            },
          ],
        },
      ]);
      expect(h.assigned.map((each) => each.topicId)).toEqual([id]);
      expect(derivedId(" refunds")).toBe(id);
    });

    /** @scenario "A new topic already in the project's topics is not added again" */
    it("adds nothing when the derived id is already among the project's topics", async () => {
      const h = await harness({ topics: [topic(derivedId("Refunds"), "Refunds")] });

      await h.service.assign(result({ label: "Refunds" }));

      expect(h.recorded).toEqual([]);
      expect(h.assigned).toHaveLength(1);
    });
  });

  describe("when a result names no topic", () => {
    /** @scenario "Results that name no topic leave the trace as it is" */
    it("labels no trace", async () => {
      const h = await harness({ kept: ["Billing"] });

      for (const overrides of [
        { label: "Other" },
        { label: null },
        { status: "error" },
        { status: "skipped" },
        { origin: "backfill" },
        { evaluatorId: "monitor_other" },
        { evaluatorType: "langevals/llm_judge" },
        { traceId: undefined },
      ]) {
        await h.service.assign(result(overrides));
      }

      expect(h.assigned).toEqual([]);
      expect(h.recorded).toEqual([]);
    });
  });

  describe("when an audit result names a topic", () => {
    /** @scenario "An audit result assigns no topic" */
    it("labels no trace, where an ordinary result would", async () => {
      const h = await harness({ kept: ["Billing"] });

      await h.service.assign(result({ origin: "audit" }));

      expect(h.assigned).toEqual([]);
      expect(h.recorded).toEqual([]);
    });
  });

  describe("when the move created no evaluation for the project", () => {
    /** @scenario "A project the move has not created an evaluation for keeps the topics it has" */
    it("labels no trace", async () => {
      const h = await harness({ row: { ...MOVED, monitorCreated: false } });

      await h.service.assign(result());
      await h.service.assign({ ...result(), projectId: "project_unmoved" });

      expect(h.assigned).toEqual([]);
    });
  });

  describe("when a member's own topic clustering evaluation reports a topic", () => {
    const OWN = "monitor_own";
    const FINISHED = { ...MOVED, movedAtMs: NOW - 1 };
    const own = (overrides: Partial<TopicResultEvent["result"]> = {}) =>
      result({ evaluatorId: OWN, ...overrides });

    /** @scenario "A project without topics takes them from the topic clustering evaluation a member created" */
    it("makes it the default evaluation of a project that had no topics", async () => {
      const h = await harness({
        row: null,
        monitors: [monitor(OWN)],
        keptBy: OWN,
        kept: ["Billing"],
      });

      await h.service.assign(own());
      await h.service.assign(own({ traceId: "trace_2" }));

      await expect(h.defaults.find({ projectId: PROJECT })).resolves.toMatchObject({
        monitorId: OWN,
        evaluatorId: `evaluator_of_${OWN}`,
        monitorCreated: true,
        movedAtMs: NOW,
      });
      expect(h.recorded).toHaveLength(1);
      expect(h.assigned.map((each) => [each.traceId, each.topicId])).toEqual([
        ["trace_1", derivedId("Billing", OWN)],
        ["trace_2", derivedId("Billing", OWN)],
      ]);
    });

    /** @scenario "A member's topic clustering evaluation takes over from a deleted or paused one" */
    it.each([
      ["deleted", []],
      ["paused", [monitor(MONITOR, { evaluatorId: MOVED.evaluatorId, enabled: false })]],
    ])("takes over from a %s default and keeps the topic ids", async (_state, previous) => {
      const h = await harness({
        row: FINISHED,
        monitors: [...previous, monitor(OWN)],
        topics: [topic("topic_old", "Billing")],
      });

      await h.service.assign(own());

      await expect(h.defaults.find({ projectId: PROJECT })).resolves.toMatchObject({
        monitorId: OWN,
        evaluatorId: `evaluator_of_${OWN}`,
      });
      expect(h.assigned.map((each) => each.topicId)).toEqual(["topic_old"]);
    });

    /** @scenario "Another topic clustering evaluation changes nothing while the default one is enabled" */
    it("labels no trace while the project's default evaluation is enabled", async () => {
      const h = await harness({
        row: FINISHED,
        monitors: [monitor(MONITOR, { evaluatorId: MOVED.evaluatorId }), monitor(OWN)],
      });

      await h.service.assign(own());

      await expect(h.defaults.find({ projectId: PROJECT })).resolves.toMatchObject(FINISHED);
      expect(h.assigned).toEqual([]);
    });

    /** @scenario "A project that waits for its move is left to the move" */
    it.each([
      ["has topics and no move row", null],
      ["has an unfinished move", MOVED],
    ])("labels no trace of a project that %s", async (_state, row) => {
      const h = await harness({
        row,
        monitors: [monitor(OWN)],
        topics: [topic("topic_old", "Billing")],
      });

      await h.service.assign(own());

      expect(h.assigned).toEqual([]);
      const saved = await h.defaults.find({ projectId: PROJECT });
      expect(saved?.monitorId ?? null).toBe(row?.monitorId ?? null);
    });

    /** @scenario "A project without topics takes them from the topic clustering evaluation a member created" */
    it("adopts no evaluation that is disabled or gone", async () => {
      for (const monitors of [[], [monitor(OWN, { enabled: false })]]) {
        const h = await harness({ row: null, monitors, keptBy: OWN, kept: ["Billing"] });

        await h.service.assign(own());

        await expect(h.defaults.find({ projectId: PROJECT })).resolves.toBeNull();
        expect(h.assigned).toEqual([]);
      }
    });
  });

  describe("given a topic the evaluation does not keep", () => {
    /** @scenario "A topic the evaluation no longer keeps is never added without its centroid" */
    it("adds no topic and labels no trace", async () => {
      for (const h of [await harness(), await harness({ kept: ["Refunds"], centroid: [] })]) {
        await h.service.assign(result({ label: "Refunds" }));

        expect(h.recorded).toEqual([]);
        expect(h.assigned).toEqual([]);
      }
    });
  });

  describe("given a burst of results", () => {
    /** @scenario "A burst of results reads the project's move row and topics once" */
    it("reads the move row and topics once per minute", async () => {
      const h = await harness({ topics: [topic("topic_old", "Billing")] });

      for (const traceId of ["trace_1", "trace_2", "trace_3"]) {
        await h.service.assign(result({ traceId }));
      }
      expect(h.reads).toEqual({ rows: 1, topics: 1 });
      expect(h.assigned).toHaveLength(3);

      h.advance(TOPIC_ASSIGNMENT_CACHE_MS);
      await h.service.assign(result({ traceId: "trace_4" }));
      expect(h.reads).toEqual({ rows: 2, topics: 2 });
    });
  });

  describe("given a topic the evaluation added", () => {
    /** @scenario "The previous release reads the topics the evaluation added" */
    it("records it as a merge from clustering, values every release's schema knows", async () => {
      const h = await harness({ kept: ["Refunds"] });

      await h.service.assign(result({ label: "Refunds" }));

      const [recorded] = h.recorded;
      expect(recorded?.mode).toBe(TOPIC_MODEL_RECORD_MODE.MERGE);
      expect(recorded?.source).toBe(TOPIC_MODEL_RECORD_SOURCE.CLUSTERING);
      expect(topicClusteringTopicsRecordedEventDataSchema.validate(recorded)).toBe(true);
    });
  });
});
