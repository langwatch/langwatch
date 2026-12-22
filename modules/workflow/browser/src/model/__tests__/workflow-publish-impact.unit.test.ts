/**
 * @see modules/workflow/specs/workflow-publish-impact.feature
 */
import { describe, expect, it } from "vitest";

import { workflowPublishImpactOf } from "../workflow-publish-impact.ts";

const workflowVersions = [
  { id: "wv_1", version: "1" },
  { id: "wv_2", version: "2" },
];

const following = { type: "workflow", workflowId: "workflow_1", workflowVersionId: null };
const pinned = { type: "workflow", workflowId: "workflow_1", workflowVersionId: "wv_1" };

type Evaluator = {
  type?: string;
  workflowId: string | null;
  workflowVersionId?: string | null;
  archivedAt?: Date | null;
};

function monitor(overrides: {
  id: string;
  evaluatorId?: string | null;
  evaluator: Evaluator | null;
  enabled?: boolean;
  executionMode?: string;
  level?: string;
}) {
  return {
    name: `Monitor ${overrides.id}`,
    enabled: true,
    executionMode: "ON_MESSAGE",
    level: "trace",
    evaluatorId: "eval_1",
    ...overrides,
  };
}

function impactOf(input: Partial<Parameters<typeof workflowPublishImpactOf>[0]>) {
  return workflowPublishImpactOf({
    workflowId: "workflow_1",
    monitors: [],
    gatewayGuardrails: [],
    workflowVersions,
    ...input,
  });
}

describe("workflowPublishImpactOf()", () => {
  describe("when a monitor's evaluator follows the workflow", () => {
    /** @scenario "The Publish dialog lists the online evaluations and guardrails the new version changes" */
    it("lists it as changed, guardrail monitors as guardrails", () => {
      const impact = impactOf({
        monitors: [
          monitor({ id: "m1", evaluator: following }),
          monitor({ id: "m2", evaluator: following, executionMode: "AS_GUARDRAIL" }),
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
  });

  describe("when a monitor's evaluator is pinned", () => {
    /** @scenario "The Publish dialog lists pinned online evaluations and guardrails as not affected" */
    it("lists it as not affected with its version", () => {
      const impact = impactOf({ monitors: [monitor({ id: "m1", evaluator: pinned })] });

      expect(impact).toEqual({
        changes: [],
        unaffected: [
          { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation", staysOn: "1" },
        ],
      });
    });

    it("leaves out the version when the pin is not in the workflow's versions", () => {
      const impact = impactOf({
        monitors: [monitor({ id: "m1", evaluator: { ...pinned, workflowVersionId: "wv_gone" } })],
      });

      expect(impact.unaffected[0]?.staysOn).toBeNull();
    });
  });

  describe("when a monitor runs an older evaluator version at a label", () => {
    /** @scenario "A monitor at an evaluator label still on this workflow is listed by the version it runs" */
    it("lists it by that version, even when the evaluator head moved to another workflow", () => {
      const impact = impactOf({
        monitors: [
          monitor({
            id: "m1",
            evaluator: { type: "workflow", workflowId: "workflow_1", workflowVersionId: "wv_2" },
          }),
          monitor({ id: "m2", evaluator: following }),
        ],
      });

      expect(impact).toEqual({
        changes: [{ key: "monitor:m2", name: "Monitor m2", kind: "online_evaluation" }],
        unaffected: [
          { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation", staysOn: "2" },
        ],
      });
    });

    it("excludes it when the version it runs is on another workflow", () => {
      const impact = impactOf({
        monitors: [
          monitor({ id: "m1", evaluator: { type: "workflow", workflowId: "workflow_other" } }),
        ],
      });

      expect(impact).toEqual({ changes: [], unaffected: [] });
    });
  });

  it("excludes disabled monitors, archived and non-workflow evaluators and monitors with none", () => {
    const impact = impactOf({
      monitors: [
        monitor({ id: "m1", evaluator: following, enabled: false }),
        monitor({ id: "m2", evaluator: { ...following, archivedAt: new Date() } }),
        monitor({ id: "m3", evaluator: { type: "evaluator", workflowId: "workflow_1" } }),
        monitor({ id: "m4", evaluatorId: null, evaluator: null }),
      ],
    });

    expect(impact).toEqual({ changes: [], unaffected: [] });
  });

  describe("when gateway guardrails run the workflow's evaluators", () => {
    /** @scenario "A gateway guardrail is listed by the evaluator version its guardrail monitor runs" */
    it("places each by its guardrail monitor's evaluator version, unarchived only", () => {
      const impact = impactOf({
        monitors: [
          monitor({
            id: "gm1",
            evaluatorId: "eval_follow",
            evaluator: following,
            executionMode: "AS_GUARDRAIL",
          }),
          monitor({
            id: "gm2",
            evaluatorId: "eval_labelled",
            evaluator: { ...following, workflowVersionId: "wv_2" },
            executionMode: "AS_GUARDRAIL",
          }),
        ],
        gatewayGuardrails: [
          { id: "g1", name: "PII gate", evaluatorId: "eval_follow", archivedAt: null },
          { id: "g2", name: "Tone gate", evaluatorId: "eval_labelled", archivedAt: null },
          { id: "g3", name: "Old gate", evaluatorId: "eval_follow", archivedAt: new Date() },
        ],
      });

      expect(impact.changes).toContainEqual({
        key: "gateway-guardrail:g1:gm1",
        name: "PII gate",
        kind: "guardrail",
      });
      expect(impact.unaffected).toContainEqual({
        key: "gateway-guardrail:g2:gm2",
        name: "Tone gate",
        kind: "guardrail",
        staysOn: "2",
      });
      expect(impact.changes.map((entry) => entry.key)).not.toContain("gateway-guardrail:g3:gm1");
    });

    /** @scenario "A gateway guardrail with guardrail monitors on different labels lists each one" */
    it("lists one entry per enabled guardrail monitor, each at the version it runs", () => {
      const impact = impactOf({
        monitors: [
          monitor({
            id: "gm1",
            evaluatorId: "eval_1",
            evaluator: following,
            executionMode: "AS_GUARDRAIL",
          }),
          monitor({
            id: "gm2",
            evaluatorId: "eval_1",
            evaluator: pinned,
            executionMode: "AS_GUARDRAIL",
          }),
        ],
        gatewayGuardrails: [
          { id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null },
        ],
      });

      expect(impact.changes).toContainEqual({
        key: "gateway-guardrail:g1:gm1",
        name: "PII gate (Monitor gm1)",
        kind: "guardrail",
      });
      expect(impact.unaffected).toContainEqual({
        key: "gateway-guardrail:g1:gm2",
        name: "PII gate (Monitor gm2)",
        kind: "guardrail",
        staysOn: "1",
      });
    });

    it("excludes one whose evaluator has no enabled guardrail monitor, as it does not run", () => {
      const impact = impactOf({
        monitors: [
          monitor({ id: "m1", evaluatorId: "eval_1", evaluator: following }),
          monitor({
            id: "m2",
            evaluatorId: "eval_1",
            evaluator: following,
            executionMode: "AS_GUARDRAIL",
            enabled: false,
          }),
        ],
        gatewayGuardrails: [
          { id: "g1", name: "PII gate", evaluatorId: "eval_1", archivedAt: null },
        ],
      });

      expect(impact.changes).toEqual([
        { key: "monitor:m1", name: "Monitor m1", kind: "online_evaluation" },
      ]);
    });
  });
});
