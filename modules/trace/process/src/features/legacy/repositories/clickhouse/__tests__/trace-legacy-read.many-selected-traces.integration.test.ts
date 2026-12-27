/**
 * An export of 10,000 selected traces, the most a request names: more ids than one query
 * parameter takes.
 * @see modules/trace/specs/trace-export-limits.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { TraceDateField, TracesForProjectResult } from "@langwatch/trace-contract";
import { explorerHiddenOrigins } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../../../../__tests__/support/authorization-proofs.fixture.ts";
import { openProtections } from "../../../../../repositories/clickhouse/__tests__/open-protections.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import {
  andFilterConditions,
  findHiddenOriginConditions,
} from "../../../../../rules/trace-filter-hidden-origins.rules.ts";
import { TraceCanonicalisationService } from "../../../../derivation/services/trace-canonicalisation.service.ts";
import type { LegacyTraceMappingService } from "../../../services/legacy-trace-mapping.service.ts";
import { mappedLegacyRead } from "./support/legacy-trace-mapping.support.ts";

const tenantId = `test-many-selected-${nanoid()}`;
const now = Date.now();
const PAGE = 100;
const window = { startDate: now - 60_000, endDate: now + 60_000 };

const idOf = (index: number) => index.toString(16).padStart(32, "0");
const selected = Array.from({ length: 10_000 }, (_, index) => idOf(index));
/** Stored traces from the whole length of the selection, its last id among them. */
const storedAndSelected = selected.filter((_, index) => index % 40 === 0 || index === 9_999);
const storedOnly = Array.from({ length: 50 }, (_, index) => idOf(20_000 + index));

const rowOf = (traceId: string) => ({
  ProjectionId: `proj-${nanoid()}`,
  TenantId: tenantId,
  TraceId: traceId,
  Version: "v1",
  Attributes: {},
  OccurredAt: new Date(now),
  CreatedAt: new Date(now),
  UpdatedAt: new Date(now),
  ComputedIOSchemaVersion: "v1",
  ComputedInput: "in",
  ComputedOutput: "out",
  TotalDurationMs: 100,
  SpanCount: 1,
  Models: [],
});

describe.skipIf(!testClickHouseConfigured())("a selection of 10,000 traces (integration)", () => {
  let ch: ClickHouseClient;
  let service: LegacyTraceMappingService;

  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    service = mappedLegacyRead({
      resolveClickHouseClient: async () => ch,
      traceCanonicalisation: TraceCanonicalisationService.create(),
    });
    await ch.insert({
      table: "trace_summaries",
      values: [...storedAndSelected, ...storedOnly].map(rowOf),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
  }, 120_000);

  afterAll(async () => {
    await ch?.command({
      query: "ALTER TABLE trace_summaries DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId },
    });
  });

  async function pageOf(input: {
    dateField: TraceDateField;
    scrollId: string | undefined;
  }): Promise<TracesForProjectResult> {
    const { dateField, scrollId } = input;
    const page = await service.listAllTracesForProject(
      { projectId: tenantId, ...window, filters: {}, traceIds: selected, pageSize: PAGE },
      openProtections,
      {
        downloadMode: true,
        dateField,
        scrollId: scrollId ?? null,
        filterWhere: andFilterConditions(
          findHiddenOriginConditions({
            hiddenOrigins: explorerHiddenOrigins(""),
            timeRange: { from: window.startDate, to: window.endDate },
            dateField,
            traceIds: selected,
          }),
        ),
        authorization: ownProof({ projectId: tenantId }),
        ownRead: ownProof({ projectId: tenantId }),
      },
    );
    if (!page) throw new Error("the list read answered nothing");
    return page;
  }

  /** @scenario "An export of the most traces a request may name reads them all" */
  it.each(["occurred", "updated"] as const)(
    "pages through every selected trace once, on the %s axis",
    async (dateField) => {
      const read: string[] = [];
      const totals = new Set<number>();
      let scrollId: string | undefined;
      do {
        const page = await pageOf({ dateField, scrollId });
        read.push(...page.groups.flat().map((trace) => trace.trace_id));
        totals.add(page.totalHits);
        scrollId = page.scrollId;
      } while (scrollId);

      expect(read.toSorted()).toEqual(storedAndSelected);
      expect([...totals]).toEqual([storedAndSelected.length]);
    },
    60_000,
  );
});
