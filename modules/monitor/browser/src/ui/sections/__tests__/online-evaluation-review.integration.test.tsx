/**
 * @vitest-environment jsdom
 *
 * The Review tab of an online evaluation's page: starting and finishing a batch, agreeing and
 * disagreeing result by result, the agreement number and the judge's examples.
 * @see modules/monitor/specs/online-evaluation-review-screens.feature
 */
import type { EvaluationReviews, ReviewBatch, ReviewResult } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const { held, calls } = vi.hoisted(() => ({
  held: {
    reviews: null as unknown,
    result: null as unknown,
    listeners: new Set<() => void>(),
  },
  calls: {
    correct: vi.fn(),
    addExample: vi.fn(),
    removeExample: vi.fn(),
    startBatch: vi.fn(),
    agree: vi.fn(),
    finishBatch: vi.fn(),
  },
}));

type Options = { onSuccess?: (result: unknown) => void; onSettled?: () => void };
type Mutation = { useMutation: (options?: Options) => unknown };
type Query = { useQuery: (input: { evaluationId: string }) => unknown };
/** The slice of the monitor client the page calls on its Review tab. */
type ReviewClient = {
  useUtils: () => unknown;
  monitors: { getById: Query; toggle: Mutation };
  experiments: { getAllByProjectId: Query };
  plan: { getActivePlan: Query };
  evaluations: {
    getOnlineEvaluationResults: Query;
    listOnlineEvaluationSummaries: Query;
    listOnlineEvaluationTopics: Query;
    listOnlineEvaluationBatches: Query;
    getOnlineEvaluationBackfill: Query;
    startOnlineEvaluationBackfill: Mutation;
    stopOnlineEvaluationBackfill: Mutation;
    listOnlineEvaluationLatestResults: Query;
    getEvaluationInputs: Query;
  };
  evaluationReviews: { getReviews: Query; getResult: Query } & Record<
    "correct" | "addExample" | "removeExample" | "startBatch" | "agree" | "finishBatch",
    Mutation
  >;
};

vi.mock("../../../behavior/monitor-api.ts", () => {
  const answered = (data: unknown) => ({
    data,
    error: null,
    isError: false,
    isLoading: false,
    refetch: () => {},
  });
  const subscribe = (listener: () => void) => {
    held.listeners.add(listener);
    return () => held.listeners.delete(listener);
  };
  /** Answers at once with what the test's call returns, then settles as the client does. */
  const mutation = (call: (input: unknown) => unknown): Mutation => ({
    useMutation: (options) => ({
      isPending: false,
      error: null,
      reset: () => {},
      mutate: (input: unknown, own?: Options) => {
        const result = call(input);
        for (const listener of held.listeners) listener();
        options?.onSuccess?.(result);
        own?.onSuccess?.(result);
        options?.onSettled?.();
      },
    }),
  });
  const invalidate = () => {};
  const monitor = {
    id: "mon_judge",
    name: "Refund within policy",
    checkType: "langevals/llm_boolean",
    level: "trace",
    enabled: true,
    executionMode: "ON_MESSAGE",
    evaluator: null,
  };
  return {
    monitorApi: createApiFixture<ReviewClient>(
      {
        useUtils: () => ({
          evaluationReviews: { getReviews: { invalidate }, getResult: { invalidate } },
          monitors: { getAllForProject: { setData: () => {} }, getById: { setData: () => {} } },
        }),
        monitors: {
          getById: { useQuery: () => answered(monitor) },
          toggle: { useMutation: () => ({ mutate: () => {} }) },
        },
        experiments: { getAllByProjectId: { useQuery: () => answered([]) } },
        plan: { getActivePlan: { useQuery: () => answered(undefined) } },
        evaluations: {
          getOnlineEvaluationResults: { useQuery: () => answered(undefined) },
          listOnlineEvaluationSummaries: { useQuery: () => answered(undefined) },
          listOnlineEvaluationTopics: { useQuery: () => answered(undefined) },
          listOnlineEvaluationBatches: { useQuery: () => answered(undefined) },
          getOnlineEvaluationBackfill: { useQuery: () => answered(undefined) },
          startOnlineEvaluationBackfill: mutation(() => undefined),
          stopOnlineEvaluationBackfill: mutation(() => undefined),
          listOnlineEvaluationLatestResults: { useQuery: () => answered(undefined) },
          getEvaluationInputs: {
            useQuery: ({ evaluationId }) => answered({ input: `Question of ${evaluationId}` }),
          },
        },
        evaluationReviews: {
          getReviews: {
            useQuery: () => answered(useSyncExternalStore(subscribe, () => held.reviews)),
          },
          getResult: {
            useQuery: ({ evaluationId }) =>
              answered({ ...(held.result as ReviewResult), evaluationId }),
          },
          correct: mutation(calls.correct),
          addExample: mutation(calls.addExample),
          removeExample: mutation(calls.removeExample),
          startBatch: mutation(calls.startBatch),
          agree: mutation(calls.agree),
          finishBatch: mutation(calls.finishBatch),
        },
      },
      "monitorApi",
    ),
  };
});

const REVIEWER = ["evaluations:view", "evaluations:manage", "evaluations:update"];

const host = (grants: readonly string[] = [...REVIEWER, "annotations:create"]) =>
  new FakeMonitorHost({
    editorEnabled: true,
    params: { monitorId: "mon_judge" },
    query: { tab: "review" },
    grants: new Set(grants),
  });

const reviews = (overrides: Partial<EvaluationReviews> = {}): EvaluationReviews => ({
  learns: true,
  examples: [],
  maxExamples: 8,
  openBatch: null,
  finishedBatches: [],
  ...overrides,
});

/** A batch over results that all passed; the ids named are reviewed as the test says. */
function openBatch({
  size,
  reviewed = {},
}: {
  size: number;
  reviewed?: Record<string, "agreed" | "corrected">;
}): ReviewBatch {
  const outcomes = Object.values(reviewed);
  return {
    id: "batch_1",
    evaluatorVersion: 3,
    createdAt: 1,
    closedAt: null,
    people: ["Ann"],
    size,
    reviewed: outcomes.length,
    agreed: outcomes.filter((outcome) => outcome === "agreed").length,
    corrected: outcomes.filter((outcome) => outcome === "corrected").length,
    required: 20,
    items: Array.from({ length: size }, (_, at) => {
      const outcome = reviewed[`eval_${at + 1}`];
      return {
        evaluationId: `eval_${at + 1}`,
        traceId: `trace_${at + 1}`,
        passed: true,
        score: null,
        label: null,
        review: outcome ? { outcome, by: "Ann" } : null,
      };
    }),
  };
}

const RESULT: ReviewResult = {
  evaluationId: "eval_1",
  traceId: "trace_1",
  answer: { passed: true, score: null, label: null },
  kind: "pass_fail",
  labels: [],
  reasoning: "The refund is within 30 days.",
  example: { kind: "available", held: 0, max: 8 },
  correction: null,
};

beforeAll(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  held.reviews = reviews();
  held.result = RESULT;
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

describe("given a person opens an online evaluation", () => {
  /** @scenario The page has a Results and a Review tab */
  it("opens on Results, with Review one click away", async () => {
    const onResults = new FakeMonitorHost({
      editorEnabled: true,
      params: { monitorId: "mon_judge" },
      grants: new Set(REVIEWER),
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, onResults);
    expect(screen.queryByTestId("review-tab")).not.toBeInTheDocument();
    expect(screen.getByText("30 days")).toBeInTheDocument();

    await userEvent.click(screen.getByText("Review"));

    expect(await screen.findByTestId("review-tab")).toBeInTheDocument();
    expect(screen.queryByText("30 days")).not.toBeInTheDocument();
  });
});

describe("given an online evaluation with no reviews", () => {
  /** @scenario An online evaluation with no reviews explains them */
  it("says there are none, and starts a batch", async () => {
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByText("No reviews yet")).toBeInTheDocument();
    expect(screen.queryByTestId("review-agreement")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start a review batch" }));

    expect(calls.startBatch).toHaveBeenCalledWith({ projectId: "proj-1", monitorId: "mon_judge" });
  });
});

describe("given an open batch", () => {
  /** @scenario A person reviews a batch result by result */
  it("moves to the next result after each review, and says how many are left", async () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 25 }) });
    calls.agree.mockImplementation(() => {
      held.reviews = reviews({
        openBatch: openBatch({ size: 25, reviewed: { eval_1: "agreed" } }),
      });
    });
    calls.correct.mockImplementation(() => {
      const reviewed = { eval_1: "agreed", eval_2: "corrected" } as const;
      held.reviews = reviews({ openBatch: openBatch({ size: 25, reviewed }) });
      return { annotationId: "annotation_1" };
    });
    calls.addExample.mockReturnValue({ count: 1, max: 8, version: 4, heldOnLabel: null });
    const page = host();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, page);
    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_1");
    expect(screen.getByTestId("review-opened")).toHaveTextContent("The refund is within 30 days.");

    await userEvent.click(screen.getByRole("button", { name: "Agree" }));

    expect(calls.agree).toHaveBeenCalledWith({
      projectId: "proj-1",
      batchId: "batch_1",
      evaluationId: "eval_1",
    });
    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_2");

    await userEvent.click(screen.getByRole("button", { name: "Disagree" }));
    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));

    expect(calls.correct).toHaveBeenCalledWith(
      expect.objectContaining({ evaluationId: "eval_2", correction: { passed: false } }),
    );
    expect(page.successes[0]?.title).toBe("Correction saved");
    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_3");
    const [first, second] = screen.getAllByTestId("review-item");
    expect(first).toHaveTextContent("Agreed by Ann");
    expect(second).toHaveTextContent("Corrected by Ann");
    expect(screen.getByTestId("review-progress")).toHaveTextContent(
      "2 of 25 reviewed. 18 more before you can finish.",
    );
    expect(screen.getByRole("button", { name: "Finish batch" })).toBeDisabled();
  });

  /** @scenario A small batch says why it is small */
  it("says its version had few results, and nothing when it had enough", () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 3 }) });
    const { unmount } = renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("review-progress")).toHaveTextContent(
      "Version 3 of the judge had only 3 results to review.",
    );
    unmount();

    held.reviews = reviews({ openBatch: openBatch({ size: 20 }) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("review-progress")).not.toHaveTextContent("of the judge had only");
  });

  /** @scenario A person reviews a batch result by result */
  it("opens the result's trace", async () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 25 }) });
    const page = host();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, page);

    await userEvent.click(screen.getByRole("button", { name: "Open trace" }));

    expect(page.overlays).toEqual([{ drawer: "traceV2Details", params: { traceId: "trace_1" } }]);
  });
});

describe("given a finished batch", () => {
  const finished = {
    ...openBatch({ size: 40 }),
    closedAt: 2,
    reviewed: 40,
    agreed: 36,
    corrected: 4,
    people: ["Ann", "Ben"],
  };

  /** @scenario A finished batch shows the agreement number */
  it("shows the agreement number and its disagreements, the earlier ones below", () => {
    const earlier = { ...finished, id: "batch_0", evaluatorVersion: 2, reviewed: 20, agreed: 15 };
    held.reviews = reviews({ finishedBatches: [finished, earlier] });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const card = screen.getByTestId("review-agreement");
    expect(card).toHaveTextContent("Agrees with your reviews: 36 of 40");
    expect(card).toHaveTextContent("4 disagreements. Version 3, by Ann and Ben");
    expect(screen.getByTestId("review-earlier")).toHaveTextContent("15 of 20 agreed");
    expect(screen.getByRole("button", { name: "Start a review batch" })).toBeInTheDocument();
  });
});

describe("given a judge holding two examples", () => {
  const examples = [
    {
      annotationId: "a1",
      variables: { input: "Can I return shoes?" },
      expected: { passed: false },
      note: "Worn",
    },
    {
      annotationId: "a2",
      variables: { input: "Refund my order" },
      expected: { passed: true },
      note: "",
    },
  ];

  /** @scenario The judge's examples can be read and removed */
  it("removes one and leaves the other", async () => {
    held.reviews = reviews({ examples });
    calls.removeExample.mockImplementation(() => {
      held.reviews = reviews({ examples: examples.slice(1) });
      return { count: 1, max: 8, version: 5, heldOnLabel: null };
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const [shoes] = screen.getAllByTestId("review-example");
    expect(shoes).toHaveTextContent("Can I return shoes?Should be Fail. Worn");

    await userEvent.click(within(shoes!).getByRole("button", { name: /^Remove example/ }));

    expect(calls.removeExample).toHaveBeenCalledWith(
      expect.objectContaining({ monitorId: "mon_judge", annotationId: "a1" }),
    );
    expect(screen.getAllByTestId("review-example")).toHaveLength(1);
    expect(screen.getByTestId("review-examples")).toHaveTextContent("Refund my order");
  });

  /** @scenario Someone who may only view reads reviews without changing them */
  it("offers a viewer nothing to change", () => {
    held.reviews = reviews({ examples, openBatch: openBatch({ size: 25 }) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host(["evaluations:view"]));

    expect(screen.getAllByTestId("review-example")).toHaveLength(2);
    expect(screen.getByTestId("review-progress")).toBeInTheDocument();
    for (const name of [/Remove/, "Finish batch", "Start a review batch", "Agree", "Disagree"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });
});
