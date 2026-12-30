/**
 * Overrides and the one hand-written joined view for the coding-agent views that are not
 * `coding_agent_sessions` / `coding_agent_session_events` (#8085 / #8116 Part B, step 5).
 */

import type { UngatedViewDefinition } from "../../../rules/lwql-gate.rules.ts";
import { LWQL_HISTORY_DEBT_ISSUE } from "../../../rules/lwql-view-dedup-shape.rules.ts";
import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";
import { LWQL_SOURCE_ALIAS } from "./lwql-source-alias.rules.ts";

export const CODING_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  coding_agent_trace_sessions: {
    description: "Correlates a trace to the coding-agent session it belongs to.",
    grain: "one row per (TenantId, TraceId)",
    timeColumn: "OccurredAt",
    joinKeys: ["TraceId", "SessionId"],
    // `ReplacingMergeTree(UpdatedAt)` (migration 00051): a re-contribution of the
    // same trace writes a newer version, collapsed on `UpdatedAt`.
    dedup: {
      // Keyed (the default): every span or log of the trace writes a version with its own time, in
      // any order (coding-agent-trace-sessions.projection.ts, both map handlers).
      versionColumn: "UpdatedAt",
    },
  },
  stored_objects: {
    description: "Stored file objects: what was captured, its size and hash.",
    grain: "one row per id",
    timeColumn: "created_at",
    tenantColumn: "project_id",
    // `ReplacingMergeTree(inserted_at)` (migration 00023).
    dedup: {
      versionColumn: "inserted_at",
      // Stable: a re-publish copies created_at unchanged (object-storage-migration.service.ts, the
      // finalize loop).
      floorKind: "stable",
    },
    descriptions: {
      TenantId: "Project the object belongs to.",
    },
  },
};

/**
 * The request bodies `coding_tool_results` joins. A twin reads every body of each trace with a
 * tool call from its floor, however early, as the view joins them: a time cut on the bodies
 * would drop a long trace's older ones. log_records is ordered by trace, so the set prunes it.
 */
function requestBodiesSql({
  table,
  source,
  floor,
}: {
  table: string;
  source: string;
  floor?: string;
}): string {
  const traces =
    floor === undefined
      ? ""
      : `\n    AND (TenantId, CorrelationTraceId) IN (\n` +
        `      SELECT TenantId, TraceId FROM ${source}\n` +
        `      WHERE StartTime >= ${floor} AND SpanName = 'claude_code.tool'\n    )`;
  return (
    `  SELECT TenantId, CorrelationTraceId, EventName, ProviderSessionId, AttributesJson, ` +
    `TimeUnixMs\n  FROM ${table}\n  WHERE EventName = 'api_request_body'${traces}`
  );
}

/**
 * A tool call's printed output: `stored_spans` (one row per `claude_code.tool` span) LEFT-joined to
 * `log_records` (the request body OTel captured for that trace), matched by tenant and trace.
 */
export const CODING_TOOL_RESULTS: UngatedViewDefinition = {
  name: "coding_tool_results",
  sourceTable: "stored_spans",
  description:
    "One row per coding-agent tool call, with the text it printed back to " + "the agent.",
  grain: "one row per (TenantId, TraceId, SpanId), latest version only",
  grainColumns: ["TenantId", "TraceId", "SpanId"],
  joinKeys: ["TenantId", "TraceId", "SpanId", "SessionId", "ToolUseId"],
  // The span's own start, which `stored_spans` partitions by — filter on it to
  // prune partitions, like `spans.StartTime`. `CapturedAt` (the joined body's
  // write time) is not a partition column of either source.
  timeColumn: "StartTime",
  freshness: "seconds behind ingestion",
  where: `${LWQL_SOURCE_ALIAS}.\`SpanName\` = 'claude_code.tool'`,
  whereSourceColumns: ["SpanName"],
  join: {
    table: "log_records",
    alias: "l",
    kind: "LEFT",
    on:
      `${LWQL_SOURCE_ALIAS}.\`TenantId\` = l.\`TenantId\` AND ` +
      `${LWQL_SOURCE_ALIAS}.\`TraceId\` = l.\`CorrelationTraceId\` AND ` +
      `l.\`EventName\` = 'api_request_body'`,
    onSourceColumns: {
      primary: ["TenantId", "TraceId"],
      joined: ["TenantId", "CorrelationTraceId", "EventName"],
    },
    select: requestBodiesSql,
    sourceColumns: [
      "TenantId",
      "CorrelationTraceId",
      "EventName",
      "ProviderSessionId",
      "AttributesJson",
      "TimeUnixMs",
    ],
  },
  dedup: {
    keyColumns: ["TenantId", "TraceId", "SpanId"],
    // Mirrors `spans` (lwqlViews.ts): `stored_spans` is
    // `ReplacingMergeTree(StartTime)`, so `StartTime` — not a bookkeeping
    // `UpdatedAt` — is what the engine itself collapses on.
    versionColumn: "StartTime",
    // FINAL keeps the caller's bound on the span read; the twin bounds the joined bodies.
    floorColumn: "StartTime",
    historyExemption: {
      kind: "debt",
      reason:
        "the twin joins every request body of the window's traces, which may have been written " +
        "across many days before it, so its reads and memory grow with that history",
      issue: LWQL_HISTORY_DEBT_ISSUE,
      waives: "rowsReadAndMemory",
    },
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the tool call belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace the tool call's span belongs to.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "SpanId",
      type: "String",
      description: "The tool-call span's own id.",
      sourceColumns: ["SpanId"],
    },
    {
      name: "StartTime",
      type: "DateTime64(3)",
      description: "When the tool-call span started. Filter on this to prune partitions.",
      sourceColumns: ["StartTime"],
    },
    {
      name: "SessionId",
      type: "String",
      description: "Coding-agent session the captured request belongs to.",
      sourceColumns: [],
      joinedSourceColumns: ["ProviderSessionId"],
      expression: (_source, joined) => joined!("ProviderSessionId"),
    },
    {
      name: "ToolUseId",
      type: "String",
      description: "The tool call's id, as the agent's wire protocol assigned it.",
      sourceColumns: ["SpanAttributes"],
      expression: (source) => `${source("SpanAttributes")}['tool_use_id']`,
    },
    {
      name: "ToolName",
      type: "String",
      description: "Name of the tool that was called.",
      sourceColumns: ["SpanAttributes"],
      expression: (source) => `${source("SpanAttributes")}['tool_name']`,
    },
    {
      name: "Success",
      type: "Nullable(UInt8)",
      description:
        "1 when the span's status code is not the OTel error code (2), 0 " +
        "when it is, null when the span carries no status code.",
      sourceColumns: ["StatusCode"],
      expression: (source) => `${source("StatusCode")} != 2`,
    },
    {
      name: "OutputText",
      type: "String",
      description:
        "What the tool call printed back to the agent. Empty when no " +
        "request body was captured for this trace.",
      sourceColumns: ["SpanAttributes"],
      // Its content comes from the joined request body, not from the primary
      // side's `SpanAttributes` map (which it reads only to match `tool_use_id`)
      // — so its `output` gate is justified by the join, and the primary-side
      // key it reads is a filter, not the content.
      joinedSourceColumns: ["AttributesJson"],
      expression: (source, joined) => {
        const toolUseId = `${source("SpanAttributes")}['tool_use_id']`;
        const body = `JSONExtractString(${joined!("AttributesJson")}, 'body')`;
        const messages = `JSONExtractArrayRaw(${body}, 'messages')`;
        const blocks =
          `arrayFlatten(arrayMap(msg -> ` +
          `JSONExtractArrayRaw(JSONExtractRaw(msg, 'content')), ${messages}))`;
        const matching =
          `arrayFilter(b -> JSONExtractString(b, 'type') = 'tool_result' ` +
          `AND JSONExtractString(b, 'tool_use_id') = ${toolUseId}, ${blocks})`;
        const first = `arrayFirst(x -> 1, ${matching})`;
        const textBlocks =
          `arrayFilter(x -> JSONExtractString(x, 'type') = 'text', ` +
          `JSONExtractArrayRaw(JSONExtractRaw(${first}, 'content')))`;
        const concatenatedText =
          `arrayStringConcat(arrayMap(x -> JSONExtractString(x, 'text'), ` + `${textBlocks}), '')`;
        return (
          `if(${first} = '', '', ` +
          `if(JSONType(${first}, 'content') = 'String', ` +
          `JSONExtractString(${first}, 'content'), ${concatenatedText}))`
        );
      },
    },
    {
      name: "CapturedAt",
      type: "DateTime64(3)",
      description: "When the captured request body was written.",
      sourceColumns: [],
      joinedSourceColumns: ["TimeUnixMs"],
      expression: (_source, joined) => joined!("TimeUnixMs"),
    },
  ],
};
