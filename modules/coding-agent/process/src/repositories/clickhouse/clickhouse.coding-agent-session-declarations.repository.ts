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
    await this.clickhouse.command({
      ...routeOf(target),
      sql:
        `ALTER TABLE ${CODING_AGENT_SESSION_DECLARATIONS_TABLE} DELETE ` +
        `WHERE (TenantId, TraceId) IN (${deletedTraceKeys({})})`,
      table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
      kind: "write",
      settings: { mutations_sync: 2 },
      // One sweep over every tenant's copied rows; each row is matched to its own tenant's trace.
      SKIP_TENANT_CHECK: true,
      // The sweep reaches every partition by design, once per fill of a target.
      SKIP_COLD_SCAN_CHECK: true,
    });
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

/** Routes a statement to the target: the shared server, or a private route's organisation. */
function routeOf(
  target: SessionDeclarationsTarget,
): Pick<QueryRequest, "tenantId" | "organizationId"> {
  return target.organizationId === undefined
    ? { tenantId: "" }
    : { tenantId: "", organizationId: target.organizationId };
}
