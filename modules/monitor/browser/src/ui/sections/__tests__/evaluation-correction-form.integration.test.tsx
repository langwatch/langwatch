/**
 * @vitest-environment jsdom
 *
 * The form a person corrects one evaluation result with, as the trace drawer draws it.
 * @see modules/trace/specs/trace-evaluation-correction.feature
 */
import type { ReviewResult } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { EvaluationCorrectionForm } from "../evaluation-correction-form.tsx";

const { held, calls } = vi.hoisted(() => ({
  held: { result: null as unknown },
  calls: { correct: vi.fn(), addExample: vi.fn(), onCorrected: vi.fn(), onSaved: vi.fn() },
}));

type Options = { onSuccess?: (result: unknown) => void };
type Mutation = { useMutation: (options?: Options) => unknown };
type FormClient = {
  useUtils: () => unknown;
  evaluationReviews: {
    getResult: { useQuery: () => unknown };
    correct: Mutation;
    addExample: Mutation;
  };
};

vi.mock("../../../behavior/monitor-api.ts", () => {
  const mutation = (call: (input: unknown) => unknown): Mutation => ({
    useMutation: (options) => ({
      isPending: false,
      error: null,
      reset: () => {},
      mutate: (input: unknown, own?: Options) => {
        const result = call(input);
        options?.onSuccess?.(result);
        own?.onSuccess?.(result);
      },
    }),
  });
  const invalidate = () => {};
  return {
    monitorApi: createApiFixture<FormClient>(
      {
        useUtils: () => ({
          evaluationReviews: { getReviews: { invalidate }, getResult: { invalidate } },
        }),
        evaluationReviews: {
          getResult: { useQuery: () => ({ data: held.result, error: null, refetch: () => {} }) },
          correct: mutation(calls.correct),
          addExample: mutation(calls.addExample),
        },
      },
      "monitorApi",
    ),
  };
});

const result = (overrides: Partial<ReviewResult> = {}): ReviewResult => ({
  evaluationId: "eval_1",
  traceId: "trace_1",
  answer: { passed: true, score: null, label: null },
  kind: "pass_fail",
  labels: [],
  reasoning: null,
  example: { kind: "available", held: 0, max: 8 },
  correction: null,
  ...overrides,
});

const draw = ({ canTeach = true }: { canTeach?: boolean } = {}) =>
  renderWithMonitorHost(
    <EvaluationCorrectionForm
      projectId="proj-1"
      evaluationId="eval_1"
      canTeach={canTeach}
      onClose={() => {}}
      onCorrected={calls.onCorrected}
      onSaved={calls.onSaved}
    />,
  );

beforeEach(() => {
  held.result = result();
  for (const call of Object.values(calls)) call.mockReset();
  calls.correct.mockReturnValue({ annotationId: "annotation_1" });
  calls.addExample.mockReturnValue({ count: 1, max: 8, version: 4, heldOnLabel: null });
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
    expect(calls.onSaved).toHaveBeenCalledWith(
      "Saved as an annotation and as example 1 of this judge.",
    );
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

    held.result = result({ example: { kind: "full", max: 8 } });
    draw();
    expect(screen.queryByText("Use as an example for this judge")).not.toBeInTheDocument();
    expect(screen.getByTestId("correction-examples-full")).toHaveTextContent("all 8 examples");
  });
});

describe("given a result labelled billing of a judge with three labels", () => {
  /** @scenario A category result is corrected to another of its labels */
  it("offers the other two labels and saves the one picked", async () => {
    held.result = result({
      kind: "category",
      labels: ["billing", "shipping", "other"],
      answer: { passed: null, score: null, label: "billing" },
    });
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
