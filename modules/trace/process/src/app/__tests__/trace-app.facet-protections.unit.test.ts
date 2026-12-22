/**
 * The facet reads on the real `TraceModule` list a trace's error text, which can quote a
 * failed tool call, only to a viewer who may see tool calls.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  type CategoryVisibility,
  type Protections,
  traceFacetsQuerySchema,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import type { TracesListReader } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT_ID = "project-1";
const PROOF = ownProof({ projectId: PROJECT_ID });
const TIME_RANGE = { from: 1_000, to: 2_000 };
const TOOL_ERROR_TEXT = "acct 4471 missing";
const ERROR_VALUES = { values: [{ value: TOOL_ERROR_TEXT, count: 1 }], totalDistinct: 1 };
const ERROR_FACET = {
  key: "errorMessage",
  kind: "categorical" as const,
  label: "Error message",
  group: "trace" as const,
  topValues: ERROR_VALUES.values,
  totalDistinct: ERROR_VALUES.totalDistinct,
};

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function protectionsFor(tools: CategoryVisibility): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

function appFor(protections: Protections) {
  return createTraceAppHarness({
    projects: createApiFixture<ProjectApi>(
      { findById: async () => ({ id: PROJECT_ID, isPersonal: false }) as Project },
      "projects",
    ),
    protections: createApiFixture<TraceViewerProtectionService>({
      resolveForApiKey: async () => protections,
    }),
    traces: {
      list: createApiFixture<TracesListReader>(
        {
          getFacetValues: async () => ERROR_VALUES,
          getDiscover: async () => ({ facets: [ERROR_FACET], pending: false }),
          getFacets: async () => [ERROR_FACET],
        },
        "list",
      ),
    },
  });
}

type FacetRead = (protections: Protections) => Promise<unknown>;

const FACET_READS: [path: string, read: FacetRead][] = [
  [
    "one facet's values",
    (protections) =>
      appFor(protections).readFacetValues({
        authorization: PROOF,
        protections,
        timeRange: TIME_RANGE,
        facetKey: "errorMessage",
        limit: 20,
        offset: 0,
      }),
  ],
  [
    "the sidebar's facets without a query",
    (protections) =>
      appFor(protections).readDiscoverForQuery({
        projectId: PROJECT_ID,
        authorization: PROOF,
        protections,
        timeRange: TIME_RANGE,
      }),
  ],
  [
    "the sidebar's facets under a query",
    (protections) =>
      appFor(protections).readDiscoverForQuery({
        projectId: PROJECT_ID,
        authorization: PROOF,
        protections,
        timeRange: TIME_RANGE,
        query: "status:error",
      }),
  ],
  [
    "REST discovery without a field",
    (protections) =>
      appFor(protections).readTraceFacetsForApiKey({
        projectId: PROJECT_ID,
        authorization: PROOF,
        principal: null,
        query: traceFacetsQuerySchema.parse({}),
      }),
  ],
];

describe("given a stored error message that quotes a failed tool call", () => {
  describe("when a viewer who cannot see tool calls reads facets", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it.each(FACET_READS)("leaves the error text out of %s", async (_path, read) => {
      expect(JSON.stringify(await read(protectionsFor(hidden)))).not.toContain(TOOL_ERROR_TEXT);
    });
  });

  describe("when a viewer who can see tool calls reads facets", () => {
    /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
    it.each(FACET_READS)("lists the error text in %s", async (_path, read) => {
      expect(JSON.stringify(await read(protectionsFor(visible)))).toContain(TOOL_ERROR_TEXT);
    });
  });
});
