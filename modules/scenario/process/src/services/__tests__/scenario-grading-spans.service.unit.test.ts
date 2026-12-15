/**
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import type { PrincipalRef } from "@langwatch/authorization";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { GradingReader } from "../../rules/grading-reader.rules.ts";
import {
  GradingViewUnresolvedError,
  ScenarioGradingSpansService,
} from "../scenario-grading-spans.service.ts";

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
const everyCategoryVisible: Protections["contentCategories"] = {
  input: { canSee: true, restrictVisibleTo: null },
  output: { canSee: true, restrictVisibleTo: null },
  system: { canSee: true, restrictVisibleTo: null },
  tools: { canSee: true, restrictVisibleTo: null },
};
const memberView: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: everyCategoryVisible,
};
const publicView: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: false,
  contentCategories: everyCategoryVisible,
};
const toolsHiddenView: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: {
    ...everyCategoryVisible,
    tools: { canSee: false, restrictVisibleTo: "Admins" },
  },
};
const unresolvedView: Protections = {
  canSeeCosts: false,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
  policyUnresolved: true,
};

type GradingTraceReads = Pick<
  TraceApi,
  "readOrderedSpansForTrace" | "resolveApiKeyProtections" | "resolveViewerProtections"
>;

/** Trace reads that answer each viewer with its own view and record every read. */
function fakeTraces(views: { key?: Protections; public?: Protections } = {}) {
  const keyReads: { projectId: string; principal: PrincipalRef | null }[] = [];
  const viewerReads: { projectId: string; userId: string | null }[] = [];
  const spanReads: { projectId: string; traceId: string; protections: unknown }[] = [];
  const traces = createApiFixture<GradingTraceReads>({
    resolveApiKeyProtections: async ({ projectId, principal }) => {
      keyReads.push({ projectId, principal });
      return principal?.type === "user" ? memberView : (views.key ?? keyView);
    },
    resolveViewerProtections: async ({ projectId, userId }) => {
      viewerReads.push({ projectId, userId });
      return views.public ?? publicView;
    },
    readOrderedSpansForTrace: async ({ projectId, traceId, protections }) => {
      spanReads.push({ projectId, traceId, protections });
      return [];
    },
  });
  return { traces, keyReads, viewerReads, spanReads };
}

function keyReader(traceIds: string[] = ["trace-1", "trace-2"]): GradingReader {
  return { kind: "reporter", reporter: { type: "apiKey", id: "key-run" }, traceIds };
}

describe("ScenarioGradingSpansService", () => {
  describe("when an API key reported the run", () => {
    /** @scenario "Grading a run reported with an API key reads its traces as that key sees them" */
    it("reads every trace its events named through that key's view, resolved once", async () => {
      const { traces, keyReads, viewerReads, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: keyReader(),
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
        reader: keyReader(),
      });

      await spans.getSpansByTraceId({ tenantId: "project-other", traceId: "trace-1" });

      expect(spanReads.map((read) => read.projectId)).toEqual([PROJECT_ID]);
    });

    /** @scenario "A trace id the reporter's own events did not name is read as the public" */
    it("reads a trace id its events did not name as the public", async () => {
      const { traces, spanReads } = fakeTraces();
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: keyReader(["trace-1"]),
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });
      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-late" });

      expect(spanReads.map((read) => [read.traceId, read.protections])).toEqual([
        ["trace-1", expect.objectContaining({ hiddenAttributes: keyView.hiddenAttributes })],
        ["trace-late", expect.objectContaining(publicView)],
      ]);
    });
  });

  describe("when a legacy project key reported the run", () => {
    /** @scenario "Grading a run reported with a legacy project key reads its traces as that key sees them" */
    it("reads through the view of a credential with no principal", async () => {
      const { traces, keyReads } = fakeTraces();
      await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: { kind: "reporter", reporter: { type: "legacyProjectKey" }, traceIds: [] },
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
        reader: {
          kind: "reporter",
          reporter: { type: "user", id: "user-1" },
          traceIds: ["trace-1"],
        },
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
        reader: { kind: "public", reason: "no reporter recorded" },
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });
      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-2" });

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
        reader: keyReader(),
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

  describe("when the privacy policy cannot be resolved", () => {
    /** @scenario "Grading waits while the reporter's privacy policy cannot be resolved" */
    it("refuses the reporter's fail-closed view so the grading is retried", async () => {
      const { traces, spanReads } = fakeTraces({ key: unresolvedView });

      await expect(
        ScenarioGradingSpansService.create({ traces }).forReader({
          projectId: PROJECT_ID,
          reader: keyReader(),
        }),
      ).rejects.toBeInstanceOf(GradingViewUnresolvedError);
      expect(spanReads).toEqual([]);
    });

    /** @scenario "Grading waits while the reporter's privacy policy cannot be resolved" */
    it("refuses the public fail-closed view, up front or on a late trace", async () => {
      const { traces } = fakeTraces({ public: unresolvedView });
      const service = ScenarioGradingSpansService.create({ traces });

      await expect(
        service.forReader({
          projectId: PROJECT_ID,
          reader: { kind: "public", reason: "no reporter recorded" },
        }),
      ).rejects.toBeInstanceOf(GradingViewUnresolvedError);

      const spans = await service.forReader({
        projectId: PROJECT_ID,
        reader: keyReader(["trace-1"]),
      });
      await expect(
        spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-late" }),
      ).rejects.toBeInstanceOf(GradingViewUnresolvedError);
    });
  });

  describe("when the reporter's view hides system or tool turns", () => {
    /** @scenario "Grading never sees system or tool turns the reporter's view hides" */
    it("reads the conversation as hidden, input and output alike", async () => {
      const { traces, spanReads } = fakeTraces({ key: toolsHiddenView });
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: keyReader(),
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });

      expect(spanReads[0]?.protections).toMatchObject({
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        contentCategories: {
          input: { canSee: false, restrictVisibleTo: "Admins" },
          output: { canSee: false, restrictVisibleTo: "Admins" },
        },
      });
    });
  });

  describe("when the reporter's view shows system and tool turns", () => {
    /** @scenario "Grading never sees system or tool turns the reporter's view hides" */
    it("reads the conversation as the reporter sees it", async () => {
      const { traces, spanReads } = fakeTraces({ key: memberView });
      const spans = await ScenarioGradingSpansService.create({ traces }).forReader({
        projectId: PROJECT_ID,
        reader: keyReader(),
      });

      await spans.getSpansByTraceId({ tenantId: PROJECT_ID, traceId: "trace-1" });

      expect(spanReads[0]?.protections).toMatchObject(memberView);
    });
  });
});
