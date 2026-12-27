/**
 * @vitest-environment jsdom
 *
 * The Review tab of an online evaluation's page: starting and finishing a batch, agreeing and
 * disagreeing result by result, the agreement number and the judge's examples.
 * @see modules/monitor/specs/online-evaluation-review-screens.feature
 */
import type {
  EvaluationChecks,
  EvaluationRejudge,
  EvaluationReviews,
  ReviewBatch,
  ReviewResult,
} from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import OnlineEvaluationDetailsScreen from "../online-evaluation-details.screen.tsx";

const { held, calls } = vi.hoisted(() => ({
  held: {
    reviews: null as unknown,
    /** The error of the last read of the reviews, which keeps what it had. */
    reviewsError: null as unknown,
    result: null as unknown,
    checks: null as unknown,
    checksError: null as unknown,
    /** When the result was last read; one read before it was opened may be out of date. */
    resultReadAt: Infinity,
    inputsOf: (evaluationId: string): unknown => ({ input: `Question of ${evaluationId}` }),
    /** Saves held back until the test lets them end. */
    late: null as (() => void)[] | null,
    listeners: new Set<() => void>(),
  },
  calls: {
    correct: vi.fn(),
    addExample: vi.fn(),
    removeExample: vi.fn(),
    startBatch: vi.fn(),
    agree: vi.fn(),
    finishBatch: vi.fn(),
    setRejudge: vi.fn(),
    readAgain: vi.fn(),
    getResult: vi.fn(),
    correctionsReread: vi.fn(),
    versionsReread: vi.fn(),
  },
}));

type Options = {
  onSuccess?: (result: unknown) => void;
  onError?: (error: unknown) => void;
  onSettled?: () => void;
};
type Mutation = { useMutation: (options?: Options) => unknown };
type Query = {
  useQuery: (input: { evaluationId: string }, options?: { enabled?: boolean }) => unknown;
};
/** The slice of the monitor client the page calls on its Review tab. */
type ReviewClient = {
  useUtils: () => unknown;
  monitors: { getById: Query; toggle: Mutation; getPiiCheckTerms: Query };
  experiments: { getAllByProjectId: Query };
  plan: { getActivePlan: Query };
  evaluations: {
    getOnlineEvaluationResults: Query;
    availableEvaluators: Query;
    listOnlineEvaluationSummaries: Query;
    listOnlineEvaluationTopics: Query;
    listOnlineEvaluationBatches: Query;
    getOnlineEvaluationBackfill: Query;
    startOnlineEvaluationBackfill: Mutation;
    stopOnlineEvaluationBackfill: Mutation;
    listOnlineEvaluationLatestResults: Query;
    getEvaluationInputs: Query;
  };
  evaluationReviews: { getReviews: Query; getResult: Query; getChecks: Query } & Record<
    | "correct"
    | "addExample"
    | "removeExample"
    | "startBatch"
    | "agree"
    | "finishBatch"
    | "setRejudge",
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
  /** Answers at once with what the test's call returns or throws, then settles. */
  const mutation = (call: (input: unknown) => unknown): Mutation => ({
    useMutation: (options) => {
      const [error, setError] = useState<unknown>(null);
      return {
        isPending: false,
        error,
        reset: () => setError(null),
        mutateAsync: async (input: unknown) => {
          try {
            const result = call(input);
            for (const listener of held.listeners) listener();
            return result;
          } catch (thrown) {
            setError(thrown);
            throw thrown;
          }
        },
        mutate: (input: unknown, own?: Options) => {
          const settle = () => {
            options?.onSuccess?.(undefined);
            own?.onSuccess?.(undefined);
          };
          if (held.late) {
            held.late.push(settle);
            return;
          }
          try {
            const result = call(input);
            for (const listener of held.listeners) listener();
            options?.onSuccess?.(result);
            own?.onSuccess?.(result);
          } catch (thrown) {
            setError(thrown);
            options?.onError?.(thrown);
          }
          options?.onSettled?.();
        },
      };
    },
  });
  const invalidate = () => {};
  const readAgain = { invalidate: calls.readAgain };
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
          evaluationReviews: {
            getReviews: { invalidate },
            getResult: readAgain,
            getChecks: {
              setData: (_evaluation: unknown, updated: unknown) => {
                held.checks = updated;
                for (const listener of held.listeners) listener();
              },
            },
            getCorrections: { invalidate: calls.correctionsReread },
          },
          evaluators: { listVersions: { invalidate: calls.versionsReread } },
          monitors: { getAllForProject: { setData: () => {} }, getById: { setData: () => {} } },
        }),
        monitors: {
          getById: { useQuery: () => answered(monitor) },
          toggle: { useMutation: () => ({ mutate: () => {} }) },
          getPiiCheckTerms: { useQuery: () => answered(undefined) },
        },
        experiments: { getAllByProjectId: { useQuery: () => answered([]) } },
        plan: { getActivePlan: { useQuery: () => answered(undefined) } },
        evaluations: {
          getOnlineEvaluationResults: { useQuery: () => answered(undefined) },
          availableEvaluators: { useQuery: () => answered(undefined) },
          listOnlineEvaluationSummaries: { useQuery: () => answered(undefined) },
          listOnlineEvaluationTopics: { useQuery: () => answered(undefined) },
          listOnlineEvaluationBatches: { useQuery: () => answered(undefined) },
          getOnlineEvaluationBackfill: { useQuery: () => answered(undefined) },
          startOnlineEvaluationBackfill: mutation(() => undefined),
          stopOnlineEvaluationBackfill: mutation(() => undefined),
          listOnlineEvaluationLatestResults: { useQuery: () => answered(undefined) },
          getEvaluationInputs: {
            useQuery: ({ evaluationId }) => answered(held.inputsOf(evaluationId)),
          },
        },
        evaluationReviews: {
          getReviews: {
            useQuery: () => ({
              ...answered(useSyncExternalStore(subscribe, () => held.reviews)),
              error: held.reviewsError,
              isError: held.reviewsError !== null,
            }),
          },
          getResult: {
            useQuery: ({ evaluationId }, options) => {
              if (options?.enabled === false) return { ...answered(undefined), dataUpdatedAt: 0 };
              calls.getResult(evaluationId);
              return {
                ...answered({ ...(held.result as ReviewResult), evaluationId }),
                dataUpdatedAt: held.resultReadAt,
              };
            },
          },
          getChecks: {
            useQuery: () => ({
              ...answered(useSyncExternalStore(subscribe, () => held.checks)),
              error: held.checksError,
              isError: held.checksError !== null,
            }),
          },
          setRejudge: mutation(calls.setRejudge),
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

const ANNOTATOR = [...REVIEWER, "annotations:create", "annotations:view"];

const host = (grants: readonly string[] = ANNOTATOR) =>
  new FakeMonitorHost({
    editorEnabled: true,
    params: { monitorId: "mon_judge" },
    query: { tab: "review" },
    grants: new Set(grants),
  });

const reviews = (overrides: Partial<EvaluationReviews> = {}): EvaluationReviews => ({
  learns: true,
  examples: [],
  examplesVersion: 3,
  runningVersion: 3,
  heldOnLabel: null,
  maxExamples: 8,
  openBatch: null,
  finishedBatches: [],
  ...overrides,
});

const checks = (overrides: Partial<EvaluationChecks> = {}): EvaluationChecks => ({
  isChecked: true,
  thumbs: null,
  rejudge: null,
  ...overrides,
});

const rejudge = (overrides: Partial<EvaluationRejudge> = {}): EvaluationRejudge => ({
  isOn: false,
  isOffered: true,
  model: "openai/gpt-6.3-astra",
  resultsPerDay: 20,
  costPerDayUsd: 0.16,
  lastDay: null,
  stoppedBy: null,
  compared: 0,
  agreed: 0,
  ...overrides,
});

/** A batch over results that all passed; the ids named are reviewed as the test says. */
function openBatch({
  size,
  reviewed = {},
  isOwn = false,
}: {
  size: number;
  /** Whether the reviews are those of the person looking. */
  isOwn?: boolean;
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
        review: outcome ? { outcome, by: "Ann", isOwn } : null,
        isGone: false,
      };
    }),
  };
}

const RESULT: ReviewResult = {
  evaluationId: "eval_1",
  traceId: "trace_1",
  monitorId: "mon_judge",
  answer: { passed: true, score: null, label: null },
  kind: "pass_fail",
  labels: [],
  range: null,
  reasoning: "The refund is within 30 days.",
  example: { kind: "available", held: 0, max: 8 },
  correction: null,
  otherCorrection: null,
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
  held.reviewsError = null;
  held.result = RESULT;
  held.checks = checks();
  held.checksError = null;
  held.resultReadAt = Infinity;
  held.inputsOf = (evaluationId) => ({ input: `Question of ${evaluationId}` });
  held.late = null;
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
      ownCorrectionId: null,
      otherCorrectionId: null,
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
    expect(within(second!).getByRole("button", { name: "Open result 2" })).toBeEnabled();
    expect(screen.getByTestId("review-progress")).toHaveTextContent(
      "2 of 25 reviewed. 18 more before you can finish.",
    );
    expect(screen.getByRole("button", { name: "Finish batch" })).toBeDisabled();
  });

  /** @scenario A correction whose example fails stays open on its result */
  it("keeps the corrected result open when the judge does not take the example", async () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 25 }) });
    calls.correct.mockImplementation(() => {
      const reviewed = { eval_1: "corrected" } as const;
      held.reviews = reviews({ openBatch: openBatch({ size: 25, reviewed }) });
      return { annotationId: "annotation_1" };
    });
    calls.addExample.mockImplementation(() => {
      throw new Error("This judge holds all the examples it can.");
    });
    const page = host();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, page);

    await userEvent.click(screen.getByRole("button", { name: "Disagree" }));
    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));

    const opened = screen.getByTestId("review-opened");
    expect(opened).toHaveTextContent("Question of eval_1");
    expect(opened).toHaveTextContent("Corrected by Ann");
    expect(opened).toHaveTextContent("Your correction is saved, but the judge did not get it.");
    expect(screen.getByTestId("review-progress")).toHaveTextContent("1 of 25 reviewed.");
    expect(page.successes).toEqual([]);
  });

  /** @scenario A person takes back their own correction */
  it("offers Agree on the person's own correction, not on another person's", async () => {
    const corrected = { size: 1, reviewed: { eval_1: "corrected" as const } };
    held.reviews = reviews({ openBatch: openBatch({ ...corrected, isOwn: true }) });
    const { unmount } = renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    await userEvent.click(screen.getByTestId("review-item"));

    await userEvent.click(screen.getByRole("button", { name: "Agree" }));

    expect(calls.agree).toHaveBeenCalledWith(expect.objectContaining({ evaluationId: "eval_1" }));
    unmount();

    held.reviews = reviews({ openBatch: openBatch(corrected) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    await userEvent.click(screen.getByTestId("review-item"));
    expect(screen.getByRole("button", { name: "Disagree" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Agree" })).not.toBeInTheDocument();
  });

  /** @scenario A correction made before the batch shows on its result */
  it.each([
    [false, "Agree deletes it."],
    [true, "Agree deletes it and the example made from it."],
  ])("shows it with what Agree does to it (an example: %s)", async (isExample, words) => {
    held.reviews = reviews({ openBatch: openBatch({ size: 1 }) });
    const correction = {
      annotationId: "annotation_1",
      correction: { passed: false },
      note: "Past 30 days.",
      isExample,
    };
    held.result = { ...RESULT, correction };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("review-own-correction")).toHaveTextContent(
      `You corrected this result: Should be Fail. Past 30 days. ${words}`,
    );
    await userEvent.click(screen.getByRole("button", { name: "Agree" }));
    expect(calls.agree).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ownCorrectionId: "annotation_1", otherCorrectionId: null }),
    );
  });

  /** @scenario Another person's correction made before the batch shows on its result */
  it("shows who corrected it in place of Agree, and keeps that correction", async () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 1 }) });
    const otherCorrection = {
      annotationId: "annotation_2",
      by: "Ben",
      correction: { passed: false },
      note: "Past 30 days",
    };
    held.result = { ...RESULT, otherCorrection };
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("review-other-correction")).toHaveTextContent(
      "Ben corrected this result: Should be Fail. Past 30 days",
    );
    expect(screen.queryByRole("button", { name: "Agree" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disagree" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Keep this correction" }));

    expect(calls.agree).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ownCorrectionId: null, otherCorrectionId: "annotation_2" }),
    );
  });

  /** @scenario A result that no longer exists asks for no review */
  it("passes over a result that is gone, and says so", async () => {
    const batch = openBatch({ size: 3 });
    const items = batch.items.map((item, at) => ({ ...item, isGone: at === 0 }));
    held.reviews = reviews({ openBatch: { ...batch, items, required: 2 } });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_2");
    expect(screen.getByTestId("review-progress")).toHaveTextContent(
      "0 of 3 reviewed. 2 more before you can finish. 1 result no longer exists.",
    );
    const [gone] = screen.getAllByTestId("review-item");
    expect(gone).toHaveTextContent("No longer exists");
    await userEvent.click(gone!);

    expect(screen.getByTestId("review-opened")).toHaveTextContent(
      "This result no longer exists. The batch can finish without it.",
    );
    for (const name of ["Agree", "Disagree"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  /** @scenario A correction made before the batch shows on its result */
  it("waits with Agree until the result is read since it was opened", () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 1 }) });
    held.resultReadAt = 0;
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByRole("button", { name: "Agree" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Disagree" })).toBeEnabled();
  });

  /** @scenario A batch with enough reviews can be finished */
  it("says it can finish at 20 of 25, and finishes it", async () => {
    const reviewed = Object.fromEntries(
      Array.from({ length: 20 }, (_, at) => [`eval_${at + 1}`, "agreed" as const]),
    );
    held.reviews = reviews({ openBatch: openBatch({ size: 25, reviewed }) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("review-progress")).toHaveTextContent(
      "20 of 25 reviewed. You can finish now.",
    );

    await userEvent.click(screen.getByRole("button", { name: "Finish batch" }));

    expect(calls.finishBatch).toHaveBeenCalledWith({ projectId: "proj-1", batchId: "batch_1" });
  });

  /** @scenario A result far down a long batch opens in view */
  it("scrolls to the result a person opens from a row far down, and not before", async () => {
    const scrolledTo: Element[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolledTo.push(this);
    };
    held.reviews = reviews({ openBatch: openBatch({ size: 40 }) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(scrolledTo).toEqual([]);

    await userEvent.click(screen.getAllByTestId("review-item")[37]!);

    const opened = screen.getByTestId("review-opened");
    expect(opened).toHaveTextContent("Question of eval_38");
    expect(within(opened).getByText("Result 38")).toBeVisible();
    const marked = screen
      .getAllByTestId("review-item")
      .flatMap((row, at) => (row.hasAttribute("data-selected") ? [at + 1] : []));
    expect(marked).toEqual([38]);
    expect(scrolledTo).toHaveLength(1);
    expect(scrolledTo[0]).toContainElement(opened);
  });

  /** @scenario A save that ends late leaves the open result alone */
  it("keeps the result a person opened while the review before it was saving", async () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 5 }) });
    const late: (() => void)[] = [];
    held.late = late;
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    await userEvent.click(screen.getByRole("button", { name: "Agree" }));
    await userEvent.click(screen.getAllByTestId("review-item")[3]!);
    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_4");

    expect(late).toHaveLength(1);
    act(() => late.forEach((settle) => settle()));

    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_4");
  });

  /** @scenario The judged text reads as a preview or says it is not here */
  it("shows the preview of a large text, and says where to read one it did not keep", () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 1 }) });
    held.inputsOf = () => ({ previewOnly: true, preview: "The start of it", truncated: true });
    const { unmount } = renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("review-opened")).toHaveTextContent("PreviewThe start of it");
    unmount();

    held.inputsOf = () => null;
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.getByTestId("review-opened")).toHaveTextContent(
      "The text it judged is not here. Open the trace to read it.",
    );
  });

  /** @scenario Reviews stay on screen when reading them again fails */
  it("shows the error above the reviews it had", () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 25 }) });
    held.reviewsError = new Error("The connection was lost.");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("review-error")).toBeInTheDocument();
    expect(screen.getAllByTestId("review-item")).toHaveLength(25);
  });

  /** @scenario A result with a verdict and a label shows both */
  it("shows the verdict and the label of a result that has both", () => {
    const batch = openBatch({ size: 1 });
    const items = batch.items.map((item) => ({ ...item, passed: false, label: "unsolved" }));
    held.reviews = reviews({ openBatch: { ...batch, items } });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(screen.getByTestId("review-item")).toHaveTextContent("Fail: unsolved");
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

  /** @scenario "Teaching the judge reads its versions again" */
  it("reads the evaluator's versions again once an example is removed", async () => {
    held.reviews = reviews({ examples });
    calls.removeExample.mockReturnValue({ count: 1, max: 8, version: 5, heldOnLabel: null });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    const [remove] = screen.getAllByRole("button", { name: /^Remove example/ });
    await userEvent.click(remove!);
    expect(calls.versionsReread).toHaveBeenCalledWith({ projectId: "proj-1" });
  });

  /** @scenario Examples that a deploy label keeps out of use say so */
  it("says which version holds the examples while a label runs an older one", async () => {
    const onLabel = { examplesVersion: 4, runningVersion: 3, heldOnLabel: "production" };
    held.reviews = reviews({ examples, ...onLabel });
    calls.removeExample.mockReturnValue({
      count: 1,
      max: 8,
      version: 5,
      heldOnLabel: "production",
    });
    const page = host();
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, page);
    expect(screen.getByTestId("review-examples-held")).toHaveTextContent(
      "These are the examples of version 4. The online evaluation runs version 3 until the production label moves.",
    );

    await userEvent.click(screen.getAllByRole("button", { name: /^Remove example/ })[0]!);

    expect(page.successes).toEqual([
      expect.objectContaining({
        title: "Example removed",
        description:
          "The online evaluation stops reading it once the production label points at version 5.",
      }),
    ]);
  });

  /** @scenario A judge that was full takes an example once one is removed */
  it("reads the open result again once an example is removed", async () => {
    held.reviews = reviews({ examples, openBatch: openBatch({ size: 3 }) });
    calls.removeExample.mockReturnValue({ count: 1, max: 8, version: 5, heldOnLabel: null });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    await userEvent.click(screen.getAllByRole("button", { name: /^Remove example/ })[0]!);

    expect(calls.readAgain).toHaveBeenCalled();
    expect(calls.correctionsReread).toHaveBeenCalledWith({ projectId: "proj-1" });
  });

  /** @scenario Someone who may not read annotations is offered no review of a result */
  it("shows the judged text alone, and asks for no result under review", () => {
    held.reviews = reviews({ openBatch: openBatch({ size: 25 }) });
    const grants = ANNOTATOR.filter((grant) => grant !== "annotations:view");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host(grants));

    expect(screen.getByTestId("review-opened")).toHaveTextContent("Question of eval_1");
    expect(calls.getResult).not.toHaveBeenCalled();
    for (const name of ["Agree", "Disagree"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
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

describe("given the judge is checked every day", () => {
  const card = () => within(screen.getByTestId("review-checks"));

  /** @scenario The automatic checks show what the last day found */
  it("shows how many thumbs down it failed too, and when that was checked", () => {
    held.checks = checks({ thumbs: { day: "2026-12-25", compared: 34, agreed: 31 } });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(card().getByText("31 of 34 thumbs down also failed here")).toBeInTheDocument();
    expect(card().getByText(/Last checked 25 Dec\./)).toBeInTheDocument();
  });

  /** @scenario Automatic checks that found nothing say so */
  it("says when nothing was checked yet and when nothing could be compared", () => {
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(card().getByText("The first check runs within a day.")).toBeInTheDocument();
    cleanup();

    held.checks = checks({ thumbs: { day: "2026-12-25", compared: 0, agreed: 0 } });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(
      card().getByText("No thumbs down on a result that passed or failed"),
    ).toBeInTheDocument();
    cleanup();

    held.checks = checks({ isChecked: false });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(screen.queryByTestId("review-checks")).not.toBeInTheDocument();
  });

  /** @scenario Judging again is switched on with its cost in view */
  it("names the model, the cost and the cap, and switches this evaluation alone", async () => {
    held.checks = checks({ rejudge: rejudge() });
    calls.setRejudge.mockImplementation(() => checks({ rejudge: rejudge({ isOn: true }) }));
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    const words = card().getByText(/^openai\/gpt-6\.3-astra judges up to 20/);
    expect(words).toHaveTextContent("About $0.16 a day, within this evaluation's daily cap.");
    await userEvent.click(card().getByRole("button", { name: "Judge again daily" }));

    expect(calls.setRejudge).toHaveBeenCalledWith({
      projectId: "proj-1",
      monitorId: "mon_judge",
      isOn: true,
    });
    expect(card().getByRole("button", { name: "Stop judging again" })).toBeInTheDocument();
  });

  /** @scenario Judging again that is still on can be stopped on an evaluation that is off */
  it("offers only to stop it, and shows nothing once it is off", async () => {
    const stuck = rejudge({ isOn: true, isOffered: false, model: null, costPerDayUsd: null });
    held.checks = checks({ isChecked: false, rejudge: stuck });
    calls.setRejudge.mockImplementation(() => checks({ isChecked: false }));
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(card().queryByText(/thumbs down/)).not.toBeInTheDocument();
    expect(card().getByText(/^It judges nothing while this evaluation is off/)).toBeInTheDocument();
    await userEvent.click(card().getByRole("button", { name: "Stop judging again" }));

    expect(calls.setRejudge).toHaveBeenCalledWith(expect.objectContaining({ isOn: false }));
    expect(screen.queryByTestId("review-checks")).not.toBeInTheDocument();
  });

  /** @scenario Checks that cannot be read again stay, with a retry */
  it("keeps the checks it has beside the error of the last read", () => {
    held.checks = checks({ thumbs: { day: "2026-12-25", compared: 34, agreed: 31 } });
    held.checksError = new Error("The checks could not be read");
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(card().getByText("31 of 34 thumbs down also failed here")).toBeInTheDocument();
    expect(screen.getByText("Couldn't load the automatic checks")).toBeInTheDocument();
  });

  /** @scenario Judging again shows how often the stronger model agreed */
  it("shows the share of same answers, and that the last check stopped at the cap", () => {
    held.checks = checks({
      rejudge: rejudge({
        isOn: true,
        lastDay: "2026-12-25",
        compared: 130,
        agreed: 118,
        stoppedBy: "budget",
      }),
    });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(card().getByText(/Same answer on 118 of 130/)).toHaveTextContent(
      "The last check stopped at the daily cap or a budget.",
    );
  });

  /** @scenario Judging again without a stronger model asks for one */
  it("asks for a stronger default Judge model and offers no switch", () => {
    held.checks = checks({ rejudge: rejudge({ model: null, costPerDayUsd: null }) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());

    expect(card().getByText(/^Set a default Judge model stronger/)).toBeInTheDocument();
    expect(card().queryByRole("button")).not.toBeInTheDocument();
  });

  /** @scenario Someone who may only view reads the checks without switching them */
  it("offers no switch to a viewer, nor to someone who cannot see the cost", () => {
    held.checks = checks({ rejudge: rejudge() });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host(["evaluations:view"]));
    expect(card().getByTestId("review-rejudge")).toBeInTheDocument();
    expect(card().queryByRole("button")).not.toBeInTheDocument();
    cleanup();

    held.checks = checks({ rejudge: rejudge({ costPerDayUsd: null }) });
    renderWithMonitorHost(<OnlineEvaluationDetailsScreen />, host());
    expect(card().getByText(/Someone who can see costs has to switch it on\./)).toBeInTheDocument();
    expect(card().queryByRole("button")).not.toBeInTheDocument();
  });
});
