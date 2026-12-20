/**
 * @see modules/workflow/specs/workflow-publish-impact.feature
 */
import { describe, expect, it } from "vitest";

import { labelledEvaluatorIdsOf, workflowPublishImpactOf } from "../workflow-publish-impact.ts";

const workflowVersions = [
  { id: "wv_1", version: "1" },
  { id: "wv_2", version: "2" },
];

const evaluators = [
  { id: "eval_follow", name: "Follows", workflowVersionId: null },
  { id: "eval_pinned", name: "Pinned", workflowVersionId: "wv_1" },
];

function monitor(overrides: {
  id: string;
  evaluatorId: string | null;
  enabled?: boolean;
  executionMode?: string;
  evaluatorLabel?: string | null;
}) {
  return {
    name: `Monitor ${overrides.id}`,
    enabled: true,
    executionMode: "ON_MESSAGE",
    evaluatorLabel: null,
    ...overrides,
  };
}

function impactOf(input: Partial<Parameters<typeof workflowPublishImpactOf>[0]>) {
  return workflowPublishImpactOf({
    workflowId: "workflow_1",
    evaluators,
    monitors: [],
    versionsByEvaluator: {},
    gatewayGuardrails: [],
    workflowVersions,
    ...input,
  });
}

describe("workflowPublishImpactOf()", () => {
  describe("when a monitor runs the evaluator head", () => {
    /** @scenario "The Publish dialog lists the online evaluations and guardrails the new version changes" */
    it("lists a monitor on a following evaluator as changed, guardrail monitors as guardrails", () => {
      const impact = impactOf({
        monitors: [
          monitor({ id: "m1", evaluatorId: "eval_follow" }),
          monitor({ id: "m2", evaluatorId: "eval_follow", executionMode: "AS_GUARDRAIL" }),
        ],
      });

      expect(impact).toEqual({
        changes: [
          { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation" },
          { key: "monitor:m2", name: "Monitor m2", kind: "guardrail" },
        ],
        unaffected: [],
      });
    });

    /** @scenario "The Publish dialog lists pinned online evaluations and guardrails as not affected" */
    it("lists a monitor on a pinned evaluator as not affected with its version", () => {
      const impact = impactOf({ monitors: [monitor({ id: "m1", evaluatorId: "eval_pinned" })] });

      expect(impact).toEqual({
        changes: [],
        unaffected: [
          { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation", staysOn: "1" },
        ],
      });
    });

    it("leaves out the version when the pin is not in the workflow's versions", () => {
      const impact = impactOf({
        evaluators: [{ id: "eval_pinned", workflowVersionId: "wv_gone" }],
        monitors: [monitor({ id: "m1", evaluatorId: "eval_pinned" })],
      });

      expect(impact.unaffected[0]?.staysOn).toBeNull();
    });
  });

  describe("when a monitor runs at a label", () => {
    it("uses the pin of the version carrying the label", () => {
      const impact = impactOf({
        monitors: [monitor({ id: "m1", evaluatorId: "eval_follow", evaluatorLabel: "production" })],
        versionsByEvaluator: {
          eval_follow: [
            { workflowId: "workflow_1", workflowVersionId: null, labels: [] },
            { workflowId: "workflow_1", workflowVersionId: "wv_2", labels: ["production"] },
          ],
        },
      });

      expect(impact.changes).toEqual([]);
      expect(impact.unaffected).toEqual([
        { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation", staysOn: "2" },
      ]);
    });

    it("excludes it when the labelled version ran another workflow", () => {
      const impact = impactOf({
        monitors: [monitor({ id: "m1", evaluatorId: "eval_follow", evaluatorLabel: "production" })],
        versionsByEvaluator: {
          eval_follow: [
            { workflowId: "workflow_other", workflowVersionId: null, labels: ["production"] },
          ],
        },
      });

      expect(impact).toEqual({ changes: [], unaffected: [] });
    });

    it("runs the evaluator head when no version carries the label", () => {
      const impact = impactOf({
        monitors: [monitor({ id: "m1", evaluatorId: "eval_pinned", evaluatorLabel: "staging" })],
        versionsByEvaluator: {
          eval_pinned: [
            { workflowId: "workflow_1", workflowVersionId: null, labels: ["production"] },
          ],
        },
      });

      expect(impact.unaffected).toEqual([
        { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation", staysOn: "1" },
      ]);
    });
  });

  it("excludes disabled monitors and monitors on other evaluators", () => {
    const impact = impactOf({
      monitors: [
        monitor({ id: "m1", evaluatorId: "eval_follow", enabled: false }),
        monitor({ id: "m2", evaluatorId: "eval_elsewhere" }),
        monitor({ id: "m3", evaluatorId: null }),
      ],
    });

    expect(impact).toEqual({ changes: [], unaffected: [] });
  });

  describe("when gateway guardrails run the workflow's evaluators", () => {
    it("lists a follower as changed and a pinned one as not affected, unarchived only", () => {
      const impact = impactOf({
        gatewayGuardrails: [
          { id: "g1", name: "PII gate", evaluatorId: "eval_follow", archivedAt: null },
          { id: "g2", name: "Tone gate", evaluatorId: "eval_pinned", archivedAt: null },
          { id: "g3", name: "Old gate", evaluatorId: "eval_follow", archivedAt: new Date() },
          { id: "g4", name: "Other gate", evaluatorId: "eval_elsewhere", archivedAt: null },
        ],
      });

      expect(impact).toEqual({
        changes: [{ key: "gateway-guardrail:g1", name: "PII gate", kind: "guardrail" }],
        unaffected: [
          { key: "gateway-guardrail:g2", name: "Tone gate", kind: "guardrail", staysOn: "1" },
        ],
      });
    });
  });
});

describe("labelledEvaluatorIdsOf()", () => {
  it("names each workflow evaluator an enabled monitor reaches at a label, once", () => {
    expect(
      labelledEvaluatorIdsOf({
        evaluators,
        monitors: [
          monitor({ id: "m1", evaluatorId: "eval_pinned", evaluatorLabel: "production" }),
          monitor({ id: "m2", evaluatorId: "eval_pinned", evaluatorLabel: "staging" }),
          monitor({ id: "m3", evaluatorId: "eval_follow" }),
          monitor({ id: "m4", evaluatorId: "eval_follow", evaluatorLabel: "x", enabled: false }),
          monitor({ id: "m5", evaluatorId: "eval_elsewhere", evaluatorLabel: "production" }),
        ],
      }),
    ).toEqual(["eval_pinned"]);
  });
});
