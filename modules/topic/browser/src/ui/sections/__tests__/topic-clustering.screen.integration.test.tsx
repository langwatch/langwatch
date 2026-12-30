/**
 * @vitest-environment jsdom
 *
 * Settings → Topic Clustering: what the card says about a run that failed vs. one already underway.
 * Actionable failures use fixed copy; "already running" is a success notice, not an error.
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { state, calls } = vi.hoisted(() => ({
  state: {
    status: void 0 as Record<string, unknown> | undefined,
    triggerResult: { started: true } as { started: boolean; reason?: string },
    pages: [{ outcome: "page", entries: [], hasMore: false, nextCursor: null }] as Record<
      string,
      unknown
    >[],
  },
  calls: { trigger: vi.fn(), invalidate: vi.fn(), fetchNextPage: vi.fn() },
}));

vi.mock("../../../behavior/topic-api.ts", () => ({
  topicApi: {
    useUtils: () => ({
      topics: {
        getClusteringStatus: { invalidate: calls.invalidate },
        getClusteringRunHistoryPage: { invalidate: calls.invalidate },
      },
    }),
    topics: {
      getClusteringStatus: {
        useQuery: () => ({ data: state.status, isLoading: false }),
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
      triggerTopicClustering: {
        useMutation: (options?: { onSuccess?: (result: { started: boolean }) => void }) => ({
          isPending: false,
          mutate: (input: unknown) => {
            calls.trigger(input);
            options?.onSuccess?.(state.triggerResult);
          },
        }),
      },
    },
  },
}));

import { FakeTopicHost, renderWithTopicHost } from "../../../testing.tsx";
import TopicClusteringScreen from "../topic-clustering.screen.tsx";

const settledStatus = (overrides: Record<string, unknown>) => ({
  isRunInFlight: false,
  lastRunAt: null,
  lastRunOutcome: null,
  lastRunMode: null,
  lastRunSkippedReason: null,
  lastRunErrorCode: null,
  isLastRunErrorUserActionable: false,
  lastRunTracesProcessed: 0,
  lastRunTopicsCount: 0,
  lastRunSubtopicsCount: 0,
  nextRunAt: null,
  topicsEvaluationId: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.status = settledStatus({});
  state.triggerResult = { started: true };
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

describe("given the last run failed for a reason the customer can fix", () => {
  it("names the reason in our own words", () => {
    state.status = settledStatus({
      lastRunOutcome: "failed",
      lastRunErrorCode: "model_not_configured",
      isLastRunErrorUserActionable: true,
    });

    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getByText("No model is set up for topic clustering")).toBeTruthy();
  });

  describe("when the model is restricted to coding-assistant features", () => {
    /** @scenario "A clustering run refused for its Codex model is recorded as failed" */
    it("explains the restriction and where to pick another model", () => {
      state.status = settledStatus({
        lastRunOutcome: "failed",
        lastRunErrorCode: "model_restricted",
        isLastRunErrorUserActionable: true,
      });

      renderWithTopicHost(<TopicClusteringScreen />);

      expect(screen.getByText("This model can't run topic clustering")).toBeTruthy();
      expect(screen.getByText(/licensed for coding-assistant features only/)).toBeTruthy();
    });
  });
});

describe("given the last run failed for a reason the customer cannot fix", () => {
  it("says so once and offers no action", () => {
    state.status = settledStatus({
      lastRunOutcome: "failed",
      lastRunErrorCode: "unexpected",
      isLastRunErrorUserActionable: false,
    });

    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getByText(/failed on our side/i)).toBeTruthy();
  });
});

describe("when a run is asked for while one is already underway", () => {
  it("reports it as information rather than as a failure", () => {
    state.triggerResult = { started: false };
    const { host } = renderWithTopicHost(<TopicClusteringScreen />);

    fireEvent.click(screen.getByRole("button", { name: /run topic clustering/i }));

    expect(host.failures).toHaveLength(0);
    expect(host.successes).toHaveLength(0);
    expect(host.infos.at(-1)?.title).toBe("A run is already in progress");
  });
});

describe("given the project's topics come from its topic clustering evaluation", () => {
  /** @scenario "The topic settings show where a moved project's topics come from" */
  it("links to the evaluation instead of offering a manual run", () => {
    state.status = settledStatus({ topicsEvaluationId: "monitor_topics" });

    renderWithTopicHost(
      <TopicClusteringScreen />,
      new FakeTopicHost({ project: { id: "project-1", slug: "acme" } }),
    );

    expect(screen.queryByRole("button", { name: /run topic clustering/i })).toBeNull();
    expect(screen.queryByText("Next scheduled run")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Open the Topics evaluation" }).getAttribute("href"),
    ).toBe("/acme/online-evaluations/monitor_topics");
  });

  it("says no run started when a page opened before the switch asks for one", () => {
    state.triggerResult = { started: false, reason: "topics_from_evaluation" };
    const { host } = renderWithTopicHost(<TopicClusteringScreen />);

    fireEvent.click(screen.getByRole("button", { name: /run topic clustering/i }));

    expect(host.successes).toHaveLength(0);
    expect(host.infos.at(-1)?.title).toBe("Topics now come from an online evaluation");
  });
});

describe("when a run is asked for and starts", () => {
  it("asks for the project in scope and says the run began", () => {
    const { host } = renderWithTopicHost(<TopicClusteringScreen />);

    fireEvent.click(screen.getByRole("button", { name: /run topic clustering/i }));

    expect(calls.trigger).toHaveBeenCalledWith({ projectId: "project-1" });
    expect(host.successes.at(-1)?.title).toBe("Topic clustering started");
  });
});

describe("given the last run completed without finding any topic", () => {
  it("says no new topics were found instead of organizing into zero", () => {
    state.status = settledStatus({ lastRunOutcome: "completed", lastRunTracesProcessed: 51 });

    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getByText(/found no new topics in 51 traces/i)).toBeTruthy();
    expect(screen.queryByText(/into 0 topics/i)).toBeNull();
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

describe("given a failed daily run in the history", () => {
  const failed = () => {
    state.pages = [
      {
        outcome: "page",
        entries: [run("run-1", { outcome: "failed", errorCode: "unexpected" })],
        hasMore: false,
        nextCursor: null,
      },
    ];
  };

  it("says it retries at the next scheduled run for a project on the daily clustering", () => {
    failed();

    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getAllByText(/retries automatically at the next scheduled run/i)).toHaveLength(1);
  });

  /** @scenario "The topic settings show where a moved project's topics come from" */
  it("promises no retry once the project's topics come from its evaluation", () => {
    failed();
    state.status = settledStatus({ topicsEvaluationId: "monitor_topics" });

    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.queryByText(/retries automatically/i)).toBeNull();
    expect(
      screen.getByText(/the topics evaluation has replaced the daily clustering/i),
    ).toBeTruthy();
  });
});

describe("given a run whose model the provider no longer offers", () => {
  /** @scenario "The topic settings say when the model is not offered to the key" */
  it("says so for the last run and in the history, and points at the default models", () => {
    const failure = { errorCode: "model_unavailable", isErrorUserActionable: true };
    state.status = settledStatus({
      lastRunOutcome: "failed",
      lastRunErrorCode: failure.errorCode,
      isLastRunErrorUserActionable: true,
    });
    state.pages = [
      {
        outcome: "page",
        entries: [run("run-1", { outcome: "failed", ...failure })],
        hasMore: false,
        nextCursor: null,
      },
    ];

    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getAllByText(/doesn't offer the model/).length).toBeGreaterThan(1);
    expect(screen.getAllByText(/another Fast or Embeddings model/).length).toBeGreaterThan(0);
  });
});

describe("given a run history with no runs", () => {
  it("names what makes the first run and links the topic clustering docs", () => {
    renderWithTopicHost(<TopicClusteringScreen />);

    expect(screen.getByText(/no runs yet/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /about topic clustering/i }).getAttribute("href")).toBe(
      "https://langwatch.ai/docs/features/topic-clustering",
    );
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
