/**
 * Disagreeing with a result in the trace drawer: who is offered it, the lent form it opens, and
 * how a corrected result reads.
 * @see modules/trace/specs/trace-evaluation-correction.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { EvaluationCorrectionFormProps } from "@langwatch/monitor-client";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { held, calls } = vi.hoisted(() => ({
  held: {
    isOn: true,
    isReadOnly: false,
    tenantId: null as string | null,
    grants: [] as string[],
    comments: [] as unknown[],
  },
  calls: { commentsAt: vi.fn(), invalidate: vi.fn(), toast: vi.fn() },
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (_flag: string, { enabled }: { enabled: boolean }) => ({
    enabled: held.isOn && enabled,
  }),
}));
vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: calls.toast } }));
/** Monitor's form as a button that saves, so the test reads what the card hands it. */
vi.mock("@langwatch/browser-host/lent", () => ({
  Lent: ({ props }: { props: EvaluationCorrectionFormProps }) => (
    <button
      type="button"
      data-evaluation={props.evaluationId}
      data-teach={props.canTeach}
      onClick={() => {
        props.onCorrected();
        props.onSaved("Saved as an annotation.");
      }}
    >
      Save correction
    </button>
  ),
}));
vi.mock("../../../../../../behavior/explorer/context/trace-viewer-context.tsx", () => ({
  useIsReadOnlyTrace: () => held.isReadOnly,
}));
vi.mock("../../../../../../behavior/explorer/use-trace-query-args.ts", () => ({
  useTraceQueryArgs: () => ({
    projectId: "project_test",
    traceId: "trace_1",
    tenantId: held.tenantId,
  }),
}));
vi.mock("../../../../../../behavior/trace-host.ts", () => ({
  useTraceHost: () => ({ hasPermission: (grant: string) => held.grants.includes(grant) }),
}));
vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project_test" },
    organization: { id: "organization_test" },
  }),
}));
vi.mock("../../../../../../features/annotation/behavior/use-anchored-annotations.ts", () => ({
  useAnchoredAnnotations: () => ({
    commentsAt: (anchor: unknown) => {
      calls.commentsAt(anchor);
      return held.comments;
    },
  }),
}));
vi.mock("../../../../use-annotation-invalidation.ts", () => ({
  useAnnotationInvalidation: () => calls.invalidate,
}));

import { EvalHistoryStack } from "../eval-history-stack.tsx";
import { EvalReview } from "../eval-review.tsx";
import type { EvalEntry } from "../utils.ts";

const REVIEWER = ["annotations:create", "annotations:view", "evaluations:view", "traces:view"];

const passed: EvalEntry = {
  name: "Refund within policy",
  score: true,
  scoreType: "boolean",
  status: "pass",
  evaluationId: "eval_1",
};

const draw = (eval_: EvalEntry = passed) => renderWithDesignSystem(<EvalReview eval_={eval_} />);

const without = (grant: string) => REVIEWER.filter((one) => one !== grant);

beforeEach(() => {
  Object.assign(held, {
    isOn: true,
    isReadOnly: false,
    tenantId: null,
    grants: [...REVIEWER, "evaluations:update"],
    comments: [],
  });
  for (const call of Object.values(calls)) call.mockReset();
});

afterEach(cleanup);

describe("given a result that passed on an open trace", () => {
  describe("when a person disagrees and saves", () => {
    /** @scenario A person disagrees with a result */
    it("opens the form on that result, then closes it and reads the comments again", async () => {
      draw();
      await userEvent.click(screen.getByRole("button", { name: "Disagree" }));
      const form = screen.getByRole("button", { name: "Save correction" });
      expect(form).toHaveAttribute("data-evaluation", "eval_1");
      expect(form).toHaveAttribute("data-teach", "true");

      await userEvent.click(form);

      expect(calls.invalidate).toHaveBeenCalledOnce();
      expect(calls.toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Saved as an annotation." }),
      );
      expect(screen.queryByRole("button", { name: "Save correction" })).not.toBeInTheDocument();
    });
  });
});

describe("given a result a person corrected to fail", () => {
  /** @scenario A corrected result says who corrected it and to what */
  it("reads that they corrected it, to Fail, and why", () => {
    held.comments = [
      { id: "a1", correction: { passed: false }, comment: "Past 30 days", user: { name: "Ann" } },
      { id: "a2", correction: null, comment: "Only a comment", user: { name: "Ben" } },
    ];
    draw();
    expect(calls.commentsAt).toHaveBeenCalledWith({ anchorKind: "evaluation", anchorId: "eval_1" });
    expect(screen.getByTestId("eval-review")).toHaveTextContent(
      "Corrected by Ann: Fail. Past 30 days",
    );
    expect(screen.queryByText(/Only a comment/)).not.toBeInTheDocument();
  });
});

describe("given an earlier run of the evaluation that a person corrected", () => {
  /** @scenario An earlier result of the same evaluation can be corrected too */
  it("reads its correction and corrects that run", async () => {
    held.comments = [
      { id: "a1", correction: { passed: false }, comment: "", user: { name: "Ann" } },
    ];
    renderWithDesignSystem(<EvalHistoryStack entries={[{ ...passed, evaluationId: "eval_0" }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Show 1 earlier run" }));

    expect(calls.commentsAt).toHaveBeenCalledWith({ anchorKind: "evaluation", anchorId: "eval_0" });
    expect(screen.getByTestId("eval-review")).toHaveTextContent("Corrected by Ann: Fail");
    await userEvent.click(screen.getByRole("button", { name: "Disagree" }));
    expect(screen.getByRole("button", { name: "Save correction" })).toHaveAttribute(
      "data-evaluation",
      "eval_0",
    );
  });
});

describe("given a correction that could not be saved", () => {
  /** @scenario Disagree is offered only where a correction can be saved */
  it.each([
    ["online evaluations are off", { isOn: false }, passed],
    ["the trace is shared read-only", { isReadOnly: true }, passed],
    ["the person may not annotate", { grants: without("annotations:create") }, passed],
    ["the person may not view annotations", { grants: without("annotations:view") }, passed],
    ["the person may not view evaluations", { grants: without("evaluations:view") }, passed],
    ["the person may not view traces", { grants: without("traces:view") }, passed],
    ["the trace belongs to a member project", { tenantId: "project_member" }, passed],
    ["the result was skipped", {}, { ...passed, status: "skipped" as const }],
    ["the result failed to judge", {}, { ...passed, status: "error" as const }],
  ])("offers no Disagree when %s", (_case, state, eval_) => {
    Object.assign(held, state);
    draw(eval_);
    expect(screen.queryByRole("button", { name: "Disagree" })).not.toBeInTheDocument();
  });
});
