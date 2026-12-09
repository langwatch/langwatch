/** @vitest-environment jsdom */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ topicCountInputs: [] as unknown[] }));

vi.mock("@langwatch/browser-host/read-freshness", () => ({
  useReadFreshness: () => ({ asOf: null, confirmed: true }),
}));

vi.mock("../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    analytics: {
      getTimeseries: {
        useQuery: () => ({
          data: {
            previousPeriod: [],
            currentPeriod: [
              {
                date: "2026-06-01",
                "topics.topics": {
                  topic_a1: { "metadata.trace_id/cardinality": 30 },
                  topic_b2: { "metadata.trace_id/cardinality": 20 },
                  unknown: { "metadata.trace_id/cardinality": 10 },
                },
              },
            ],
          },
          error: null,
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
        }),
      },
    },
    topics: {
      getTopicCounts: {
        useQuery: (input: unknown, options: { enabled?: boolean }) => {
          if (options.enabled !== false) reads.topicCountInputs.push(input);
          return {
            data: {
              topicCounts: [
                { id: "topic_a1", name: "Data Queries", count: 30 },
                { id: "topic_b2", name: "Billing Questions", count: 20 },
              ],
              subtopicCounts: [],
            },
          };
        },
      },
    },
    useUtils: () => ({ analytics: { getTimeseries: { refetch: vi.fn() } } }),
  },
}));

vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof rechartsModule>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <actual.ResponsiveContainer width={800} height={400}>
        {children as never}
      </actual.ResponsiveContainer>
    ),
  };
});

import type * as rechartsModule from "recharts";

import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../testing.tsx";
import { CustomGraph, type CustomGraphInput } from "../custom-graph.tsx";

afterEach(() => {
  cleanup();
  reads.topicCountInputs = [];
});

/** The Topics tab's "Most Discussed Topics" chart. */
const mostDiscussedTopics: CustomGraphInput = {
  graphId: "mostDiscussedTopics",
  graphType: "horizontal_bar",
  series: [
    {
      name: "Traces count",
      colorSet: "colors",
      metric: "metadata.trace_id",
      aggregation: "cardinality",
    },
  ],
  groupBy: "topics.topics",
  includePrevious: false,
  timeScale: "full",
  height: 300,
};

function plottedGroups(): string[] {
  return [...document.querySelectorAll(".recharts-cartesian-axis-tick-value")].map(
    (node) => node.textContent ?? "",
  );
}

function renderGraph(input: CustomGraphInput, host = new StubAnalyticsHost()) {
  return render(
    <AnalyticsTestHarness host={host}>
      <CustomGraph input={input} />
    </AnalyticsTestHarness>,
  );
}

describe("a chart grouped by topic", () => {
  describe("given the project's topic counts name each topic id", () => {
    /** @scenario "A chart grouped by topic names each topic as the Top Topics list does" */
    it("plots each topic under its name and the topicless bucket as 'No topic'", () => {
      renderGraph(mostDiscussedTopics);

      const groups = plottedGroups().filter((label) => !/^\d/.test(label));
      expect(groups.toSorted()).toEqual(["Billing Questions", "Data Queries", "No topic"]);
      expect(groups.join(" ")).not.toMatch(/topic_|unknown/);
    });

    it("reads the counts under the page filters minus the topic selection, as the list does", () => {
      renderGraph(mostDiscussedTopics);

      expect(reads.topicCountInputs[0]).toMatchObject({
        projectId: "proj-1",
        filters: { "topics.topics": [], "topics.subtopics": [] },
      });
    });
  });

  describe("given an aggregate project, where topics are not clustered", () => {
    it("does not read the topic counts at all", () => {
      const host = new StubAnalyticsHost({
        project: {
          id: "proj-1",
          slug: "test-project",
          name: "Test Project",
          hasFirstMessage: true,
          kind: "aggregate",
        },
      });

      renderGraph(mostDiscussedTopics, host);

      expect(reads.topicCountInputs).toEqual([]);
    });
  });

  describe("given a chart grouped by something else", () => {
    it("does not read the topic counts at all", () => {
      renderGraph({ ...mostDiscussedTopics, groupBy: "metadata.user_id" });

      expect(reads.topicCountInputs).toEqual([]);
    });
  });
});
