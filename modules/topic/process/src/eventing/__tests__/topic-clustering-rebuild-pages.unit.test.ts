import { Temporal } from "@langwatch/time";
import { CLUSTERING_ERROR_CODES } from "@langwatch/topic-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LegacyImportTopicClusteringMigration } from "../../migrations/legacy-import.topic-clustering.migration.ts";
import { MemoryTopicClusteringClaimRepository } from "../../repositories/memory/memory.topic-clustering-claim.repository.ts";
import { MemoryTopicClusteringRepository } from "../../repositories/memory/memory.topic-clustering.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import { TopicClusteringManualRunService } from "../../services/topic-clustering-manual-run.service.ts";
import {
  clusterTopicsForProject,
  TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS,
  TopicClusteringRunner,
} from "../topic-clustering-runner.intent.ts";
import { fakeRunnerDeps, tracePage } from "./topic-clustering-runner.fixture.ts";

type StoredTopic = { id: string; name: string; parentId: string | null; createdAtMs: number };

/** When page 1 was requested; every record a page makes is stamped after its request. */
const RUN_STARTED_AT_MS = Date.UTC(2026, 11, 3, 10, 0);

/** Deps whose topic model folds from recordTopics, as the projection does once it catches up. */
function depsOverAStoredModel({ assigned }: { assigned: number }) {
  const model = new Map<string, StoredTopic>();
  const cursor = { occurredAtMs: RUN_STARTED_AT_MS - 3_600_000 };
  const deps = fakeRunnerDeps();
  let clock = RUN_STARTED_AT_MS + 1_000;
  deps.repository.findTopicModelCursor.mockImplementation(async () => ({
    id: "topicmodel_1",
    occurredAtMs: cursor.occurredAtMs,
  }));
  deps.traces.readTopicClusteringCounts.mockResolvedValue({
    totalTracesCount: 4_000,
    recentTracesCount: 4_000,
    assignedTracesCount: assigned,
  });
  deps.traces.readTopicClusteringPage.mockResolvedValue(tracePage(20));
  deps.repository.findTopicIndexRows.mockImplementation(async () =>
    [...model.values()].map((topic) => ({
      id: topic.id,
      parentId: topic.parentId,
      createdAt: Temporal.Instant.fromEpochMilliseconds(topic.createdAtMs),
    })),
  );
  deps.repository.findModelTopics.mockImplementation(async () =>
    [...model.values()]
      .filter((topic) => topic.parentId === null)
      .map((topic) => ({ ...topic, centroid: [0], p95Distance: 1 })),
  );
  deps.commands.recordTopics.mockImplementation(
    async (command: { mode: string; topics: Omit<StoredTopic, "createdAtMs">[] }) => {
      if (command.mode === "replace") model.clear();
      clock += 1_000;
      for (const topic of command.topics) model.set(topic.id, { ...topic, createdAtMs: clock });
      cursor.occurredAtMs = clock;
    },
  );
  // Batch mints a fresh set every call; incremental places traces in the topics it is given.
  let batchCalls = 0;
  deps.evaluations.requestTopicClustering.mockImplementation(
    async (call: { mode: string; params: { topics?: { id: string }[] } }) => {
      if (call.mode === "incremental") {
        const target = call.params.topics?.[0]?.id ?? null;
        return {
          kind: "clustered",
          response: {
            topics: [],
            subtopics: [],
            traces: [{ trace_id: "trace-0", topic_id: target, subtopic_id: null }],
            cost: null,
          },
        };
      }
      batchCalls++;
      return {
        kind: "clustered",
        response: {
          topics: ["Billing", "Login"].map((name) => ({
            id: `${name.toLowerCase()}-${batchCalls}`,
            name,
            centroid: [0],
            p95_distance: 1,
          })),
          subtopics: [],
          traces: [],
          cost: null,
        },
      };
    },
  );
  return { deps, model, cursor };
}

describe("a batch rebuild that walks several pages", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
  it("ends with one topic per theme when page 1 placed fewer than 1,200 conversations", async () => {
    const { deps, model } = depsOverAStoredModel({ assigned: 1_100 });

    const first = await clusterTopicsForProject(deps, {
      projectId: "proj-1",
      runContext: { runId: "run-1", page: 1 },
    });
    const second = await clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: first.nextSearchAfter!,
      runContext: {
        runId: "run-1",
        page: 2,
        topicsRecorded: first.topicsCount > 0,
        recordedSinceMs: RUN_STARTED_AT_MS,
      },
    });

    expect([...model.values()].map((topic) => topic.name).toSorted()).toEqual(["Billing", "Login"]);
    expect(second.mode).toBe("incremental");
    expect(deps.evaluations.requestTopicClustering).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: "incremental",
        params: expect.objectContaining({
          topics: expect.arrayContaining([expect.objectContaining({ id: "billing-1" })]),
        }),
      }),
    );
    expect(deps.traces.assignTopic).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: "trace-0", topicId: "billing-1", isIncremental: true }),
    );
  });

  /** @scenario "A rebuild's later page waits for the run's topics to be stored" */
  it("waits for the run's topics when the stored model still shows an older one", async () => {
    vi.useFakeTimers();
    const { deps, model, cursor } = depsOverAStoredModel({ assigned: 1_100 });
    model.set("old", {
      id: "old",
      name: "Old",
      parentId: null,
      createdAtMs: RUN_STARTED_AT_MS - 3_600_000,
    });
    setTimeout(() => {
      model.clear();
      model.set("billing-1", {
        id: "billing-1",
        name: "Billing",
        parentId: null,
        createdAtMs: RUN_STARTED_AT_MS + 2_000,
      });
      cursor.occurredAtMs = RUN_STARTED_AT_MS + 2_000;
    }, 2_500);

    const page = clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: [1, "trace-1"],
      runContext: {
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: RUN_STARTED_AT_MS,
      },
    });
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS);

    await expect(page).resolves.toMatchObject({ mode: "incremental" });
    expect(deps.traces.assignTopic).toHaveBeenCalledWith(
      expect.objectContaining({ topicId: "billing-1" }),
    );
  });

  /** @scenario "A rebuild's later page waits for the run's topics to be stored" */
  it("fails the page without clustering or recording when the run's topics never land", async () => {
    vi.useFakeTimers();
    const { deps, model } = depsOverAStoredModel({ assigned: 1_100 });
    model.set("old", {
      id: "old",
      name: "Old",
      parentId: null,
      createdAtMs: RUN_STARTED_AT_MS - 3_600_000,
    });

    const page = clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: [1, "trace-1"],
      runContext: {
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: RUN_STARTED_AT_MS,
      },
    });
    const failure = page.then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS + 1_000);

    expect(await failure).toMatchObject({ code: CLUSTERING_ERROR_CODES.INTERNAL });
    expect(deps.evaluations.requestTopicClustering).not.toHaveBeenCalled();
    expect(deps.commands.recordTopics).not.toHaveBeenCalled();
    expect(deps.traces.assignTopic).not.toHaveBeenCalled();
  });

  /** @scenario "A rebuild's later page waits for the run's topics to be stored" */
  it("keeps waiting while the store has written the run's topics but not moved its cursor", async () => {
    vi.useFakeTimers();
    const { deps, model } = depsOverAStoredModel({ assigned: 1_100 });
    model.set("old", {
      id: "old",
      name: "Old",
      parentId: null,
      createdAtMs: RUN_STARTED_AT_MS - 3_600_000,
    });
    model.set("billing-1", {
      id: "billing-1",
      name: "Billing",
      parentId: null,
      createdAtMs: RUN_STARTED_AT_MS + 2_000,
    });

    const failure = clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: [1, "trace-1"],
      runContext: {
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: RUN_STARTED_AT_MS,
      },
    }).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS + 1_000);

    expect(await failure).toMatchObject({ code: CLUSTERING_ERROR_CODES.INTERNAL });
    expect(deps.evaluations.requestTopicClustering).not.toHaveBeenCalled();
  });

  /** @scenario "A rebuild's later page is not released by the seed of a project's first run" */
  it("keeps page 2 waiting while only page 1's pre-ownership seed is stored", async () => {
    vi.useFakeTimers({ now: RUN_STARTED_AT_MS + 1_000 });
    const { deps, model, cursor } = depsOverAStoredModel({ assigned: 1_100 });
    const legacyCreatedAtMs = RUN_STARTED_AT_MS - 30 * 86_400_000;
    model.set("legacy-login", {
      id: "legacy-login",
      name: "Login",
      parentId: null,
      createdAtMs: legacyCreatedAtMs,
    });
    const store = TopicMemoryStore.create();
    store.clustering.set("proj-1", {
      exists: true,
      eligible: true,
      topicModelCursorId: null,
      topicIndex: [],
      modelTopics: [],
      modelSubtopics: [],
      seedTopics: [
        {
          id: "legacy-login",
          name: "Login",
          parentId: null,
          embeddingsModel: "text-embedding-3-small",
          centroid: [0],
          p95Distance: 1,
          automaticallyGenerated: true,
          createdAt: Temporal.Instant.fromEpochMilliseconds(legacyCreatedAtMs),
        },
      ],
    });
    // The seed folds at once; page 1's own record is still queued behind it.
    let owned = false;
    const pendingRecords: (() => Promise<void>)[] = [];
    const foldRecord = deps.commands.recordTopics.getMockImplementation();
    deps.commands.recordTopics.mockImplementation(
      async (command: { source: string; occurredAt: number }) => {
        if (command.source === "seed") {
          owned = true;
          cursor.occurredAtMs = Math.max(cursor.occurredAtMs, command.occurredAt);
          return;
        }
        pendingRecords.push(async () => {
          await foldRecord?.(command);
        });
      },
    );
    deps.repository.findTopicModelCursor.mockImplementation(async () =>
      owned ? { id: "topicmodel_1", occurredAtMs: cursor.occurredAtMs } : null,
    );
    const migration = LegacyImportTopicClusteringMigration.create({
      repository: MemoryTopicClusteringRepository.create(store),
      claims: MemoryTopicClusteringClaimRepository.create(),
      commands: deps.commands,
      schedule: { findNextWakeAt: vi.fn().mockResolvedValue(null) },
    });
    deps.migration.seedProjectTopicModel.mockImplementation(async (projectId: string) =>
      migration.seedProjectTopicModel(projectId),
    );

    const first = await clusterTopicsForProject(deps, {
      projectId: "proj-1",
      runContext: { runId: "run-1", page: 1 },
    });
    setTimeout(() => {
      for (const fold of pendingRecords) void fold();
    }, 2_500);
    const second = clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: first.nextSearchAfter!,
      runContext: {
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: RUN_STARTED_AT_MS,
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(second).resolves.toMatchObject({ mode: "incremental" });
    expect(deps.evaluations.requestTopicClustering).not.toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "incremental",
        params: expect.objectContaining({
          topics: expect.arrayContaining([expect.objectContaining({ id: "legacy-login" })]),
        }),
      }),
    );
    expect(deps.traces.assignTopic).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: "trace-0", topicId: "billing-1" }),
    );
  });

  /** @scenario "An incremental run's later page waits for the topics its earlier page created" */
  it("hands an incremental page the topic its run's earlier page created", async () => {
    vi.useFakeTimers();
    const { deps, model, cursor } = depsOverAStoredModel({ assigned: 5_000 });
    model.set("old", {
      id: "old",
      name: "Billing",
      parentId: null,
      createdAtMs: RUN_STARTED_AT_MS - 3_600_000,
    });
    setTimeout(() => {
      model.set("refunds-1", {
        id: "refunds-1",
        name: "Refunds",
        parentId: null,
        createdAtMs: RUN_STARTED_AT_MS + 2_000,
      });
      cursor.occurredAtMs = RUN_STARTED_AT_MS + 2_000;
    }, 3_500);

    const page = clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: [1, "trace-1"],
      runContext: {
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: RUN_STARTED_AT_MS,
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(page).resolves.toMatchObject({ mode: "incremental" });
    expect(deps.evaluations.requestTopicClustering).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          topics: expect.arrayContaining([expect.objectContaining({ id: "refunds-1" })]),
        }),
      }),
    );
  });

  /** @scenario "An incremental run's later page waits for the topics its earlier page created" */
  it("makes page 3 wait for page 2's record, not only page 1's", async () => {
    vi.useFakeTimers();
    const { deps, model, cursor } = depsOverAStoredModel({ assigned: 5_000 });
    const pageTwoRequestedAtMs = RUN_STARTED_AT_MS + 60_000;
    model.set("billing-1", {
      id: "billing-1",
      name: "Billing",
      parentId: null,
      createdAtMs: RUN_STARTED_AT_MS + 1_000,
    });
    cursor.occurredAtMs = RUN_STARTED_AT_MS + 1_000;
    setTimeout(() => {
      model.set("refunds-2", {
        id: "refunds-2",
        name: "Refunds",
        parentId: null,
        createdAtMs: pageTwoRequestedAtMs + 5_000,
      });
      cursor.occurredAtMs = pageTwoRequestedAtMs + 5_000;
    }, 3_500);

    const page = clusterTopicsForProject(deps, {
      projectId: "proj-1",
      searchAfter: [1, "trace-1"],
      runContext: {
        runId: "run-1",
        page: 3,
        topicsRecorded: true,
        recordedSinceMs: pageTwoRequestedAtMs,
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(page).resolves.toMatchObject({ mode: "incremental" });
    expect(deps.evaluations.requestTopicClustering).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          topics: expect.arrayContaining([expect.objectContaining({ id: "refunds-2" })]),
        }),
      }),
    );
  });

  describe("when the recording page's request time reaches the runner from its callers", () => {
    /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
    it("the runner forwards it, so a later page clusters into the run's topics", async () => {
      const { deps } = depsOverAStoredModel({ assigned: 1_100 });
      const runner = TopicClusteringRunner.create(deps);

      await runner.runClusteringPage({
        projectId: "proj-1",
        searchAfter: null,
        runId: "run-1",
        page: 1,
      });
      const second = await runner.runClusteringPage({
        projectId: "proj-1",
        searchAfter: [1, "trace-1"],
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: RUN_STARTED_AT_MS,
      });

      expect(second.mode).toBe("incremental");
    });

    /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
    it("the manual run hands a later page when the recording page was requested", async () => {
      const runClusteringPage = vi
        .fn()
        .mockResolvedValueOnce({
          mode: "batch",
          tracesProcessed: 20,
          topicsCount: 2,
          subtopicsCount: 0,
          nextSearchAfter: [1, "trace-1"],
        })
        .mockResolvedValueOnce({
          mode: "incremental",
          tracesProcessed: 20,
          topicsCount: 0,
          subtopicsCount: 0,
        });

      await TopicClusteringManualRunService.create({ runner: { runClusteringPage } }).run({
        projectId: "proj-1",
      });

      const [first, second] = runClusteringPage.mock.calls.map(([params]) => params);
      expect(first).not.toHaveProperty("recordedSinceMs");
      expect(second).toMatchObject({ topicsRecorded: true, recordedSinceMs: expect.any(Number) });
    });
  });
});
