/**
 * @vitest-environment node
 * A step's details apply an attribute rule to its events' scores, which are read by a short name.
 * @see modules/trace/specs/trace-span-event-scores.feature
 */
import { AuthorizedClickHouse } from "@langwatch/clickhouse-client";
import { idIndexedClientDouble } from "@langwatch/clickhouse-client/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { baseSpanSchema, type Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { openProtections } from "../../repositories/clickhouse/__tests__/open-protections.ts";
import { TRACE_ID_INDEXES } from "../../repositories/clickhouse/clickhouse.trace-id-indexes.database.ts";
import { SpanStorageClickHouseRepository } from "../../repositories/clickhouse/span-storage.repository.ts";
import type { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import type { TraceAppDependencies, TracesSpanReader } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const SPAN = { traceId: "trace-1", spanId: "span-1" };
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

/** One event as the store holds it: every attribute under its full name. */
const STORED_EVENT = {
  event_id: SPAN.spanId,
  trace_id: SPAN.traceId,
  project_id: "project-1",
  started_at: 1_000,
  event_type: "thumbs_up_down",
  attributes: {
    "event.metrics.vote": "1",
    "event.metrics.score": "4",
    "event.details.comment": "arrived late",
  },
};

const storedEvents = SpanStorageClickHouseRepository.create({
  resolveClient: async () => {
    throw new Error("nothing is written here");
  },
  clickhouse: new AuthorizedClickHouse({
    resolveClient: async () =>
      idIndexedClientDouble({
        indexes: TRACE_ID_INDEXES,
        driver: { execute: async () => ({ rows: [STORED_EVENT] }) },
      }),
  }),
});

/** The event's attributes in the step's details, for a viewer these rules hide values from. */
const readAttributes = (...patterns: string[]) =>
  readAttributesUnder({
    ...openProtections,
    hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
  });

async function readAttributesUnder(protections: Protections) {
  const app = createTraceAppHarness({
    protections: createApiFixture<TraceViewerProtectionService>(
      { resolve: async () => protections },
      "protections",
    ),
    spanCostSuggestions: createApiFixture<TraceAppDependencies["spanCostSuggestions"]>(
      { derive: async () => null },
      "spanCostSuggestions",
    ),
    traces: {
      summary: createApiFixture<TraceAppDependencies["traces"]["summary"]>(
        { getTraceAuthorization: async ({ authorization }) => authorization },
        "summary",
      ),
      spans: createApiFixture<TracesSpanReader>(
        {
          findSpanById: async () =>
            baseSpanSchema.parse({
              span_id: SPAN.spanId,
              trace_id: SPAN.traceId,
              type: "span",
              timestamps: { started_at: 1_000, finished_at: 1_010 },
            }),
          getSpanEvents: (read) => storedEvents.findSpanEvents(read),
        },
        "spans",
      ),
    },
  });
  const detail = await app.readSpanDetailForViewer({
    ...SPAN,
    projectId: "project-1",
    authorization: ownProof({ projectId: "project-1" }),
    viewerUserId: "viewer-1",
    occurredAtMs: STORED_EVENT.started_at,
  });
  return detail.events[0]?.attributes;
}

describe("given a step with an event that holds scores", () => {
  const captured = { vote: 1, score: 4, "event.details.comment": "arrived late" };

  /** @scenario "A step's details apply an attribute rule to an event's score" */
  it("shows every score when no rule names one", async () => {
    expect(await readAttributes()).toEqual(captured);
    expect(await readAttributes("acme.*")).toEqual(captured);
  });

  /** @scenario "A step's details apply an attribute rule to an event's score" */
  it.each([
    ["event.metrics.score", { ...captured, score: PLACEHOLDER }],
    ["event.metrics.vote", { ...captured, vote: PLACEHOLDER }],
    ["event.metrics.*", { ...captured, vote: PLACEHOLDER, score: PLACEHOLDER }],
    ["event.metrics", { ...captured, vote: PLACEHOLDER, score: PLACEHOLDER }],
    ["event.details", { ...captured, "event.details.comment": PLACEHOLDER }],
    ["event.details.comment", { ...captured, "event.details.comment": PLACEHOLDER }],
  ])("applies a rule on %s", async (pattern, expected) => {
    expect(await readAttributes(pattern)).toEqual(expected);
  });

  /** @scenario "A step's details hide the text of its events with captured input" */
  it("keeps the scores and hides the details when captured input is restricted", async () => {
    expect(await readAttributesUnder({ ...openProtections, canSeeCapturedInput: false })).toEqual({
      ...captured,
      "event.details.comment": "[REDACTED]",
    });
  });
});
