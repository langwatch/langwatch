import {
  type ClickHouseQueryClient,
  idIndexFillTargets,
  isBatchTooLarge,
  type QueryRequest,
} from "@langwatch/clickhouse-client";
import {
  CODING_AGENT_SESSION_DECLARATIONS_TABLE,
  deletedTraceKeys,
  SESSION_DECLARATIONS_FILLED_MARKER,
  TRACE_REMOVALS_TABLE,
} from "@langwatch/clickhouse-markers";
import { ATTRIBUTE_DECLARATION_EVENT_KINDS } from "@langwatch/coding-agent-contract";

import type {
  CodingAgentSessionDeclarationsRepository as DeclarationsRepository,
  SessionDeclarationsCopy,
  SessionDeclarationsTarget,
} from "../coding-agent-session-declarations.repository.ts";

const SOURCE_TABLE = "coding_agent_session_events" as const;

/** The kinds 00143's view copies: the prompts a prompt hook's set starts at, and declarations. */
const COPIED_KINDS: readonly string[] = ["user_prompt", ...ATTRIBUTE_DECLARATION_EVENT_KINDS];

const COPIED_COLUMNS =
  "TenantId, SessionId, TimeUnixMs, RecordId, EventKind, TraceId, Attributes, UpdatedAt, " +
  "_retention_days";

/** One partition is read whole and streamed; no aggregation holds it in memory. */
const COPY_SETTINGS = { max_threads: 4, max_execution_time: 600 } as const;

/** One mutation names at most this many traces, so its statement stays small. */
const ERASE_BATCH_TRACE_IDS = 1000;

/** Copies the session events that declare attributes into the table LangWatchQL joins. */
export class CodingAgentSessionDeclarationsClickHouseRepository implements DeclarationsRepository {
  static create({
    clickhouse,
  }: {
    clickhouse: ClickHouseQueryClient;
  }): CodingAgentSessionDeclarationsClickHouseRepository {
    return new CodingAgentSessionDeclarationsClickHouseRepository(clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {}

  targets(): readonly SessionDeclarationsTarget[] {
    return idIndexFillTargets({ privateRoutes: this.clickhouse.privateRoutes() });
  }

  async partitions({ target }: { target: SessionDeclarationsTarget }): Promise<string[]> {
    const { rows } = await this.clickhouse.query<{ partition_id: string }>({
      ...routeOf(target),
      sql:
        "SELECT DISTINCT partition_id FROM system.parts " +
        "WHERE database = currentDatabase() AND table = {source:String} AND active " +
        "ORDER BY partition_id DESC",
      params: { source: SOURCE_TABLE },
      table: "system.parts",
      kind: "read",
      // The part list describes the server, which no tenant owns.
      SKIP_TENANT_CHECK: true,
    });
    return rows.map((row) => row.partition_id);
  }

  async copy({
    target,
    partition,
    slice,
    slices,
  }: {
    target: SessionDeclarationsTarget;
    partition: string;
    slice: number;
    slices: number;
  }): Promise<SessionDeclarationsCopy> {
    const sliced =
      slices > 1 ? " AND cityHash64(SessionId) % {slices:UInt32} = {slice:UInt32}" : "";
    try {
      await this.clickhouse.command({
        ...routeOf(target),
        sql:
          `INSERT INTO ${CODING_AGENT_SESSION_DECLARATIONS_TABLE} (${COPIED_COLUMNS}) ` +
          `SELECT ${COPIED_COLUMNS} FROM ${SOURCE_TABLE} ` +
          "WHERE _partition_id = {partition:String} AND EventKind IN {kinds:Array(String)}" +
          sliced,
        params: { partition, kinds: [...COPIED_KINDS], slice, slices },
        table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
        kind: "write",
        settings: COPY_SETTINGS,
        // A fill copies every tenant's rows of one partition; each row keeps its own tenant.
        SKIP_TENANT_CHECK: true,
        // The fill walks every partition by design, cold ones included, once each.
        SKIP_COLD_SCAN_CHECK: true,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error, isTooLarge: isBatchTooLarge(error) };
    }
  }

  async isFilled({ target }: { target: SessionDeclarationsTarget }): Promise<boolean> {
    const { rows } = await this.clickhouse.query<{ filled: number }>({
      ...routeOf(target),
      sql:
        `SELECT 1 AS filled FROM ${CODING_AGENT_SESSION_DECLARATIONS_TABLE} ` +
        "WHERE TenantId = '' AND SessionId = {filledMark:String} LIMIT 1",
      params: { filledMark: SESSION_DECLARATIONS_FILLED_MARKER },
      table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
      kind: "read",
      // The mark belongs to no tenant: its TenantId is '', which no real tenant has.
      SKIP_TENANT_CHECK: true,
    });
    return rows.length > 0;
  }

  async eraseDeletedTraces({ target }: { target: SessionDeclarationsTarget }): Promise<void> {
    const { rows } = await this.clickhouse.query<{ TenantId: string; TraceId: string }>({
      ...routeOf(target),
      // Only the traces the copy holds rows of, so the list of deletions stays small.
      sql: deletedTraceKeys({
        tenantPredicate:
          "(TenantId, TraceId) IN (SELECT DISTINCT TenantId, TraceId " +
          `FROM ${CODING_AGENT_SESSION_DECLARATIONS_TABLE} WHERE TraceId != '')`,
      }),
      table: TRACE_REMOVALS_TABLE,
      kind: "read",
      // Every tenant's deletions the copy holds; each pair is erased under its own tenant below.
      SKIP_TENANT_CHECK: true,
    });
    for (const [tenantId, traceIds] of traceIdsByTenant(rows)) {
      for (const batch of batchesOf({ items: traceIds, size: ERASE_BATCH_TRACE_IDS })) {
        await this.clickhouse.command({
          ...routeOf(target),
          // Literal ids are deterministic on every replica, so no allow_nondeterministic_mutations.
          sql:
            `ALTER TABLE ${CODING_AGENT_SESSION_DECLARATIONS_TABLE} DELETE ` +
            "WHERE TenantId = {tenantId:String} AND TraceId IN {traceIds:Array(String)}",
          params: { tenantId, traceIds: batch },
          table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
          kind: "write",
          settings: { mutations_sync: 2 },
          // Routed to the target read above, which the tenant's own route may not be.
          SKIP_TENANT_CHECK: true,
        });
      }
    }
  }

  async markFilled({ target }: { target: SessionDeclarationsTarget }): Promise<void> {
    await this.clickhouse.command({
      ...routeOf(target),
      // No retention keeps the mark forever, as the table's TTL reads it.
      sql:
        `INSERT INTO ${CODING_AGENT_SESSION_DECLARATIONS_TABLE} ` +
        "(TenantId, SessionId, _retention_days) VALUES ('', {filledMark:String}, 0)",
      params: { filledMark: SESSION_DECLARATIONS_FILLED_MARKER },
      table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
      kind: "write",
      // The mark belongs to no tenant: its TenantId is '', which no real tenant has.
      SKIP_TENANT_CHECK: true,
    });
  }
}

/** Each tenant's distinct trace ids: a trace deleted twice has two 'deleted' rows. */
function traceIdsByTenant(
  rows: readonly { TenantId: string; TraceId: string }[],
): Map<string, string[]> {
  const byTenant = new Map<string, Set<string>>();
  for (const row of rows) {
    const traceIds = byTenant.get(row.TenantId) ?? new Set<string>();
    traceIds.add(row.TraceId);
    byTenant.set(row.TenantId, traceIds);
  }
  return new Map([...byTenant].map(([tenantId, traceIds]) => [tenantId, [...traceIds]]));
}

function batchesOf({ items, size }: { items: readonly string[]; size: number }): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size));
  }
  return batches;
}

/** Routes a statement to the target: the shared server, or a private route's organisation. */
function routeOf(
  target: SessionDeclarationsTarget,
): Pick<QueryRequest, "tenantId" | "organizationId"> {
  return target.organizationId === undefined
    ? { tenantId: "" }
    : { tenantId: "", organizationId: target.organizationId };
}
