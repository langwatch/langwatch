import type {
  Protections,
  DerivedTraceEvent,
  Evaluation,
  SpanTreeNode,
  TraceHeader,
  TraceResourceInfoDto,
} from "@langwatch/trace-contract";
import { gateSessionTitle } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applyDerivedTraceEventProtections } from "../../features/read/rules/trace-read-redaction.rules.ts";
import {
  gateEvaluations,
  gateHeaderCost,
  gateResources,
  gateSessionCost,
  gateTreeNodes,
} from "../trace-view-gates.rules.ts";

/**
 * @see specs/traces-v2/sessions-lens.feature (the session-rollup cost gate)
 * Share-safe gates ensure anonymous viewers never see spend, attributes,
 * captured content, or evaluator quotes. See ADR-057.
 */

const anonProtections: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
  visibilityCutoffMs: null,
};

const memberProtections: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  visibilityCutoffMs: null,
};

describe("sharedTrace share-safe gates", () => {
  describe("given a viewer without cost:view", () => {
    describe("when gating the header", () => {
      /** @scenario An anonymous viewer is never shown costs */
      it("strips totalCost and nonBilledCost", () => {
        const header = { totalCost: 1.23, nonBilledCost: 0.4 } as TraceHeader;
        const out = gateHeaderCost({ header, protections: anonProtections });
        expect(out.totalCost).toBeNull();
        expect(out.nonBilledCost).toBe(0);
      });
    });

    describe("when gating the span tree", () => {
      it("strips every per-span cost", () => {
        const nodes = [
          { spanId: "a", cost: 0.1 },
          { spanId: "b", cost: null },
        ] as SpanTreeNode[];
        const out = gateTreeNodes({ nodes, protections: anonProtections });
        expect(out.map((n) => n.cost)).toEqual([null, null]);
      });
    });

    describe("when gating Sessions lens rows", () => {
      /** @scenario A viewer without cost:view sees no session spend */
      it("strips every session rollup cost", () => {
        const sessions = [
          { conversationId: "s-1", totalCost: 4.2, totalTokens: 100, traceCount: 7 },
          { conversationId: "s-2", totalCost: 0, totalTokens: 5, traceCount: 1 },
        ];
        const out = gateSessionCost({ sessions, protections: anonProtections });
        expect(out.map((session) => session.totalCost)).toEqual([0, 0]);
        // Spend is the only field the gate touches. Asserting the whole row
        // rather than one survivor is what catches a rollup column added
        // later being mangled on its way through.
        expect(out).toEqual(sessions.map((session) => ({ ...session, totalCost: 0 })));
      });
    });
  });

  describe("given a viewer whose captured content is hidden", () => {
    const sessionWith = (title: string | null) => ({
      conversationId: "s-1",
      totalCost: 4.2,
      codingAgent: {
        modelCalls: 12,
        title,
        repositoryOwner: "acme",
        gitBranch: "feat/git-context",
      },
    });

    describe("when gating a session that has a title", () => {
      /** @scenario A viewer who cannot read captured content sees no session title */
      it("strips the title and marks it redacted", () => {
        const out = gateSessionTitle({
          sessions: [sessionWith("Fix the flaky session fold test")],
          protections: anonProtections,
        });

        expect(out[0]!.codingAgent!.title).toBeNull();
        expect(out[0]!.codingAgent!.titleRedacted).toBe(true);
        // Where the session ran is operational metadata, not content.
        expect(out[0]!.codingAgent!.repositoryOwner).toBe("acme");
        expect(out[0]!.codingAgent!.gitBranch).toBe("feat/git-context");
        expect(out[0]!.codingAgent!.modelCalls).toBe(12);
        expect(out[0]!.totalCost).toBe(4.2);
      });
    });

    describe("when gating a session that never had a title", () => {
      /** @scenario A viewer who cannot read captured content sees no session title */
      it("marks nothing redacted, so no placeholder is rendered", () => {
        const out = gateSessionTitle({
          sessions: [sessionWith(null)],
          protections: anonProtections,
        });

        expect(out[0]!.codingAgent!.title).toBeNull();
        expect(out[0]!.codingAgent!.titleRedacted).toBe(false);
      });
    });

    describe("when gating a session with no coding-agent row", () => {
      it("passes it through untouched", () => {
        const sessions = [{ conversationId: "s-2", codingAgent: null }];
        expect(gateSessionTitle({ sessions, protections: anonProtections })).toEqual(sessions);
      });
    });

    describe("when the viewer may read one side of the content only", () => {
      /** @scenario A viewer who cannot read captured content sees no session title */
      it("still strips the title, which paraphrases both sides", () => {
        const out = gateSessionTitle({
          sessions: [sessionWith("Fix the flaky session fold test")],
          protections: {
            ...anonProtections,
            canSeeCapturedInput: true,
            canSeeCapturedOutput: false,
          },
        });

        expect(out[0]!.codingAgent!.title).toBeNull();
        expect(out[0]!.codingAgent!.titleRedacted).toBe(true);
      });
    });
  });

  describe("given a viewer who may read captured content", () => {
    /** @scenario A viewer with full content visibility sees the title verbatim */
    it("leaves the session title untouched", () => {
      const out = gateSessionTitle({
        sessions: [
          {
            conversationId: "s-1",
            codingAgent: {
              title: "Fix the flaky session fold test",
              gitBranch: "feat/git-context",
            },
          },
        ],
        protections: memberProtections,
      });

      expect(out[0]!.codingAgent!.title).toBe("Fix the flaky session fold test");
      expect(out[0]!.codingAgent!.titleRedacted).toBe(false);
      expect(out[0]!.codingAgent!.gitBranch).toBe("feat/git-context");
    });
  });

  describe("given a member with cost:view", () => {
    /** @scenario A member resolving a scoped link sees costs only if they may in-app */
    it("leaves header spend untouched", () => {
      const header = { totalCost: 1.23, nonBilledCost: 0.4 } as TraceHeader;
      expect(gateHeaderCost({ header, protections: memberProtections }).totalCost).toBe(1.23);
    });

    it("leaves span-tree cost untouched", () => {
      const nodes = [{ spanId: "a", cost: 0.1 }] as SpanTreeNode[];
      expect(gateTreeNodes({ nodes, protections: memberProtections })[0]?.cost).toBe(0.1);
    });

    it("leaves Sessions lens spend untouched", () => {
      const sessions = [{ conversationId: "s-1", totalCost: 4.2 }];
      expect(gateSessionCost({ sessions, protections: memberProtections })[0]?.totalCost).toBe(4.2);
    });
  });

  describe("given a restricted-attribute rule", () => {
    it("redacts matching resource attributes for the viewer", () => {
      const resources: TraceResourceInfoDto = {
        rootSpanId: "root",
        resourceAttributes: { "service.name": "api", "customer.id": "acme" },
        scope: null,
        spans: [
          {
            spanId: "root",
            parentSpanId: null,
            resourceAttributes: { "customer.id": "acme" },
            scope: { name: "", version: null },
          },
        ],
      };
      const out = gateResources({
        resources,
        protections: {
          ...anonProtections,
          hiddenAttributes: [{ pattern: "customer.id", visibleTo: "Admins" }],
        },
      });
      expect(out.resourceAttributes["service.name"]).toBe("api");
      expect(out.resourceAttributes["customer.id"]).not.toBe("acme");
      expect(out.spans[0]?.resourceAttributes["customer.id"]).not.toBe("acme");
    });

    /**
     * Fail-closed on a policy outage: an unresolved privacy policy returns
     * a catch-all `*` rule, so `gateResources` must redact EVERY attribute —
     * pins the "catch-all means hide all" invariant.
     */
    it("redacts every resource attribute under the fail-closed catch-all rule", () => {
      const resources: TraceResourceInfoDto = {
        rootSpanId: "root",
        resourceAttributes: { "service.name": "api", "customer.id": "acme" },
        scope: null,
        spans: [
          {
            spanId: "root",
            parentSpanId: null,
            resourceAttributes: { "deployment.env": "prod" },
            scope: { name: "", version: null },
          },
        ],
      };
      const out = gateResources({
        resources,
        protections: {
          ...anonProtections,
          hiddenAttributes: [{ pattern: "*", visibleTo: "members of this project" }],
        },
      });
      expect(out.resourceAttributes["service.name"]).not.toBe("api");
      expect(out.resourceAttributes["customer.id"]).not.toBe("acme");
      expect(out.spans[0]?.resourceAttributes["deployment.env"]).not.toBe("prod");
    });

    it("leaves attributes untouched when no hidden rules apply", () => {
      const resources: TraceResourceInfoDto = {
        rootSpanId: "root",
        resourceAttributes: { "service.name": "api" },
        scope: null,
        spans: [],
      };
      const out = gateResources({ resources, protections: anonProtections });
      expect(out.resourceAttributes["service.name"]).toBe("api");
    });
  });

  describe("given trace events", () => {
    const events: DerivedTraceEvent[] = [
      {
        spanId: "s1",
        timestamp: 1000,
        name: "exception",
        attributes: { "exception.message": "secret", "exception.type": "Err" },
      },
    ];

    describe("when the viewer cannot read captured content", () => {
      it("blanks all event attributes", () => {
        const out = applyDerivedTraceEventProtections(events, anonProtections);
        expect(out[0]?.attributes["exception.message"]).toBe("[REDACTED]");
        expect(out[0]?.attributes["exception.type"]).toBe("[REDACTED]");
        expect(out[0]?.name).toBe("exception");
      });
    });

    describe("when the event predates the visibility cutoff", () => {
      it("blanks the attributes even for a content-visible viewer", () => {
        const out = applyDerivedTraceEventProtections(events, {
          ...memberProtections,
          visibilityCutoffMs: 5000,
        });
        expect(out[0]?.attributes["exception.message"]).toBe("[REDACTED]");
      });
    });

    describe("when content is visible and within the window", () => {
      it("keeps attributes but applies restricted-attribute rules", () => {
        const out = applyDerivedTraceEventProtections(events, {
          ...memberProtections,
          hiddenAttributes: [{ pattern: "exception.message", visibleTo: "Admins" }],
        });
        expect(out[0]?.attributes["exception.type"]).toBe("Err");
        expect(out[0]?.attributes["exception.message"]).not.toBe("secret");
      });
    });
  });

  describe("given evaluator verdicts", () => {
    const evaluations: Evaluation[] = [
      {
        evaluation_id: "eval_1",
        evaluator_id: "ev_check",
        name: "Faithfulness",
        status: "processed",
        passed: false,
        score: 0.2,
        details: 'The answer "the launch code is 1234" is not grounded.',
        inputs: { input: "what is the launch code?", output: "1234" },
        error: {
          has_error: true,
          message: "evaluator crashed on output: 1234",
          stacktrace: ["at scorer.py:42", "at runner.py:7"],
        },
        timestamps: {},
      },
    ];

    describe("when the viewer cannot read captured content", () => {
      /** @scenario Evaluator output never reveals content the viewer may not see */
      it("keeps the verdict but strips inputs, details and error text", () => {
        const out = gateEvaluations({ evaluations, protections: anonProtections });
        expect(out[0]?.passed).toBe(false);
        expect(out[0]?.score).toBe(0.2);
        expect(out[0]?.inputs).toBeUndefined();
        expect(out[0]?.details).toBeNull();
        expect(out[0]?.error?.message).toBe("");
        expect(out[0]?.error?.stacktrace).toEqual([]);
      });
    });

    describe("when the viewer may read captured content", () => {
      it("keeps details and the error message but still never a stacktrace or inputs", () => {
        const out = gateEvaluations({ evaluations, protections: memberProtections });
        expect(out[0]?.details).toContain("not grounded");
        expect(out[0]?.error?.message).toContain("evaluator crashed");
        expect(out[0]?.error?.stacktrace).toEqual([]);
        expect(out[0]?.inputs).toBeUndefined();
      });
    });

    describe("when the viewer may read output but not input", () => {
      /** Asymmetric policy: evaluator free text quotes both sides, so
       *  a viewer allowed only one side must still get neither, or they could
       *  reconstruct the hidden side from `details` / `error.message`. */
      it("strips details and error text despite output being visible", () => {
        const out = gateEvaluations({
          evaluations,
          protections: {
            ...anonProtections,
            canSeeCapturedInput: false,
            canSeeCapturedOutput: true,
          },
        });
        expect(out[0]?.details).toBeNull();
        expect(out[0]?.error?.message).toBe("");
        expect(out[0]?.error?.stacktrace).toEqual([]);
        expect(out[0]?.inputs).toBeUndefined();
      });
    });

    describe("when the viewer may read input and output but not tool calls", () => {
      /** @scenario "Every trace read withholds evaluation content from a viewer who cannot see tool calls" */
      it("strips details and error text, which can quote a tool call", () => {
        const out = gateEvaluations({
          evaluations,
          protections: {
            ...memberProtections,
            contentCategories: {
              input: { canSee: true, restrictVisibleTo: null },
              output: { canSee: true, restrictVisibleTo: null },
              system: { canSee: true, restrictVisibleTo: null },
              tools: { canSee: false, restrictVisibleTo: "Admins" },
            },
          },
        });
        expect(out[0]?.details).toBeNull();
        expect(out[0]?.error?.message).toBe("");
        expect(out[0]?.inputs).toBeUndefined();
        expect(out[0]?.score).toBe(0.2);
      });
    });
  });
});
