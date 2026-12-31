/**
 * The facet reads on the real `TraceModule` list a trace's error text, which can quote a
 * failed tool call, only to a viewer who may see tool calls.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  type CategoryVisibility,
  type FacetValuesResult,
  type Protections,
  type TraceListRead,
  traceFacetsQuerySchema,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { CLICKHOUSE_FACET_CATALOG } from "../../features/facet/repositories/clickhouse/clickhouse.trace-facet-registry.mapper.ts";
import { TraceFacetValuesService } from "../../features/facet/services/trace-facet-values.service.ts";
import { TraceTopicNamingService } from "../../features/topic/services/trace-topic-naming.service.ts";
import type { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import type { TracesListReader } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT_ID = "project-1";
const PROOF = ownProof({ projectId: PROJECT_ID });
const TIME_RANGE = { from: 1_000, to: 2_000 };
const TOOL_ERROR_TEXT = "acct 4471 missing";
const ERROR_VALUES = { values: [{ value: TOOL_ERROR_TEXT, count: 1 }], totalDistinct: 1 };
const METADATA_KEYS = {
  values: [
    { value: "metadata.salary_band", count: 1 },
    { value: "region", count: 1 },
  ],
  totalDistinct: 12,
};
const PROFILES = {
  values: [
    { value: '{"age":42}', count: 1 },
    { value: '{"city":"Utrecht"}', count: 1 },
  ],
  totalDistinct: 2,
};
const FACET_VALUES: Readonly<Record<string, FacetValuesResult>> = {
  metadataKeys: METADATA_KEYS,
  "attribute.profile": PROFILES,
};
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

const facetValues = TraceFacetValuesService.create({
  repository: createApiFixture<TraceListRead>({}, "list repository"),
  topicNaming: TraceTopicNamingService.create({
    topicNames: { findNamesByIds: async () => new Map() },
  }),
  facets: CLICKHOUSE_FACET_CATALOG,
});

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
          getFacetValues: async ({ facetKey }) => FACET_VALUES[facetKey] ?? ERROR_VALUES,
          resolveFacetKey: (input) => facetValues.resolveFacetKey(input),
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

/** The REST read that names one field, which resolves the key instead of emptying the values. */
const readField = ({ field, tools }: { field: string; tools: CategoryVisibility }) =>
  appFor(protectionsFor(tools)).readTraceFacetsForApiKey({
    projectId: PROJECT_ID,
    authorization: PROOF,
    principal: null,
    query: traceFacetsQuerySchema.parse({ field }),
  });

const UNLISTED_FIELDS = [
  "errorMessage",
  "span.attribute.tool_input",
  "span.attribute.full_command",
  "trace.attribute.tool.parameters",
  "event.attribute.content",
  "span.attribute.app.release_channel",
];

describe("given a REST facet read that names one field", () => {
  describe("when a viewer who cannot see tool calls names one", () => {
    /** @scenario "Facet values under an unlisted attribute are withheld" */
    it.each(UNLISTED_FIELDS)("refuses to list %s", async (field) => {
      await expect(readField({ field, tools: hidden })).rejects.toMatchObject({
        code: "trace_attribute_values_withheld",
      });
    });

    /** @scenario "Facet values under an unlisted attribute are withheld" */
    it("still lists an attribute known to carry no content", async () => {
      await expect(
        readField({ field: "span.attribute.gen_ai.request.model", tools: hidden }),
      ).resolves.toMatchObject({ total: 1 });
    });
  });

  describe("when a viewer who can see tool calls names the same field", () => {
    /** @scenario "Facet values under an unlisted attribute are withheld" */
    it.each(UNLISTED_FIELDS)("lists %s", async (field) => {
      expect(JSON.stringify(await readField({ field, tools: visible }))).toContain(TOOL_ERROR_TEXT);
    });
  });
});

describe("given a REST facet read that names a field copied from an attribute", () => {
  const readUnderRule = (field: string) =>
    appFor({
      ...protectionsFor(visible),
      hiddenAttributes: [{ pattern: "langwatch.user_id", visibleTo: "Admins" }],
    }).readTraceFacetsForApiKey({
      projectId: PROJECT_ID,
      authorization: PROOF,
      principal: null,
      query: traceFacetsQuerySchema.parse({ field }),
    });

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("refuses the field a rule hides and lists another", async () => {
    await expect(readUnderRule("user")).rejects.toMatchObject({
      code: "trace_attribute_values_withheld",
    });
    await expect(readUnderRule("customer")).resolves.toMatchObject({ total: 1 });
  });
});

describe("given a page of the names of a trace's metadata", () => {
  const readNames = (pattern: string) =>
    appFor(protectionsFor(visible)).readFacetValues({
      authorization: PROOF,
      protections: { ...protectionsFor(visible), hiddenAttributes: [{ pattern, visibleTo: "x" }] },
      timeRange: TIME_RANGE,
      facetKey: "metadataKeys",
      limit: 20,
      offset: 0,
    });

  /** @scenario "The filters offer no value or name of a restricted attribute" */
  it("leaves out the restricted name, and counts the names it does not show", async () => {
    await expect(readNames("metadata.salary_band")).resolves.toEqual({
      values: [{ value: "region", count: 1 }],
      totalDistinct: 11,
    });
    await expect(readNames("acme.*")).resolves.toEqual(METADATA_KEYS);
  });
});

describe("given a facet of an attribute whose values are JSON objects", () => {
  const readProfiles = ({ pattern, prefix }: { pattern: string; prefix?: string }) =>
    appFor({
      ...protectionsFor(visible),
      hiddenAttributes: [{ pattern, visibleTo: "Admins" }],
    }).readTraceFacetsForApiKey({
      projectId: PROJECT_ID,
      authorization: PROOF,
      principal: null,
      query: traceFacetsQuerySchema.parse({
        field: "trace.attribute.profile",
        ...(prefix !== undefined && { prefix }),
      }),
    });

  /** @scenario "The filters offer no value that holds a restricted key" */
  it("refuses it under a rule on a key inside it", async () => {
    await expect(readProfiles({ pattern: "profile.age" })).rejects.toMatchObject({
      code: "trace_attribute_values_withheld",
    });
    await expect(readProfiles({ pattern: "profiles.age" })).resolves.toMatchObject({ total: 2 });
  });

  /** @scenario "The filters offer no value that holds a restricted key" */
  it("leaves out the values a wildcard rule reaches into, and finds none by their text", async () => {
    await expect(readProfiles({ pattern: "*.age" })).resolves.toMatchObject({
      values: [{ value: '{"city":"Utrecht"}', count: 1 }],
      total: 1,
    });
    for (const prefix of ['{"age":4', '%"age":4']) {
      await expect(readProfiles({ pattern: "*.age", prefix })).resolves.toMatchObject({
        values: [],
        total: 0,
      });
    }
  });
});
