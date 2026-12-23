import { withoutRemovedTraces } from "@langwatch/clickhouse-client";
import {
  RESERVED_CAUSALITY_DEPTH,
  type TraceCandidate,
  type TraceCandidatePageInput,
  type TraceCandidateRange,
  type TraceCandidateSampleInput,
} from "@langwatch/trace-contract";
import { z } from "zod";

import { TraceCandidateRepository } from "../trace-candidate.repository.ts";
import type { TraceClickHouseResolver } from "./clickhouse.trace-member-client.repository.ts";
import { chNumber, chString } from "./stored-span-row.mapper.ts";

const candidateRowsSchema = z.array(
  z.object({ TraceId: chString, OccurredAtMs: chNumber, Conversation: z.string().nullable() }),
);
const totalRowsSchema = z.array(z.object({ Total: chNumber }));

/** A background read: it gives way to a member's page and never holds ClickHouse for long. */
const CANDIDATE_SETTINGS = { max_execution_time: "30", max_threads: "2" };

const SELECTED = `
  TraceId,
  toUnixTimestamp64Milli(OccurredAt) AS OccurredAtMs,
  nullIf(ConversationId, '') AS Conversation`;

/** The range on the sorting key, then what the evaluation trigger asks of a trace. */
const CANDIDATES = `
  FROM trace_analytics
  WHERE TenantId = {tenantId:String}
    AND OccurredAt >= fromUnixTimestamp64Milli({from:Int64})
    AND OccurredAt < fromUnixTimestamp64Milli({to:Int64})
    AND Origin != ''
    AND toInt32OrZero(Attributes['${RESERVED_CAUSALITY_DEPTH}']) < 1
    AND ${withoutRemovedTraces("TenantId = {tenantId:String}")}`;

function candidatesOf(rows: unknown): TraceCandidate[] {
  return candidateRowsSchema.parse(rows).map((row) => ({
    traceId: row.TraceId,
    occurredAt: row.OccurredAtMs,
    conversationId: row.Conversation,
  }));
}

/**
 * Reads `trace_analytics`, which is ordered by project, time and trace: a page reads itself, not
 * the project's history. Its rows are not merged first, so a trace may be listed twice (ADR-277).
 */
export class ClickHouseTraceCandidateRepository extends TraceCandidateRepository {
  static create(options: {
    resolveClient: TraceClickHouseResolver;
  }): ClickHouseTraceCandidateRepository {
    return new ClickHouseTraceCandidateRepository(options.resolveClient);
  }

  private constructor(private readonly resolveClient: TraceClickHouseResolver) {
    super();
  }

  async findPage({
    projectId,
    from,
    to,
    limit,
    before,
  }: TraceCandidatePageInput): Promise<TraceCandidate[]> {
    const client = await this.resolveClient(projectId);
    // The first bound is the sorting key's own, so a later page starts reading where it goes on.
    const goesOn = `
      AND OccurredAt <= fromUnixTimestamp64Milli({beforeAt:Int64})
      AND (OccurredAt, TraceId) < (fromUnixTimestamp64Milli({beforeAt:Int64}), {beforeId:String})`;
    const result = await client.query({
      query: `
        SELECT ${SELECTED}
        ${CANDIDATES} ${before ? goesOn : ""}
        ORDER BY OccurredAt DESC, TraceId DESC
        LIMIT 1 BY TraceId
        LIMIT {limit:UInt32}
      `,
      query_params: {
        tenantId: projectId,
        from,
        to,
        limit,
        ...(before ? { beforeAt: before.occurredAt, beforeId: before.traceId } : {}),
      },
      format: "JSONEachRow",
      clickhouse_settings: CANDIDATE_SETTINGS,
    });
    return candidatesOf(await result.json());
  }

  async count({ projectId, from, to }: TraceCandidateRange): Promise<number> {
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      query: `SELECT uniq(TraceId) AS Total ${CANDIDATES}`,
      query_params: { tenantId: projectId, from, to },
      format: "JSONEachRow",
      clickhouse_settings: CANDIDATE_SETTINGS,
    });
    return totalRowsSchema.parse(await result.json())[0]?.Total ?? 0;
  }

  async findSample({
    projectId,
    from,
    to,
    everyNth,
    limit,
  }: TraceCandidateSampleInput): Promise<TraceCandidate[]> {
    const client = await this.resolveClient(projectId);
    const result = await client.query({
      query: `
        SELECT ${SELECTED}
        ${CANDIDATES}
          AND cityHash64(TraceId) % {everyNth:UInt64} = 0
        ORDER BY cityHash64(TraceId), TraceId, OccurredAt DESC
        LIMIT 1 BY TraceId
        LIMIT {limit:UInt32}
      `,
      query_params: { tenantId: projectId, from, to, everyNth, limit },
      format: "JSONEachRow",
      clickhouse_settings: CANDIDATE_SETTINGS,
    });
    return candidatesOf(await result.json());
  }
}
