/**
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import type { PrincipalRef } from "@langwatch/authorization";
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ScenarioGradingSpansService } from "../scenario-grading-spans.service.ts";

const PROJECT_ID = "project-1";

const keyView: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
  hiddenAttributes: [{ pattern: "customer.*", visibleTo: "members of this project" }],
  visibilityCutoffMs: 123,
  withheldFromMs: 456,
  overPlan: { members: 6, maxMembers: 5 },
};
const memberView: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const publicView: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: false,
};

/** Trace reads that answer each viewer with its own view and record every span read. */
function fakeTraces() {
  const keyReads: { projectId: string; principal: PrincipalRef | null }[] = [];
  const viewerReads: { projectId: string; userId: string | null }[] = [];
  const spanReads: { projectId: string; traceId: string; protections: unknown }[] = [];
  const traces = {
    resolveApiKeyProtections: async (input: {
      projectId: string;
      principal: PrincipalRef | null;
    }) => {
      keyReads.push({ projectId: input.projectId, principal: input.principal });
      return input.principal?.type === "user" ? memberView : keyView;
    },
    resolveViewerProtections: async (input: { projectId: string; userId: string | null }) => {
      viewerReads.push(input);
      return publicView;
    },
    readOrderedSpansForTrace: async (input: {
      projectId: string;
      traceId: string;
      protections: unknown;
    }) => {
      spanReads.push(input);
      return [];
    },
  };
  return { traces, keyReads, viewerReads, spanReads };
}

describe("ScenarioGradingSpansService", () => {
  describe("when an API key reported the run", () => {
    /** @scenario "Grading a run reported with an API key reads its traces as that key sees them" */
    it("reads every trace through that key's view, resolved once", async () => {
      const { traces, keyReads, viewerReads, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "reporter", reporter: { type: "apiKey", id: "key-run" } },
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });
      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-2" });

      expect(keyReads).toEqual([
        { projectId: PROJECT_ID, principal: { type: "apiKey", id: "key-run" } },
      ]);
      expect(viewerReads).toEqual([]);
      expect(spanReads.map((read) => read.traceId)).toEqual(["trace-1", "trace-2"]);
      expect(spanReads[0]?.protections).toMatchObject({
        canSeeCosts: false,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        hiddenAttributes: keyView.hiddenAttributes,
      });
    });

    /** @scenario "Grading a run reported with an API key reads its traces as that key sees them" */
    it("reads in the run's own project whatever project a read names", async () => {
      const { traces, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "reporter", reporter: { type: "apiKey", id: "key-run" } },
      });

      await spans.getSpansByTraceId({ tenantId: "project-other", traceId: "trace-1" });

      expect(spanReads.map((read) => read.projectId)).toEqual([PROJECT_ID]);
    });
  });

  describe("when a legacy project key reported the run", () => {
    /** @scenario "Grading a run reported with a legacy project key reads its traces as that key sees them" */
    it("reads through the view of a credential with no principal", async () => {
      const { traces, keyReads } = fakeTraces();
      await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "reporter", reporter: { type: "legacyProjectKey" } },
      });

      expect(keyReads).toEqual([{ projectId: PROJECT_ID, principal: null }]);
    });
  });

  describe("when a member reported the run from the app", () => {
    /** @scenario "Grading a run a member reported from the app reads its traces as that member sees them" */
    it("reads through that member's view", async () => {
      const { traces, keyReads, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "reporter", reporter: { type: "user", id: "user-1" } },
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });

      expect(keyReads).toEqual([
        { projectId: PROJECT_ID, principal: { type: "user", id: "user-1" } },
      ]);
      expect(spanReads[0]?.protections).toMatchObject(memberView);
    });
  });

  describe("when the run's reporter is not known", () => {
    /** @scenario "Grading a run whose reporter is not known reads its traces as the public" */
    /** @scenario "Messages from a second credential make the run grade as the public" */
    it("reads as the public, never with everything visible", async () => {
      const { traces, keyReads, viewerReads, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "public" },
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });

      expect(viewerReads).toEqual([{ projectId: PROJECT_ID, userId: null }]);
      expect(keyReads).toEqual([]);
      expect(spanReads[0]?.protections).toMatchObject(publicView);
    });
  });

  describe("when the reporter's view carries a plan window", () => {
    /** @scenario "Grading keeps no plan window, as before" */
    it("drops the window and keeps the content and cost visibility", async () => {
      const { traces, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "reporter", reporter: { type: "apiKey", id: "key-run" } },
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });

      expect(spanReads[0]?.protections).toMatchObject({
        canSeeCapturedInput: false,
        visibilityCutoffMs: null,
        withheldFromMs: null,
        overPlan: null,
      });
    });
  });
});
