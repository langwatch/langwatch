import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { gateEvaluationContent } from "../evaluation-content-gate.rules.ts";

const categories = (canSeeTools: boolean) => ({
  input: { canSee: true, restrictVisibleTo: null },
  output: { canSee: true, restrictVisibleTo: null },
  system: { canSee: true, restrictVisibleTo: null },
  tools: { canSee: canSeeTools, restrictVisibleTo: null },
});

const run: EvaluationRunData = {
  evaluationId: "eval-1",
  evaluatorId: "monitor-1",
  evaluatorType: "langevals/basic",
  evaluatorName: "monitor",
  traceId: "trace-1",
  isGuardrail: false,
  status: "error",
  score: 0.5,
  passed: false,
  label: "off topic",
  details: "the reply to 'my card number' was off topic",
  inputs: { input: "my card number" },
  error: "could not parse 'my card number'",
  errorDetails: "at parse (evaluator.py:1)",
  createdAt: 1,
  updatedAt: 1,
  LastEventOccurredAt: 1,
  archivedAt: null,
  scheduledAt: 1,
  startedAt: 1,
  completedAt: 1,
  costId: null,
};

describe("gateEvaluationContent", () => {
  describe("when the viewer may read input and output", () => {
    it("returns the evaluation unchanged", () => {
      const protections = {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      };
      expect(gateEvaluationContent({ evaluation: run, protections })).toBe(run);
    });
  });

  describe("when the viewer may read the output but not the input", () => {
    const protections = {
      canSeeCapturedInput: false,
      canSeeCapturedOutput: true,
    };

    it("hides the inputs, the details and the error text", () => {
      expect(gateEvaluationContent({ evaluation: run, protections })).toEqual({
        ...run,
        inputs: null,
        details: null,
        error: "",
        errorDetails: null,
      });
    });

    it("keeps the verdict, the score, the label and the status", () => {
      const gated = gateEvaluationContent({ evaluation: run, protections });
      expect(gated).toMatchObject({
        status: "error",
        score: 0.5,
        passed: false,
        label: "off topic",
      });
    });

    it("keeps an evaluation that had no error free of one", () => {
      const gated = gateEvaluationContent({
        evaluation: { ...run, error: null, errorDetails: null },
        protections,
      });
      expect(gated.error).toBeNull();
    });
  });

  describe("when the viewer may read input and output but not tool calls", () => {
    const protections = {
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      contentCategories: categories(false),
    };

    /** @scenario "An evaluation's inputs and details are withheld from a viewer who cannot see tool calls" */
    it("hides the inputs, the details and the error text, which can quote a tool call", () => {
      expect(gateEvaluationContent({ evaluation: run, protections })).toEqual({
        ...run,
        inputs: null,
        details: null,
        error: "",
        errorDetails: null,
      });
    });

    /** @scenario "An evaluation's inputs and details are withheld from a viewer who cannot see tool calls" */
    it("keeps the verdict, the score and the label", () => {
      expect(gateEvaluationContent({ evaluation: run, protections })).toMatchObject({
        score: 0.5,
        passed: false,
        label: "off topic",
      });
    });
  });

  describe("when the viewer may read input, output and tool calls", () => {
    /** @scenario "An evaluation's inputs and details are withheld from a viewer who cannot see tool calls" */
    it("returns the evaluation unchanged", () => {
      const protections = {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: categories(true),
      };
      expect(gateEvaluationContent({ evaluation: run, protections })).toBe(run);
    });
  });

  describe("when an attribute is restricted from the viewer", () => {
    /** @scenario "An evaluation's inputs are withheld from a viewer an attribute is restricted from" */
    it("leaves out the inputs only", () => {
      const protections: Protections = {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: categories(true),
        hiddenAttributes: [{ pattern: "acme.plan", visibleTo: "Admins" }],
      };

      expect(gateEvaluationContent({ evaluation: run, protections })).toEqual({
        ...run,
        inputs: null,
      });
    });
  });

  describe("when a retried run recorded its last attempt's error", () => {
    const retried = { ...run, lastAttemptError: "timed out reading 'my card number'" };

    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("withholds the last attempt error from a viewer who cannot see tool calls", () => {
      const protections = {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: categories(false),
      };

      expect(gateEvaluationContent({ evaluation: retried, protections })).toMatchObject({
        lastAttemptError: null,
        score: 0.5,
        passed: false,
        label: "off topic",
      });
    });

    /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
    it("keeps the last attempt error for a viewer who can see tool calls", () => {
      const protections = {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: categories(true),
      };

      expect(gateEvaluationContent({ evaluation: retried, protections })).toBe(retried);
    });
  });

  describe("when the protections name some categories but not tools", () => {
    /** @scenario "An evaluation's inputs and details are withheld from a viewer who cannot see tool calls" */
    it("reads tools as visible and returns the evaluation unchanged", () => {
      // wrong-typed input: a wire producer can send a partial category record.
      const protections = {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: {
          input: { canSee: true, restrictVisibleTo: null },
          output: { canSee: true, restrictVisibleTo: null },
        },
      } as unknown as Protections;

      expect(gateEvaluationContent({ evaluation: run, protections })).toBe(run);
    });
  });

  describe("when the inputs were never read", () => {
    it("leaves them absent rather than inventing a value", () => {
      const { inputs: _inputs, ...withoutInputs } = run;
      const gated = gateEvaluationContent({
        evaluation: withoutInputs,
        protections: { canSeeCapturedInput: false },
      });
      expect("inputs" in gated).toBe(false);
    });
  });
});
