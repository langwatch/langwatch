/**
 * @vitest-environment node
 * Late spans of an erased trace are declined at the ingestion door, over trace_removals in
 * ClickHouse: no claim, no media preparation, no command. Spec: trace-removal.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import type { RecordSpanCommandData } from "@langwatch/trace-contract";
import { nanoid } from "nanoid";
import { beforeAll, describe, expect, it } from "vitest";

import { traceQueryClientFor } from "../../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import {
  startMigratedTraceClickHouse,
  testClickHouseConfigured,
} from "../../../repositories/clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { ClickHouseTraceRemovalRepository } from "../../../repositories/clickhouse/clickhouse.trace-removal.repository.ts";
import { MemoryTraceSpanDedupRepository } from "../../../repositories/memory/memory.trace-span-dedup.repository.ts";
import {
  type NormalizedSpanInput,
  type RecordSpanOutcome,
  TraceIngressCommand,
  TraceIngressPayload,
  TraceSpanCollectionService,
} from "../../ingestion/services/trace-span-collection.service.ts";
import type { TraceRemovalRow } from "../rules/trace-removal.rules.ts";
import { TraceErasedIngestService } from "../services/trace-erased-ingest.service.ts";

const clickHouseConfigured = testClickHouseConfigured();
const run = nanoid(8).toLowerCase();
const PROJECT = `support-agent-${run}`;

class RecordingCommands extends TraceIngressCommand {
  readonly recorded: RecordSpanCommandData[] = [];

  async recordSpan(data: RecordSpanCommandData): Promise<void> {
    this.recorded.push(data);
  }

  async recordSpans(data: readonly RecordSpanCommandData[]): Promise<RecordSpanOutcome[]> {
    this.recorded.push(...data);
    return data.map(() => ({ status: "recorded" }));
  }
}

/** Stands in for the edge media hook: every span it prepares could have raised a media link. */
class RecordingPayloads extends TraceIngressPayload {
  readonly prepared: string[] = [];

  async prepare(data: RecordSpanCommandData): Promise<RecordSpanCommandData> {
    this.prepared.push(data.span.traceId);
    return data;
  }
}

function lateSpan(traceId: string): NormalizedSpanInput {
  const now = String(Date.now() * 1_000_000);
  return {
    tenantId: PROJECT,
    span: {
      traceId,
      spanId: nanoid(16),
      parentSpanId: "",
      name: "late span",
      kind: 1,
      startTimeUnixNano: now,
      endTimeUnixNano: now,
      attributes: [],
      droppedAttributesCount: 0,
      events: [],
      droppedEventsCount: 0,
      links: [],
      droppedLinksCount: 0,
      status: { code: 0, message: "" },
      traceState: "",
      flags: 0,
    } as OtlpSpan,
    resource: null,
    instrumentationScope: null,
    piiRedactionLevel: "ESSENTIAL",
  };
}

function removalRow({
  traceId,
  state,
}: {
  traceId: string;
  state: TraceRemovalRow["state"];
}): TraceRemovalRow {
  const at = Date.now();
  return {
    tenantId: PROJECT,
    traceId,
    state,
    occurredAt: at,
    removedAt: at,
    removedByUserId: "user-ana",
    eraseAt: state === "archived" ? at + 90 * 86_400_000 : null,
    requestId: state === "deleted" ? `traceerasure_${run}` : "",
    updatedAt: at,
  };
}

describe.skipIf(!clickHouseConfigured)("given a trace deleted forever and one archived", () => {
  const erasedTrace = `erased-${run}`;
  const archivedTrace = `archived-${run}`;
  let ch: ClickHouseClient;
  let removals: ClickHouseTraceRemovalRepository;

  beforeAll(async () => {
    ch = await startMigratedTraceClickHouse();
    removals = ClickHouseTraceRemovalRepository.create(traceQueryClientFor(ch));
    await removals.insertRows({
      tenantId: PROJECT,
      rows: [
        removalRow({ traceId: erasedTrace, state: "archived" }),
        removalRow({ traceId: erasedTrace, state: "deleted" }),
        removalRow({ traceId: archivedTrace, state: "archived" }),
      ],
    });
  });

  function door() {
    const commands = new RecordingCommands();
    const payloads = new RecordingPayloads();
    const erasures = TraceErasedIngestService.create({ removals });
    const collection = TraceSpanCollectionService.create({
      dedup: MemoryTraceSpanDedupRepository.create(),
      commands,
      erasures,
      payloads,
    });
    return { commands, payloads, erasures, collection };
  }

  describe("when a late span of each trace arrives over OTLP", () => {
    /** @scenario Late spans of an erased trace are dropped at ingest */
    it("declines the erased trace's span before media or event, and ingests the archived one", async () => {
      const { commands, payloads, collection } = door();

      const results = await collection.ingestNormalizedSpans([
        lateSpan(erasedTrace),
        lateSpan(archivedTrace),
        lateSpan(erasedTrace),
      ]);

      expect(results.map((result) => result.status)).toEqual(["filtered", "collected", "filtered"]);
      expect(commands.recorded.map((data) => data.span.traceId)).toEqual([archivedTrace]);
      expect(payloads.prepared).toEqual([archivedTrace]);
    });
  });

  describe("when a late span reaches a direct ingress door", () => {
    it("records only the archived trace's span", async () => {
      const { commands, erasures } = door();
      const gated = erasures.gate(commands);

      for (const traceId of [erasedTrace, archivedTrace]) {
        const input = lateSpan(traceId);
        await gated.recordSpan({ ...input, occurredAt: Date.now() });
      }

      expect(commands.recorded.map((data) => data.span.traceId)).toEqual([archivedTrace]);
    });
  });

  describe("when a project never erased a trace", () => {
    it("answers no erased trace", async () => {
      const { erasures } = door();

      const erased = await erasures.erasedTraceIds({
        tenantId: `content-${run}`,
        traceIds: [erasedTrace],
      });

      expect(erased.size).toBe(0);
    });
  });
});
