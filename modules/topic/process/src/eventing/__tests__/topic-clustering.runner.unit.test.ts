import { nowInstant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { clusterTopicsForProject } from "../topic-clustering-runner.intent.ts";
import { fakeRunnerDeps, tracePage } from "./topic-clustering-runner.fixture.ts";

function depsReading(options: { assigned?: number; page: ReturnType<typeof tracePage> }) {
  const deps = fakeRunnerDeps();
  deps.traces.readTopicClusteringCounts.mockResolvedValue({
    totalTracesCount: 100,
    recentTracesCount: 100,
    assignedTracesCount: options.assigned ?? 0,
  });
  deps.traces.readTopicClusteringPage.mockResolvedValue(options.page);
  return deps;
}

describe("clusterTopicsForProject", () => {
  describe("when trace answers the counts and a page", () => {
    it("reads the counts and one page through trace", async () => {
      const deps = depsReading({ page: tracePage(0) });

      const outcome = await clusterTopicsForProject(deps, { projectId: "proj-1" });

      expect(deps.traces.readTopicClusteringCounts).toHaveBeenCalledWith({ projectId: "proj-1" });
      expect(deps.traces.readTopicClusteringPage).toHaveBeenCalledWith({
        projectId: "proj-1",
        isIncrementalProcessing: false,
        topicIds: [],
        subtopicIds: [],
      });
      expect(outcome.skippedReason).toBe("not_enough_traces");
      expect(outcome.nextSearchAfter).toBeUndefined();
    });

    it("returns the next-page cursor when a full page yields zero usable traces", async () => {
      // A full page of empty-input traces clusters nothing, but the cursor
      // must still advance or older eligible traces are stranded.
      const deps = depsReading({
        page: {
          traces: [],
          lastSort: [1_700_000_000_000, "trace-14"],
          returnedCount: 15,
          occurredAtMsByTraceId: {},
          danglingByTraceId: {},
        },
      });

      const outcome = await clusterTopicsForProject(deps, { projectId: "proj-1" });

      expect(outcome.skippedReason).toBe("not_enough_traces");
      expect(outcome.nextSearchAfter).toEqual([1_700_000_000_000, "trace-14"]);
    });

    it("sends the page's traces to clustering", async () => {
      const deps = depsReading({ page: tracePage(12) });

      await clusterTopicsForProject(deps, { projectId: "proj-1" });

      const body = deps.evaluations.requestTopicClustering.mock.calls[0]?.[0]?.params;
      expect(body?.traces).toHaveLength(12);
      expect(body?.traces[0]?.input).toBe("User message 0");
    });

    /** @scenario A retried topic clustering page reports its provider usage under the same request id */
    it("names the outbox run and page it serves, so a retry reports its usage once", async () => {
      const deps = depsReading({ page: tracePage(12) });
      const page = { projectId: "proj-1", runContext: { runId: "run-7", page: 2 } };

      await clusterTopicsForProject(deps, page);
      await clusterTopicsForProject(deps, page);

      const keys = deps.evaluations.requestTopicClustering.mock.calls.map(
        ([request]) => request.requestKey,
      );
      expect(keys).toEqual(["run:run-7:page-2", "run:run-7:page-2"]);
    });

    /** @scenario "Topic clustering's model calls to a bound hostname go through nlpgo" */
    it("sends the proxied parameters in the body and the engine headers as headers", async () => {
      const deps = depsReading({ page: tracePage(12) });
      deps.models.prepareModelCall.mockImplementation(async ({ model }: { model: string }) =>
        model === "openai/gpt-5-mini"
          ? {
              parameters: { model: "openai/custom/judge", api_base: "http://nlp/go/proxy/v1" },
              headers: { "X-LangWatch-Engine-Proxy": "http://nlp/go/proxy/v1" },
            }
          : { parameters: { model }, headers: {} },
      );

      await clusterTopicsForProject(deps, { projectId: "proj-1" });

      const request = deps.evaluations.requestTopicClustering.mock.calls[0]?.[0];
      expect(request?.headers).toEqual({ "X-LangWatch-Engine-Proxy": "http://nlp/go/proxy/v1" });
      expect(request?.params.litellm_params).toEqual({
        model: "openai/custom/judge",
        api_base: "http://nlp/go/proxy/v1",
      });
      expect(request?.params.embeddings_litellm_params).toMatchObject({
        model: "text-embedding-3-small",
      });
    });

    it("passes the cursor through to trace", async () => {
      const deps = depsReading({ page: tracePage(0) });
      const searchAfter: [number, string] = [1_700_000_000_000, "trace-xyz"];

      await clusterTopicsForProject(deps, { projectId: "proj-1", searchAfter });

      expect(deps.traces.readTopicClusteringPage).toHaveBeenCalledWith(
        expect.objectContaining({ searchAfter }),
      );
    });
  });

  describe("when trace cannot answer the counts", () => {
    it("fails the page with trace's error", async () => {
      const deps = fakeRunnerDeps();
      deps.traces.readTopicClusteringCounts.mockRejectedValue(new Error("trace unavailable"));

      await expect(clusterTopicsForProject(deps, { projectId: "proj-1" })).rejects.toThrow(
        "trace unavailable",
      );
    });
  });

  describe("when topics were just created by the run's previous page", () => {
    // The cadence gate throttles run STARTS only — a continuation page
    // (searchAfter present) must go through.
    const freshTopics = [{ id: "topic-1", parentId: null, createdAt: nowInstant() }];

    let deps: ReturnType<typeof fakeRunnerDeps>;

    beforeEach(() => {
      deps = depsReading({ page: tracePage(0) });
      deps.repository.findTopicIndexRows.mockResolvedValue(freshTopics);
    });

    it("skips a NEW run as recently clustered", async () => {
      const outcome = await clusterTopicsForProject(deps, { projectId: "proj-1" });

      expect(outcome.skippedReason).toBe("recently_clustered");
      expect(deps.traces.readTopicClusteringPage).not.toHaveBeenCalled();
    });

    it("lets a continuation page through instead of ending the walk", async () => {
      const outcome = await clusterTopicsForProject(deps, {
        projectId: "proj-1",
        searchAfter: [1_700_000_000_000, "trace-xyz"],
      });

      expect(outcome.skippedReason).not.toBe("recently_clustered");
      expect(deps.traces.readTopicClusteringPage).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the clustering or the embeddings provider is disabled", () => {
    /** @scenario "A disabled embeddings provider skips the run like a disabled clustering provider" */
    it.each(["clustering", "embeddings"] as const)(
      "skips the run as not configured when the %s provider is disabled",
      async (disabled) => {
        const deps = depsReading({ page: tracePage(12) });
        if (disabled === "clustering") {
          deps.models.findExecutionProviders.mockResolvedValue({ openai: { enabled: false } });
        } else {
          deps.models.resolveEmbeddingsModel.mockResolvedValue({
            model: "openai/text-embedding-3-small",
            modelProvider: { enabled: false },
          });
        }

        const outcome = await clusterTopicsForProject(deps, { projectId: "proj-1" });

        expect(outcome.skippedReason).toBe("not_configured");
        expect(deps.evaluations.requestTopicClustering).not.toHaveBeenCalled();
      },
    );
  });

  describe("when the project carries enough assigned traces for incremental mode", () => {
    it("asks trace for the traces outside the known topics", async () => {
      const deps = depsReading({ assigned: 1200, page: tracePage(0) });
      deps.repository.findTopicIndexRows.mockResolvedValue([
        { id: "topic-1", parentId: null, createdAt: nowInstant() },
        { id: "sub-1", parentId: "topic-1", createdAt: nowInstant() },
      ]);

      await clusterTopicsForProject(deps, { projectId: "proj-1" });

      expect(deps.traces.readTopicClusteringPage).toHaveBeenCalledWith({
        projectId: "proj-1",
        isIncrementalProcessing: true,
        topicIds: ["topic-1"],
        subtopicIds: ["sub-1"],
      });
    });
  });
  describe("when a full rebuild walks several pages", () => {
    function depsClusteringATopic() {
      const deps = depsReading({ page: tracePage(12) });
      deps.evaluations.requestTopicClustering.mockResolvedValue({
        kind: "clustered",
        response: {
          topics: [{ id: "topic-a", name: "A", centroid: [0], p95_distance: 1 }],
          subtopics: [],
          traces: [],
          cost: null,
        },
      });
      return deps;
    }

    /** @scenario "A rebuild replaces the project's topics on the first page that records any" */
    it.each([
      [1, undefined, "replace"],
      [2, undefined, "merge"],
      [3, undefined, "merge"],
      [2, false, "replace"],
      [3, true, "merge"],
    ] as const)(
      "page %i, earlier pages recorded %s: saves with mode %s",
      async (page, recorded, mode) => {
        const deps = depsClusteringATopic();

        await clusterTopicsForProject(deps, {
          projectId: "proj-1",
          runContext: {
            runId: "run-1",
            page,
            ...(recorded === undefined ? {} : { topicsRecorded: recorded }),
          },
          ...(page > 1 ? { searchAfter: [1, "trace-1"] as [number, string] } : {}),
        });

        expect(deps.commands.recordTopics).toHaveBeenCalledWith(expect.objectContaining({ mode }));
      },
    );
  });
});
