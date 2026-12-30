/**
 * @vitest-environment jsdom
 * @see modules/trace/specs/conversation-evaluation-verdicts.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { TraceEvalResult } from "../../../../../../../../behavior/explorer/types/trace.ts";
import { EvaluationChip } from "../compact-turns.tsx";

const evaluation = (overrides: Partial<TraceEvalResult>): TraceEvalResult => ({
  evaluatorId: "evaluator",
  evaluatorName: "Evaluator",
  status: "processed",
  score: null,
  passed: null,
  label: null,
  ...overrides,
});

afterEach(() => {
  cleanup();
});

describe("<EvaluationChip/>", () => {
  describe("when every evaluation on the turn was skipped", () => {
    /** @scenario "A turn with only skipped evaluations shows no verdict chip" */
    it("draws no chip", () => {
      renderWithDesignSystem(
        <EvaluationChip
          evaluations={[evaluation({ status: "skipped" }), evaluation({ status: "skipped" })]}
        />,
      );

      expect(screen.queryByText(/\d+\/\d+/)).toBeNull();
    });
  });

  describe("when the turn mixes passed, failed and skipped evaluations", () => {
    /** @scenario "A turn's verdict chip counts passed out of judged" */
    it("reads passed out of judged", () => {
      renderWithDesignSystem(
        <EvaluationChip
          evaluations={[
            evaluation({ passed: true }),
            evaluation({ passed: false }),
            evaluation({ status: "skipped" }),
          ]}
        />,
      );

      expect(screen.getByText("1/2")).toBeTruthy();
    });
  });
});
