import { isCapacityRefusal } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";
import { CLUSTERING_ERROR_CODES, type TopicModelEntry } from "@langwatch/topic-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TopicClusteringManualRunService } from "../../services/topic-clustering-manual-run.service.ts";
import {
  clusterTopicsForProject,
  TOPIC_CLUSTERING_RUN_MODEL_PATIENCE_MS,
  TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS,
  TopicClusteringRunner,
} from "../topic-clustering-runner.intent.ts";
import { themedPage, topicPipelineOverMemory } from "./topic-model-memory.fixture.ts";

const PROJECT_ID = "proj-1";
/** The test clock: page 1 of every run is requested at this instant. */
const NOW_MS = Date.UTC(2026, 11, 3, 10, 0);
const DAY_MS = 86_400_000;

function topicEntry(params: { id: string; name: string; recordedAtMs: number }): TopicModelEntry {
  return {
    id: params.id,
    name: params.name,
    parentId: null,
    embeddingsModel: "text-embedding-3-small",
    centroid: [0],
    p95Distance: 1,
    automaticallyGenerated: true,
    firstRecordedAt: params.recordedAtMs,
  };
}

/** A model an older run left behind, already folded by the projection. */
async function foldOlderModel(
  pipeline: ReturnType<typeof topicPipelineOverMemory>,
  topics: { id: string; name: string }[],
) {
  const recordedAtMs = NOW_MS - 30 * DAY_MS;
  await pipeline.commands.recordTopics({
    tenantId: PROJECT_ID,
    occurredAt: recordedAtMs,
    mode: "replace",
    source: "clustering",
    dedupeKey: "run:older:page-1",
    topics: topics.map((topic) => topicEntry({ ...topic, recordedAtMs })),
  });
  return recordedAtMs;
}

const cursorOf = async (pipeline: ReturnType<typeof topicPipelineOverMemory>) =>
  (await pipeline.repository.findTopicModelCursor(PROJECT_ID))?.occurredAtMs;

const page = (themes: string[], count: number, offset = 0) =>
  themedPage({ themes, count, offset, now: NOW_MS });

describe("a rebuild that walks several pages, over the real topic-model fold", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
  it("ends with one topic per theme when page 1 placed fewer than 1,200 conversations", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(1_100);
    pipeline.queuePages(page(["Billing", "Login"], 20), page(["Billing", "Login"], 8, 20));

    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    const second = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    });

    expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Login"]);
    expect(second.mode).toBe("incremental");
    expect(pipeline.clusteringCalls.map((call) => call.mode)).toEqual(["batch", "incremental"]);
    expect(pipeline.assignments.find((assignment) => assignment.traceId === "trace-20")).toEqual(
      expect.objectContaining({ topicId: "billing-1", isIncremental: true }),
    );
  });

  /** @scenario "A rebuild's later page waits for the run's topics to be stored" */
  it("waits for the run's topics when the stored model still shows an older one", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(1_100);
    const olderAtMs = await foldOlderModel(pipeline, [{ id: "old", name: "Old" }]);
    pipeline.queuePages(page(["Billing", "Login"], 20), page(["Billing", "Login"], 8, 20));
    pipeline.holdFolds();

    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    expect(await cursorOf(pipeline)).toBe(olderAtMs);
    setTimeout(() => void pipeline.releaseFolds(), 2_500);
    const second = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    });
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS);

    await expect(second).resolves.toMatchObject({ mode: "incremental" });
    expect(await cursorOf(pipeline)).toBeGreaterThanOrEqual(NOW_MS);
    const pageTwoCall = pipeline.clusteringCalls[1];
    expect(
      pageTwoCall?.mode === "incremental" && pageTwoCall.params.topics.map((t) => t.id),
    ).toEqual(["billing-1", "login-2"]);
    expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Login"]);
  });

  /** @scenario "A rebuild's later page waits for the run's topics to be stored" */
  it("fails the page without clustering or recording when the run's topics never land", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(1_100);
    await foldOlderModel(pipeline, [{ id: "old", name: "Old" }]);
    pipeline.queuePages(page(["Billing", "Login"], 20), page(["Billing", "Login"], 8, 20));
    pipeline.holdFolds();
    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    const callsBefore = pipeline.clusteringCalls.length;
    const recordsBefore = pipeline.recorded.length;
    const assignmentsBefore = pipeline.assignments.length;

    const failure = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    }).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS + 1_000);

    expect(await failure).toMatchObject({ code: CLUSTERING_ERROR_CODES.INTERNAL });
    expect(pipeline.clusteringCalls).toHaveLength(callsBefore);
    expect(pipeline.recorded).toHaveLength(recordsBefore);
    expect(pipeline.assignments).toHaveLength(assignmentsBefore);
  });

  /** @scenario "A worker backlog that delays storing the run's topics does not end the run" */
  it.each([
    ["is offered again without an attempt within 12 hours", 0, true],
    [
      "fails as any other failure once 12 hours passed",
      TOPIC_CLUSTERING_RUN_MODEL_PATIENCE_MS,
      false,
    ],
  ])("%s", async (_title, waitedMs, isWait) => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    await foldOlderModel(pipeline, [{ id: "old", name: "Old" }]);

    const failure = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: [NOW_MS, "trace-20"],
      runContext: { runId: "run-1", page: 2, recordedSinceMs: NOW_MS - waitedMs },
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS + 1_000);

    expect(await failure).toMatchObject({ code: CLUSTERING_ERROR_CODES.INTERNAL });
    expect(isCapacityRefusal(await failure)).toBe(isWait);
  });

  /** @scenario "A worker backlog that delays storing the run's topics does not end the run" */
  it("looks once when the page is offered again after its minute", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    await foldOlderModel(pipeline, [{ id: "old", name: "Old" }]);

    const failure = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: [NOW_MS, "trace-20"],
      runContext: {
        runId: "run-1",
        page: 2,
        recordedSinceMs: NOW_MS - TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS,
      },
    }).catch((error: unknown) => error);
    // Less than one more look away: a page that polled would not have answered.
    await vi.advanceTimersByTimeAsync(500);

    expect(isCapacityRefusal(await failure)).toBe(true);
  });

  /** @scenario "A rebuild's later page waits for the run's topics to be stored" */
  it("keeps waiting while the store has written the run's topics but not moved its cursor", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(1_100);
    await foldOlderModel(pipeline, [{ id: "old", name: "Old" }]);
    pipeline.queuePages(page(["Billing", "Login"], 20), page(["Billing", "Login"], 8, 20));
    pipeline.holdFolds();
    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    pipeline.writeRowsWithoutCursor(
      ["billing-1", "login-2"].map((id) => ({
        id,
        name: id,
        parentId: null,
        embeddingsModel: "text-embedding-3-small",
        centroid: [0],
        p95Distance: 1,
        automaticallyGenerated: true,
        createdAt: Temporal.Instant.fromEpochMilliseconds(NOW_MS + 1),
      })),
    );
    const callsBefore = pipeline.clusteringCalls.length;

    const failure = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    }).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS + 1_000);

    expect(await failure).toMatchObject({ code: CLUSTERING_ERROR_CODES.INTERNAL });
    expect(pipeline.clusteringCalls).toHaveLength(callsBefore);
  });

  /** @scenario "A rebuild's later page is not released by the seed of a project's first run" */
  it("keeps page 2 waiting while only page 1's pre-ownership seed is stored", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(1_100);
    const legacyCreatedAtMs = NOW_MS - 30 * DAY_MS;
    pipeline.holdLegacyRows([
      {
        id: "legacy-access",
        name: "Account access (legacy)",
        parentId: null,
        embeddingsModel: "text-embedding-3-small",
        centroid: [0],
        p95Distance: 1,
        automaticallyGenerated: true,
        createdAt: Temporal.Instant.fromEpochMilliseconds(legacyCreatedAtMs),
      },
    ]);
    expect(await cursorOf(pipeline)).toBeUndefined();
    pipeline.queuePages(page(["Billing", "Login"], 20), page(["Billing", "Login"], 8, 20));
    pipeline.holdFolds();

    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    // The seed has folded and page 1's own record has not: the cursor carries the seed's time.
    expect(pipeline.recorded.map((record) => record.source)).toEqual(["seed", "clustering"]);
    expect(await cursorOf(pipeline)).toBe(legacyCreatedAtMs);
    setTimeout(() => void pipeline.releaseFolds(), 2_500);
    const second = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(second).resolves.toMatchObject({ mode: "incremental" });
    expect(await cursorOf(pipeline)).toBe(pipeline.recorded[1]?.occurredAt);
    const pageTwoCall = pipeline.clusteringCalls[1];
    expect(
      pageTwoCall?.mode === "incremental" && pageTwoCall.params.topics.map((t) => t.name),
    ).toEqual(["Billing", "Login"]);
    expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Login"]);
  });

  /** @scenario "An incremental run's later page waits for the topics its earlier page created" */
  it("hands an incremental page the topic its run's earlier page created", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(5_000);
    await foldOlderModel(pipeline, [{ id: "billing-old", name: "Billing" }]);
    pipeline.queuePages(page(["Billing", "Refunds"], 20), page(["Refunds"], 8, 20));
    pipeline.holdFolds();

    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    setTimeout(() => void pipeline.releaseFolds(), 3_500);
    const second = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(second).resolves.toMatchObject({ mode: "incremental" });
    const pageTwoCall = pipeline.clusteringCalls[1];
    expect(
      pageTwoCall?.mode === "incremental" && pageTwoCall.params.topics.map((t) => t.id),
    ).toEqual(["billing-old", "refunds-1"]);
    expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Refunds"]);
  });

  /** @scenario "An incremental run's later page waits for the topics its earlier page created" */
  it("makes page 3 wait for page 2's record, not only page 1's", async () => {
    vi.useFakeTimers({ now: NOW_MS });
    const pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
    pipeline.setAssignedTracesCount(5_000);
    await foldOlderModel(pipeline, [{ id: "billing-old", name: "Billing" }]);
    pipeline.queuePages(
      page(["Refunds"], 20),
      page(["Shipping"], 20, 20),
      page(["Refunds", "Shipping"], 8, 40),
    );

    const first = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      runContext: { runId: "run-1", page: 1 },
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const pageTwoRequestedAtMs = Date.now();
    pipeline.holdFolds();
    const second = await clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: first.nextSearchAfter!,
      runContext: { runId: "run-1", page: 2, topicsRecorded: true, recordedSinceMs: NOW_MS },
    });
    // Page 1's record is stored; page 2's is not, so page 3 must not start on page 1's alone.
    expect(await cursorOf(pipeline)).toBeLessThan(pageTwoRequestedAtMs);
    setTimeout(() => void pipeline.releaseFolds(), 3_500);
    const third = clusterTopicsForProject(pipeline.deps, {
      projectId: PROJECT_ID,
      searchAfter: second.nextSearchAfter!,
      runContext: {
        runId: "run-1",
        page: 3,
        topicsRecorded: true,
        recordedSinceMs: pageTwoRequestedAtMs,
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(third).resolves.toMatchObject({ mode: "incremental" });
    const pageThreeCall = pipeline.clusteringCalls[2];
    expect(
      pageThreeCall?.mode === "incremental" && pageThreeCall.params.topics.map((t) => t.name),
    ).toEqual(["Billing", "Refunds", "Shipping"]);
    expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Refunds", "Shipping"]);
  });

  describe("when the recording page's request time reaches the runner from its callers", () => {
    let pipeline: ReturnType<typeof topicPipelineOverMemory>;

    beforeEach(() => {
      vi.useFakeTimers({ now: NOW_MS });
      pipeline = topicPipelineOverMemory({ projectId: PROJECT_ID });
      pipeline.setAssignedTracesCount(1_100);
    });

    /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
    it("the runner forwards it, so a later page clusters into the run's topics", async () => {
      pipeline.queuePages(page(["Billing", "Login"], 20), page(["Billing", "Login"], 8, 20));
      const runner = TopicClusteringRunner.create(pipeline.deps);

      await runner.runClusteringPage({
        projectId: PROJECT_ID,
        searchAfter: null,
        runId: "run-1",
        page: 1,
      });
      const second = await runner.runClusteringPage({
        projectId: PROJECT_ID,
        searchAfter: [1, "trace-19"],
        runId: "run-1",
        page: 2,
        topicsRecorded: true,
        recordedSinceMs: NOW_MS,
      });

      expect(second.mode).toBe("incremental");
      expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Login"]);
    });

    /** @scenario "A rebuild's later pages place their conversations in the topics its earlier page recorded" */
    it("the manual run hands a later page when the recording page was requested", async () => {
      pipeline.queuePages(
        page(["Billing", "Login"], 20),
        page(["Billing", "Login"], 20, 20),
        page([], 0, 40),
      );

      await TopicClusteringManualRunService.create({
        runner: TopicClusteringRunner.create(pipeline.deps),
      }).run({ projectId: PROJECT_ID });

      // Page 2 can only go incremental below 1,200 assigned when it carries the request time.
      expect(pipeline.clusteringCalls.map((call) => call.mode)).toEqual(["batch", "incremental"]);
      expect(await pipeline.storedTopicNames()).toEqual(["Billing", "Login"]);
      expect(new Set(pipeline.assignments.map((assignment) => assignment.topicId))).toEqual(
        new Set(["billing-1", "login-2"]),
      );
    });
  });
});
