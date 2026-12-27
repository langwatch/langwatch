/**
 * @vitest-environment jsdom
 *
 * Settings → Topic Clustering: where the project's topics come from, the way to add an online
 * evaluation that finds them, and the runs the daily clustering left behind.
 * @see modules/topic/specs/topic-readers-switch.feature
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { state, calls } = vi.hoisted(() => ({
  state: {
    status: void 0 as Record<string, unknown> | undefined,
    isStatusError: false,
    pages: [{ outcome: "page", entries: [], hasMore: false, nextCursor: null }] as Record<
      string,
      unknown
    >[],
  },
  calls: { fetchNextPage: vi.fn(), refetchStatus: vi.fn() },
}));

vi.mock("../../../behavior/topic-api.ts", () => ({
  topicApi: {
    topics: {
      getClusteringStatus: {
        useQuery: () => ({
          data: state.status,
          isLoading: false,
          isError: state.isStatusError,
          refetch: calls.refetchStatus,
        }),
      },
      getClusteringRunHistoryPage: {
        useInfiniteQuery: (
          _input: unknown,
          options: { getNextPageParam: (last: Record<string, unknown>) => unknown },
        ) => {
          const last = state.pages.at(-1);
          return {
            data: { pages: state.pages },
            isLoading: false,
            isError: false,
            isFetchingNextPage: false,
            hasNextPage: last ? options.getNextPageParam(last) !== void 0 : false,
            fetchNextPage: calls.fetchNextPage,
            refetch: vi.fn(),
          };
        },
      },
    },
  },
}));

import { FakeTopicHost, renderWithTopicHost } from "../../../testing.tsx";
import TopicClusteringScreen from "../topic-clustering.screen.tsx";

const TOPICS_FROM = (topicsEvaluationId: string | null) => ({ topicsEvaluationId });

beforeEach(() => {
  vi.clearAllMocks();
  state.status = TOPICS_FROM(null);
  state.isStatusError = false;
  state.pages = [{ outcome: "page", entries: [], hasMore: false, nextCursor: null }];
});

afterEach(cleanup);

describe("given no project is in scope", () => {
  it("renders nothing rather than a card about nothing", () => {
    const { container } = renderWithTopicHost(
      <TopicClusteringScreen />,
      new FakeTopicHost({ project: null }),
    );

    expect(container.textContent).toBe("");
  });
});

const acme = () => new FakeTopicHost({ project: { id: "project-1", slug: "acme" } });

describe("given an online evaluation finds the project's topics", () => {
  /** @scenario "The topic settings show where a project's topics come from" */
  it("links to the evaluation instead of offering to add one", () => {
    state.status = TOPICS_FROM("monitor_topics");

    renderWithTopicHost(<TopicClusteringScreen />, acme());

    expect(
      screen.getByRole("link", { name: "Open the online evaluation" }).getAttribute("href"),
    ).toBe("/acme/online-evaluations/monitor_topics");
    expect(screen.queryByRole("link", { name: "Add topic clustering" })).toBeNull();
  });
});

describe("given no online evaluation finds the project's topics", () => {
  /** @scenario "The topic settings offer the topic clustering template when nothing finds topics" */
  it("offers one button, which opens the topic clustering template", () => {
    renderWithTopicHost(<TopicClusteringScreen />, acme());

    expect(screen.getByText("New traces get no topics")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add topic clustering" }).getAttribute("href")).toBe(
      "/acme/online-evaluations/new?template=topic-clustering",
    );
    expect(screen.queryByRole("button", { name: /run topic clustering/i })).toBeNull();
  });
});

describe("given where the topics come from could not be read", () => {
  it("says so with a retry, and does not claim the project has none", () => {
    state.status = void 0;
    state.isStatusError = true;

    renderWithTopicHost(<TopicClusteringScreen />, acme());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(calls.refetchStatus).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("New traces get no topics")).toBeNull();
  });
});

const run = (runId: string, overrides: Record<string, unknown> = {}) => ({
  runId,
  startedAt: Date.now() - 60_000,
  trigger: "scheduled",
  outcome: "completed",
  mode: "incremental",
  skippedReason: null,
  errorCode: null,
  isErrorUserActionable: false,
  tracesProcessed: 12,
  topicsCount: 2,
  subtopicsCount: 3,
  ...overrides,
});

describe("given runs the daily clustering left behind", () => {
  const show = (overrides: Record<string, unknown>) => {
    state.pages = [
      { outcome: "page", entries: [run("run-1", overrides)], hasMore: false, nextCursor: null },
    ];
    renderWithTopicHost(<TopicClusteringScreen />);
  };

  /** @scenario "The topic settings promise no further daily run" */
  it("says a failed run failed and promises no retry", () => {
    show({ outcome: "failed", errorCode: "unexpected" });

    expect(screen.getByText("Failed on our side.")).toBeTruthy();
    expect(screen.queryByText(/next scheduled run|retries/i)).toBeNull();
  });

  /** @scenario "A clustering run refused for its Codex model is recorded as failed" */
  it("names a reason the member could fix in our own words", () => {
    show({ outcome: "failed", errorCode: "model_restricted", isErrorUserActionable: true });

    expect(screen.getByText("This model can't run topic clustering.")).toBeTruthy();
  });

  it("says no new topics were found instead of organizing into zero", () => {
    show({ mode: null, tracesProcessed: 51, topicsCount: 0, subtopicsCount: 0 });

    expect(screen.getByText(/found no new topics in 51 traces/i)).toBeTruthy();
    expect(screen.queryByText(/into 0 topics/i)).toBeNull();
  });
});

describe("given a project the daily clustering never ran for", () => {
  /** @scenario "The topic settings promise no further daily run" */
  it("shows no run history", () => {
    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.queryByText("Earlier daily runs")).toBeNull();
  });
});

describe("given a run history with more runs than one page", () => {
  it("asks the server for the next page from Load more", () => {
    state.pages = [
      { outcome: "page", entries: [run("run-1")], hasMore: true, nextCursor: "run-1" },
    ];
    renderWithTopicHost(<TopicClusteringScreen />);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(calls.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it("shows every loaded page in order and ends without the button", () => {
    state.pages = [
      { outcome: "page", entries: [run("run-1")], hasMore: true, nextCursor: "run-1" },
      { outcome: "page", entries: [run("run-2")], hasMore: false, nextCursor: null },
    ];
    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});

describe("given the history moved past the reader's place", () => {
  it("says so and offers the newest runs instead of Load more", () => {
    state.pages = [
      { outcome: "page", entries: [run("run-1")], hasMore: true, nextCursor: "run-1" },
      { outcome: "cursor_expired" },
    ];
    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getByText(/history moved on/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show newest runs" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});
