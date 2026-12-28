/**
 * Summaries whose text holds half an emoji, written to a real ClickHouse through the routed client
 * production uses, and read back. A single upsert answers before ClickHouse parses it, so only the
 * row read back shows it was kept. Spec: modules/trace/specs/trace-summary-malformed-text.feature
 */
import { routedTestQueryClient } from "@langwatch/clickhouse-client/testing";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";
import type { TraceSummaryData } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import { createFoldState } from "../../../eventing/__tests__/trace-subscriber.fixtures.ts";
import { TRACE_ID_INDEXES } from "../clickhouse.trace-id-indexes.database.ts";
import { MemberTraceClickHouseClientRepository } from "../clickhouse.trace-member-client.repository.ts";
import { TraceSummaryClickHouseRepository } from "../trace-summary.repository.ts";

const tenantId = `test-tsumm-malformed-${nanoid()}`;
const base = Date.now() - 60 * 60 * 1000;

const WHOLE = "whole 😀 text";
const CUT_AT_END = `${WHOLE} cut \ud83d`;
const CUT_AT_END_STORED = `${WHOLE} cut \ufffd`;

const HALVES = [
  ["at the end", CUT_AT_END, CUT_AT_END_STORED],
  ["in the middle", `${WHOLE} cut \ud83d on`, `${WHOLE} cut \ufffd on`],
  ["before a quote", `"${WHOLE} cut \ud83d"`, `"${WHOLE} cut \ufffd"`],
  ["as the second half alone", `${WHOLE} cut \ude00 on`, `${WHOLE} cut \ufffd on`],
] as const;

let routed: ReturnType<typeof routedTestQueryClient> | undefined;
let repo: TraceSummaryClickHouseRepository;

const writes = {
  "stored alone": (data: TraceSummaryData) => repo.upsert(data, tenantId, 30),
  "stored in a batch": (data: TraceSummaryData) =>
    repo.upsertBatch([{ data, tenantId, retentionDays: 30 }]),
};

function summaryOf(over: Partial<TraceSummaryData>): TraceSummaryData {
  return createFoldState({
    traceId: `trace-${nanoid()}`,
    occurredAt: base,
    storageAnchorMs: base,
    createdAt: base,
    updatedAt: base,
    LastEventOccurredAt: base,
    ...over,
  });
}

/** The stored summary, once the server has flushed the insert that carried it. */
function storedSummary(traceId: string) {
  return vi.waitFor(
    async () => {
      const stored = await repo.findByTraceId({
        authorization: ownProof({ projectId: tenantId }),
        traceId,
      });
      if (stored === null) throw new Error("The summary is not stored");
      return stored;
    },
    { timeout: 15_000, interval: 200 },
  );
}

beforeAll(async () => {
  const { url } = await startMigratedTestClickHouse({
    suite: "trace-summary-malformed-text",
    name: "schema",
    environment: process.env,
  });
  routed = routedTestQueryClient({
    sharedUrl: url,
    privateUrls: {},
    directory: { organizationForTenant: async () => "org-shared" },
  });
  routed.client.declareIdIndexes({ indexes: TRACE_ID_INDEXES });
  repo = TraceSummaryClickHouseRepository.create({
    resolveClient: MemberTraceClickHouseClientRepository.resolverFor(routed.client),
    clickhouse: MemberTraceClickHouseClientRepository.authorizedFor(routed.client),
  });
}, 120_000);

afterAll(async () => {
  if (routed === undefined) return;
  await routed.client.command({
    tenantId,
    sql: "ALTER TABLE trace_summaries DELETE WHERE TenantId = {tenantId:String}",
    params: { tenantId },
  });
  await routed.close();
});

describe("given a summary whose text holds half an emoji", () => {
  describe.each(["stored alone", "stored in a batch"] as const)("when it is %s", (how) => {
    /** @scenario "A summary whose text holds half an emoji reads back" */
    it.each(HALVES)("reads back an input with the half %s", async (_where, text, expected) => {
      const summary = summaryOf({ computedInput: text, computedOutput: WHOLE });

      await writes[how](summary);

      expect(await storedSummary(summary.traceId)).toMatchObject({
        computedInput: expected,
        computedOutput: WHOLE,
      });
    });

    /** @scenario "A summary whose text holds half an emoji reads back" */
    it.each(HALVES)("reads back an output with the half %s", async (_where, text, expected) => {
      const summary = summaryOf({ computedInput: WHOLE, computedOutput: text });

      await writes[how](summary);

      expect(await storedSummary(summary.traceId)).toMatchObject({
        computedInput: WHOLE,
        computedOutput: expected,
      });
    });

    /** @scenario "A summary whose text holds half an emoji reads back" */
    it("reads back an error message and an attribute that hold one", async () => {
      const summary = summaryOf({
        errorMessage: CUT_AT_END,
        attributes: { "test.note": CUT_AT_END },
      });

      await writes[how](summary);

      expect(await storedSummary(summary.traceId)).toMatchObject({
        errorMessage: CUT_AT_END_STORED,
        attributes: { "test.note": CUT_AT_END_STORED },
      });
    });
  });
});
