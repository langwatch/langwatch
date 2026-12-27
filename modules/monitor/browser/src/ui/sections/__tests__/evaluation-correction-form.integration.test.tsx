/**
 * @vitest-environment jsdom
 *
 * The form a person corrects one evaluation result with, as the trace drawer draws it.
 * @see modules/trace/specs/trace-evaluation-correction.feature
 */
import type { ReviewResult } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { EvaluationCorrectionForm } from "../evaluation-correction-form.tsx";

const { held, calls } = vi.hoisted(() => ({
  held: {
    /** What the form reads: replaced as one object, so a change is seen. */
    read: { data: undefined as unknown, error: null as unknown, dataUpdatedAt: 0 },
    listeners: new Set<() => void>(),
  },
  calls: {
    correct: vi.fn(),
    addExample: vi.fn(),
    removeExample: vi.fn(),
    onClose: vi.fn(),
    onCorrected: vi.fn(),
    onSaved: vi.fn(),
    correctionsReread: vi.fn(),
    versionsReread: vi.fn(),
  },
}));

type Mutation = { useMutation: () => unknown };
type FormClient = {
  useUtils: () => unknown;
  evaluationReviews: {
    getResult: { useQuery: () => unknown };
    correct: Mutation;
    addExample: Mutation;
    removeExample: Mutation;
  };
};

vi.mock("../../../behavior/monitor-api.ts", () => {
  const mutation = (call: (input: unknown) => unknown): Mutation => ({
    useMutation: () => {
      const [error, setError] = useState<unknown>(null);
      const mutateAsync = async (input: unknown) => {
        try {
          return await call(input);
        } catch (thrown) {
          setError(thrown);
          throw thrown;
        }
      };
      return { isPending: false, error, reset: () => setError(null), mutateAsync };
    },
  });
  const subscribe = (listener: () => void) => {
    held.listeners.add(listener);
    return () => held.listeners.delete(listener);
  };
  const invalidate = () => {};
  return {
    monitorApi: createApiFixture<FormClient>(
      {
        useUtils: () => ({
          evaluationReviews: {
            getReviews: { invalidate },
            getResult: { invalidate },
            getCorrections: { invalidate: calls.correctionsReread },
          },
          evaluators: { listVersions: { invalidate: calls.versionsReread } },
        }),
        evaluationReviews: {
          getResult: {
            useQuery: () => ({
              ...useSyncExternalStore(subscribe, () => held.read),
              refetch: () => {},
            }),
          },
          correct: mutation(calls.correct),
          addExample: mutation(calls.addExample),
          removeExample: mutation(calls.removeExample),
        },
      },
      "monitorApi",
    ),
  };
});

const result = (overrides: Partial<ReviewResult> = {}): ReviewResult => ({
  evaluationId: "eval_1",
  traceId: "trace_1",
  monitorId: "mon_judge",
  answer: { passed: true, score: null, label: null },
  kind: "pass_fail",
  labels: [],
  range: null,
  reasoning: null,
  example: { kind: "available", held: 0, max: 8 },
  correction: null,
  otherCorrection: null,
  ...overrides,
});

/** `dataUpdatedAt` 0 is an answer kept from before the form opened. */
const read = (
  data: ReviewResult | undefined,
  error: unknown = null,
  dataUpdatedAt: number = Infinity,
) => {
  held.read = { data, error, dataUpdatedAt };
  for (const listener of held.listeners) listener();
};

const saveButton = () => screen.getByRole("button", { name: "Save correction" });
const exampleBox = () => screen.getByRole("checkbox", { name: "Use as an example for this judge" });

const draw = ({ canTeach = true }: { canTeach?: boolean } = {}) =>
  renderWithMonitorHost(
    <EvaluationCorrectionForm
      projectId="proj-1"
      evaluationId="eval_1"
      canTeach={canTeach}
      onClose={calls.onClose}
      onCorrected={calls.onCorrected}
      onSaved={calls.onSaved}
    />,
  );

beforeEach(() => {
  read(result());
  for (const call of Object.values(calls)) call.mockReset();
  calls.correct.mockReturnValue({ annotationId: "annotation_1" });
  calls.addExample.mockReturnValue({ count: 1, max: 8, version: 4, heldOnLabel: null });
  calls.removeExample.mockReturnValue({ count: 0, max: 8, version: 5, heldOnLabel: null });
});

afterEach(cleanup);

describe("given a result that passed", () => {
  /** @scenario A person disagrees with a result */
  it("opens on Fail, and saves the correction and the example", async () => {
    draw();
    expect(screen.getByRole("radio", { name: "Fail" })).toBeChecked();
    await userEvent.type(screen.getByRole("textbox", { name: "Why" }), "Past 30 days");

    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));

    expect(calls.correct).toHaveBeenCalledWith({
      projectId: "proj-1",
      evaluationId: "eval_1",
      correction: { passed: false },
      note: "Past 30 days",
    });
    expect(calls.addExample).toHaveBeenCalledWith({
      projectId: "proj-1",
      annotationId: "annotation_1",
    });
    expect(calls.onCorrected).toHaveBeenCalledOnce();
    expect(calls.correctionsReread).toHaveBeenCalledWith({ projectId: "proj-1" });
    expect(calls.onSaved).toHaveBeenCalledWith(
      "Saved as an annotation and as example 1 of this judge.",
    );
  });

  /** @scenario "Teaching the judge reads its versions again" */
  it("reads the evaluator's versions again once the example is saved", async () => {
    draw();
    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));
    expect(calls.versionsReread).toHaveBeenCalledWith({ projectId: "proj-1" });
  });

  /** @scenario A person corrects a result without teaching the judge */
  it("keeps the correction alone when the example is unticked", async () => {
    draw();
    await userEvent.click(screen.getByText("Use as an example for this judge"));
    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));

    expect(calls.correct).toHaveBeenCalledOnce();
    expect(calls.addExample).not.toHaveBeenCalled();
    expect(calls.onSaved).toHaveBeenCalledWith("Saved as an annotation.");
  });

  /** @scenario A person corrects a result without teaching the judge */
  it("offers no example to someone who may not change the judge, nor when it is full", () => {
    const viewer = draw({ canTeach: false });
    expect(screen.queryByText("Use as an example for this judge")).not.toBeInTheDocument();
    viewer.unmount();

    read(result({ example: { kind: "full", max: 8 } }));
    draw();
    expect(screen.queryByText("Use as an example for this judge")).not.toBeInTheDocument();
    expect(screen.getByTestId("correction-examples-full")).toHaveTextContent("all 8 examples");
  });
});

describe("given a result labelled billing of a judge with three labels", () => {
  /** @scenario A category result is corrected to another of its labels */
  it("offers the other two labels and saves the one picked", async () => {
    read(
      result({
        kind: "category",
        labels: ["billing", "shipping", "other"],
        answer: { passed: null, score: null, label: "billing" },
      }),
    );
    draw();
    const picker = screen.getByRole("combobox", { name: "Should be" });
    const labels = within(picker).getAllByRole("option");
    expect(labels.map((option) => option.textContent)).toEqual([
      "Pick a label",
      "shipping",
      "other",
    ]);
    expect(screen.getByRole("button", { name: "Save correction" })).toBeDisabled();

    await userEvent.selectOptions(picker, "shipping");
    await userEvent.click(screen.getByRole("button", { name: "Save correction" }));

    expect(calls.correct).toHaveBeenCalledWith(
      expect.objectContaining({ correction: { label: "shipping" } }),
    );
  });
});

describe("given results of judges that answer in other ways", () => {
  /** @scenario A score is corrected to one the judge can give */
  it("saves a score inside the range alone", async () => {
    read(
      result({
        kind: "score",
        range: { min: 0, max: 1 },
        answer: { passed: null, score: 0.4, label: null },
      }),
    );
    draw();
    expect(screen.getByText("0 to 1")).toBeInTheDocument();
    const score = screen.getByRole("spinbutton", { name: "Should be" });
    expect(saveButton()).toBeDisabled();
    for (const refused of ["50", "-1", "0.4"]) {
      await userEvent.clear(score);
      await userEvent.type(score, refused);
      expect(saveButton()).toBeDisabled();
    }
    await userEvent.clear(score);
    expect(saveButton()).toBeDisabled();

    await userEvent.type(score, "0.9");
    await userEvent.click(saveButton());

    expect(calls.correct).toHaveBeenCalledWith(
      expect.objectContaining({ correction: { score: 0.9 } }),
    );
  });

  /** @scenario A result of a judge without a label list takes any label */
  it("takes any label typed where the judge lists none", async () => {
    read(result({ kind: "category", answer: { passed: null, score: null, label: "calm" } }));
    draw();
    const label = screen.getByRole("textbox", { name: "Should be" });
    expect(saveButton()).toBeDisabled();

    await userEvent.type(label, "angry");
    await userEvent.click(saveButton());

    expect(calls.correct).toHaveBeenCalledWith(
      expect.objectContaining({ correction: { label: "angry" } }),
    );
  });

  /** @scenario The only other label is picked already */
  it("opens with the only other label picked", async () => {
    read(
      result({
        kind: "category",
        labels: ["calm", "angry"],
        answer: { passed: null, score: null, label: "calm" },
      }),
    );
    draw();

    expect(screen.getByRole("combobox", { name: "Should be" })).toHaveValue("angry");
    expect(saveButton()).toBeEnabled();
  });

  /** @scenario The judge's own answer cannot be saved as a correction */
  it("turns Save off on the answer the judge gave", async () => {
    draw();
    await userEvent.click(screen.getByText("Pass"));
    expect(saveButton()).toBeDisabled();

    await userEvent.click(screen.getByText("Fail"));
    expect(saveButton()).toBeEnabled();
  });
});

describe("given a person who corrected the result before", () => {
  const earlier = (isExample: boolean) =>
    result({
      correction: {
        annotationId: "annotation_1",
        correction: { passed: false },
        note: "Past 30 days",
        isExample,
      },
    });

  /** @scenario The form opens on the person's own earlier correction */
  it("opens on their answer and note, the example ticked only where the judge holds it", () => {
    read(earlier(true));
    const { unmount } = draw();
    expect(screen.getByRole("radio", { name: "Fail" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Why" })).toHaveValue("Past 30 days");
    expect(exampleBox()).toBeChecked();
    unmount();

    read(earlier(false));
    draw();
    expect(exampleBox()).not.toBeChecked();
  });

  /** @scenario The form opens on the person's own earlier correction */
  it("waits for the note as it is now, not one read before it opened", () => {
    read(earlier(true), null, 0);
    draw();
    expect(screen.queryByTestId("correction-form")).not.toBeInTheDocument();
    expect(screen.getByTestId("correction-loading")).toBeInTheDocument();

    const now = earlier(true);
    const correction = now.correction && { ...now.correction, note: "Past 60 days" };
    act(() => read({ ...now, correction }));

    expect(screen.getByRole("textbox", { name: "Why" })).toHaveValue("Past 60 days");
  });

  /** @scenario Unticking takes an earlier example off the judge */
  it("removes the example they untick, and says so", async () => {
    read(earlier(true));
    draw();
    await userEvent.click(screen.getByText("Use as an example for this judge"));
    await userEvent.click(saveButton());

    expect(calls.removeExample).toHaveBeenCalledWith({
      projectId: "proj-1",
      monitorId: "mon_judge",
      annotationId: "annotation_1",
    });
    expect(calls.addExample).not.toHaveBeenCalled();
    expect(calls.onSaved).toHaveBeenCalledWith(
      "Saved as an annotation. This judge no longer has it as an example.",
    );
  });
});

describe("given a correction being saved", () => {
  /** @scenario The form says when a deploy label holds the example back */
  it("says the example takes effect once the label moves", async () => {
    calls.addExample.mockReturnValue({ count: 2, max: 8, version: 4, heldOnLabel: "production" });
    draw();
    await userEvent.click(saveButton());

    expect(calls.onSaved).toHaveBeenCalledWith(
      "Saved as an annotation and as example 2 of this judge. It takes effect once the production label points at version 4.",
    );
  });

  /** @scenario Leaving the form while it saves still adds the example */
  it("adds the example though the form is closed before the correction is kept", async () => {
    let keep: (kept: { annotationId: string }) => void = () => {};
    calls.correct.mockReturnValue(
      new Promise<{ annotationId: string }>((resolve) => {
        keep = resolve;
      }),
    );
    const { unmount } = draw();
    await userEvent.click(saveButton());
    unmount();
    expect(calls.addExample).not.toHaveBeenCalled();

    keep({ annotationId: "annotation_1" });

    await waitFor(() => expect(calls.addExample).toHaveBeenCalledOnce());
  });
});

describe("given a result that cannot be read", () => {
  /** @scenario A result that cannot be read keeps what was typed */
  it("keeps the note under the error when reading it again fails", async () => {
    draw();
    await userEvent.type(screen.getByRole("textbox", { name: "Why" }), "Past 30 days");

    act(() => read(result(), new Error("The connection was lost.")));

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Why" })).toHaveValue("Past 30 days");
  });

  /** @scenario A result that cannot be read keeps what was typed */
  it.each([
    ["was never read", undefined, new Error("The connection was lost."), 0],
    ["was not read again", result(), new Error("The connection was lost."), 0],
    ["has no answer", result({ kind: null }), null, Infinity],
  ])("offers Cancel where the result %s", async (_, data, error, readAt) => {
    read(data, error, readAt);
    draw();
    expect(screen.queryByRole("button", { name: "Save correction" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(calls.onClose).toHaveBeenCalledOnce();
  });
});
