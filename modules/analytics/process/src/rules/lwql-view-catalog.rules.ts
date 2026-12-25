/**
 * `analytics.*` view catalog: one entry per LangWatchQL view, the whole grantable public surface.
 * Free-text/no-gate columns and event-sourcing bookkeeping are deliberately absent; each trace's
 * several view kinds project one event stream, not duplicate answers -- grain and dedup vary.
 * @see ./types.ts — the shapes, and the derivations the validator reads
 * @see specs/lwql/api.feature
 */

import {
  CODING_AGENT_SESSION_DECLARATIONS_TABLE,
  SESSION_DECLARATIONS_FILLED_MARKER,
} from "@langwatch/clickhouse-markers";

import { CLICKHOUSE_OVERRIDES } from "../features/lwql-catalogue/rules/lwql-clickhouse-overrides.rules.ts";
import { CODING_TOOL_RESULTS } from "../features/lwql-catalogue/rules/lwql-coding-overrides.rules.ts";
import {
  AGGREGATING_ROLLUP_EXEMPTION,
  defineCatalogTable,
} from "../features/lwql-catalogue/rules/lwql-dataset-derivation.rules.ts";
import {
  LWQL_POSTGRES_CATALOG,
  LWQL_POSTGRES_CATALOGUE,
} from "../features/lwql-catalogue/rules/lwql-postgres-view-catalog.rules.ts";
import { LWQL_SOURCE_ALIAS } from "../features/lwql-catalogue/rules/lwql-source-alias.rules.ts";
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import {
  defineLwqlCatalog,
  defineTableCatalogue,
  exposedCatalogueColumns,
  type LwqlCatalogue,
  type LwqlTableCatalogue,
  LWQL_CLICKHOUSE_EVENT_TABLES,
  LWQL_TRACES_CATALOGUE,
} from "./lwql-catalogue.rules.ts";
import {
  contentFilteredMapSql,
  plainKeyedMapSql,
  plainStringMapSql,
} from "./lwql-content-gating.rules.ts";
import {
  catalogueColumnGates,
  type UngatedViewDefinition,
  withCatalogueGates,
} from "./lwql-gate.rules.ts";
import { sourceOfOrigin } from "./lwql-source-column.rules.ts";
import { LWQL_HISTORY_DEBT_ISSUE, LWQL_KEYED_FLOOR_DEBT } from "./lwql-view-dedup-shape.rules.ts";

/**
 * How long after a write a row can be missing from these views. The projections are folded by
 * the event-sourcing pipeline, so the number the schema endpoint publishes is about that
 * pipeline, not about ClickHouse.
 */
const PROJECTION_FRESHNESS = "seconds behind ingestion";

/**
 * ## Two datasets over one trace, and why that is not two answers `traces` and `trace_metrics`
 * are both one row per trace, and `evaluations` and `evaluation_metrics` are both one row per
 * evaluation, because the write path maintains two projections of each.
 */
const TRACES: UngatedViewDefinition = {
  name: "traces",
  sourceTable: "trace_summaries",
  description: "One row per trace, with its timing, token, cost and error rollups.",
  grain: "one row per (TenantId, TraceId), latest version only",
  joinKeys: ["TenantId", "TraceId"],
  timeColumn: "OccurredAt",
  freshness: PROJECTION_FRESHNESS,
  // Not grouped on `OccurredAt`: a row folded before the anchor froze (ADR-071) may have moved
  // it, and the view keeps one row per trace (analytics ADR-006). A newer version may carry an
  // earlier anchor, so the floor is keyed, not stable (analytics ADR-006, amendment 2026-12-11).
  dedup: {
    keyColumns: ["TenantId", "TraceId"],
    versionColumn: "UpdatedAt",
    strategy: "latest-in-order",
    tieBreakColumns: ["Version"],
    floorColumn: "OccurredAt",
    floorKind: "keyed",
    historyExemption: LWQL_KEYED_FLOOR_DEBT,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the trace belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace identifier, unique within the project.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "TraceName",
      type: "String",
      description: "Display name of the trace, empty when none was recorded.",
      sourceColumns: ["TraceName"],
    },
    {
      name: "OccurredAt",
      type: "DateTime64(3)",
      description: "When the trace started. Filter on this to prune partitions.",
      sourceColumns: ["OccurredAt"],
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the summary was written.",
      sourceColumns: ["UpdatedAt"],
    },
    {
      name: "TotalDurationMs",
      type: "Int64",
      unit: "ms",
      description: "Wall-clock duration of the whole trace, in milliseconds.",
      sourceColumns: ["TotalDurationMs"],
    },
    {
      name: "TimeToFirstTokenMs",
      type: "Nullable(UInt32)",
      unit: "ms",
      description: "Milliseconds until the first generated token.",
      sourceColumns: ["TimeToFirstTokenMs"],
    },
    {
      name: "TimeToLastTokenMs",
      type: "Nullable(UInt32)",
      unit: "ms",
      description: "Milliseconds until the last generated token.",
      sourceColumns: ["TimeToLastTokenMs"],
    },
    {
      name: "TokensPerSecond",
      type: "Nullable(UInt32)",
      unit: "tokens/s",
      description: "Generation throughput over the trace.",
      sourceColumns: ["TokensPerSecond"],
    },
    {
      name: "SpanCount",
      type: "UInt32",
      description: "Number of spans recorded under the trace.",
      sourceColumns: ["SpanCount"],
    },
    {
      name: "ContainsErrorStatus",
      type: "Bool",
      description: "Whether any span of the trace ended in an error status.",
      sourceColumns: ["ContainsErrorStatus"],
    },
    {
      name: "ContainsOKStatus",
      type: "Bool",
      description: "Whether any span of the trace ended in an OK status.",
      sourceColumns: ["ContainsOKStatus"],
    },
    {
      name: "Models",
      type: "Array(String)",
      description: "Every model used anywhere in the trace.",
      sourceColumns: ["Models"],
    },
    {
      name: "TotalCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Billed cost of the trace, in USD.",
      sourceColumns: ["TotalCost"],
    },
    {
      name: "UnpricedSpanCount",
      type: "UInt32",
      description:
        "Spans whose model has no price, so their cost is unknown rather than zero. 0 on traces stored before this was recorded.",
      sourceColumns: ["UnpricedSpanCount"],
    },
    {
      name: "UnpricedModels",
      type: "Array(LowCardinality(String))",
      description:
        "The models of those unpriced spans, sorted. Empty on traces stored before this was recorded.",
      sourceColumns: ["UnpricedModels"],
    },
    {
      name: "TokensEstimated",
      type: "Bool",
      description: "Whether token counts were estimated rather than reported by the provider.",
      sourceColumns: ["TokensEstimated"],
    },
    {
      name: "TotalPromptTokenCount",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Prompt tokens across the trace.",
      sourceColumns: ["TotalPromptTokenCount"],
    },
    {
      name: "TotalCompletionTokenCount",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Completion tokens across the trace.",
      sourceColumns: ["TotalCompletionTokenCount"],
    },
    {
      name: "SatisfactionScore",
      type: "Nullable(Float64)",
      description: "Derived satisfaction score, when one was computed.",
      sourceColumns: ["SatisfactionScore"],
    },
    {
      name: "TopicId",
      type: "Nullable(String)",
      description: "Topic the trace was clustered into.",
      sourceColumns: ["TopicId"],
    },
    {
      name: "SubTopicId",
      type: "Nullable(String)",
      description: "Sub-topic the trace was clustered into.",
      sourceColumns: ["SubTopicId"],
    },
    // `HasAnnotation` is deliberately not exposed, and it is the one absence here that is about
    // agreement rather than about sensitivity. It is folded from
    // `trace_summaries.AnnotationIds`, a *best-effort* dual-write of the annotation ids, while
    // the `annotations` dataset reads PostgreSQL directly.
    {
      name: "ContainsPrompt",
      type: "Bool",
      description: "Whether the trace used a managed prompt.",
      sourceColumns: ["ContainsPrompt"],
    },
    {
      name: "SelectedPromptId",
      type: "Nullable(String)",
      description: "Managed prompt selected for the trace.",
      sourceColumns: ["SelectedPromptId"],
    },
    {
      name: "LastUsedPromptId",
      type: "Nullable(String)",
      description: "Last managed prompt used in the trace.",
      sourceColumns: ["LastUsedPromptId"],
    },
    {
      name: "LastUsedPromptVersionId",
      type: "Nullable(String)",
      description: "Version of the last managed prompt used.",
      sourceColumns: ["LastUsedPromptVersionId"],
    },
    {
      name: "LastUsedPromptVersionNumber",
      type: "Nullable(UInt32)",
      description: "Version number of the last managed prompt used.",
      sourceColumns: ["LastUsedPromptVersionNumber"],
    },
    {
      name: "SourceType",
      type: "LowCardinality(String)",
      description: "Which product surface produced the trace.",
      sourceColumns: ["SourceType"],
    },
    {
      name: "Attributes",
      type: "Map(String, String)",
      description: "Trace-level attributes, with every captured-content key removed.",
      sourceColumns: ["Attributes"],
      expression: (source) => contentFilteredMapSql(source("Attributes")),
    },
    {
      name: "CapturedInput",
      type: "Nullable(String)",
      description: "The trace's captured input.",
      sourceColumns: ["ComputedInput"],
    },
    {
      name: "CapturedOutput",
      type: "Nullable(String)",
      description: "The trace's captured output.",
      sourceColumns: ["ComputedOutput"],
    },
  ],
};

/** Spans: one row per span, the OpenTelemetry record as stored. */
const SPANS: UngatedViewDefinition = {
  name: "spans",
  sourceTable: "stored_spans",
  description: "One row per span, with its timing, status and attributes.",
  grain: "one row per (TenantId, TraceId, SpanId), latest version only",
  joinKeys: ["TenantId", "TraceId", "SpanId"],
  timeColumn: "StartTime",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    keyColumns: ["TenantId", "TraceId", "SpanId"],
    // Not `UpdatedAt`: `stored_spans` is `ReplacingMergeTree(StartTime)`, so
    // `StartTime` is what the engine itself collapses on. Deduplicating on a
    // different column than the engine does would disagree with a merged part.
    versionColumn: "StartTime",
    // The floor is the version, so the survivor is never below a version FINAL drops for being
    // below the bound (analytics ADR-005, amendment 2026-12-14).
    floorColumn: "StartTime",
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the span belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace the span belongs to.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "SpanId",
      type: "String",
      description: "Span identifier, unique within the trace.",
      sourceColumns: ["SpanId"],
    },
    {
      name: "ParentSpanId",
      type: "Nullable(String)",
      description: "Parent span, null for the root span.",
      sourceColumns: ["ParentSpanId"],
      nullIsValue: true,
    },
    {
      name: "StartTime",
      type: "DateTime64(3)",
      description: "When the span started. Filter on this to prune partitions.",
      sourceColumns: ["StartTime"],
    },
    {
      name: "EndTime",
      type: "DateTime64(3)",
      description: "When the span ended.",
      sourceColumns: ["EndTime"],
    },
    {
      name: "DurationMs",
      type: "UInt64",
      unit: "ms",
      description: "Span duration in milliseconds.",
      sourceColumns: ["DurationMs"],
    },
    {
      name: "SpanName",
      type: "LowCardinality(String)",
      description: "Operation name of the span.",
      sourceColumns: ["SpanName"],
    },
    {
      name: "SpanKind",
      type: "UInt8",
      description: "OpenTelemetry span kind.",
      sourceColumns: ["SpanKind"],
    },
    {
      name: "ServiceName",
      type: "LowCardinality(String)",
      description: "Service that emitted the span.",
      sourceColumns: ["ServiceName"],
    },
    {
      name: "ScopeName",
      type: "String",
      description: "Instrumentation scope that emitted the span.",
      sourceColumns: ["ScopeName"],
    },
    {
      name: "StatusCode",
      type: "Nullable(UInt8)",
      description: "OpenTelemetry status code.",
      sourceColumns: ["StatusCode"],
    },
    {
      name: "Sampled",
      type: "UInt8",
      description: "Whether the span was sampled in.",
      sourceColumns: ["Sampled"],
    },
    {
      name: "Cost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Billed cost attributed to the span, in USD.",
      sourceColumns: ["Cost"],
    },
    {
      name: "NonBilledCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Cost attributed to the span that is not billed, in USD.",
      sourceColumns: ["NonBilledCost"],
    },
    {
      name: "SpanAttributes",
      // Not the source's `Map(LowCardinality(String), String)`: the view casts to
      // one type every server version returns (plainStringMapSql).
      type: "Map(String, String)",
      description:
        "Span attributes, with every captured-content key removed. Content is reachable only through CapturedInput and CapturedOutput.",
      sourceColumns: ["SpanAttributes"],
      expression: (source) => plainStringMapSql(contentFilteredMapSql(source("SpanAttributes"))),
    },
    {
      name: "ResourceAttributes",
      type: "Map(String, String)",
      description: "Resource attributes, with every captured-content key removed.",
      sourceColumns: ["ResourceAttributes"],
      expression: (source) =>
        plainStringMapSql(contentFilteredMapSql(source("ResourceAttributes"))),
    },
    {
      name: "CapturedInput",
      type: "String",
      description:
        "The span's captured input, in LangWatch's canonical attribute. Empty when the span recorded none.",
      sourceColumns: ["SpanAttributes"],
      expression: (source) => `${source("SpanAttributes")}['langwatch.input']`,
    },
    {
      name: "CapturedOutput",
      type: "String",
      description:
        "The span's captured output, in LangWatch's canonical attribute. Empty when the span recorded none.",
      sourceColumns: ["SpanAttributes"],
      expression: (source) => `${source("SpanAttributes")}['langwatch.output']`,
    },
  ],
};

/**
 * Span metrics: one row per span, the span facts the stock widgets read and no map, written by
 * the trace module's spanAnalytics projection (analytics ADR-006). History from the replay's floor.
 */
const SPAN_METRICS: UngatedViewDefinition = {
  name: "span_metrics",
  sourceTable: "span_analytics",
  description:
    "One row per span with its timing, status, cost and the LangWatch facts dashboards group by, and no attribute map. Holds spans from the span_analytics floor on.",
  grain: "one row per (TenantId, TraceId, SpanId)",
  joinKeys: ["TenantId", "TraceId", "SpanId"],
  timeColumn: "StartTime",
  freshness: PROJECTION_FRESHNESS,
  // SpanAnalyticsStore looks a span's key up before appending, so a re-sent span keeps its
  // first copy. Duplicates are rare (ADR-034 amendment residuals) and a read counts them. A
  // dedup here held every span key of the period in memory (analytics ADR-006).
  dedup: {
    keyColumns: ["TenantId", "TraceId", "SpanId"],
    strategy: "none",
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the span belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace the span belongs to.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "SpanId",
      type: "String",
      description: "Span identifier, unique within the trace.",
      sourceColumns: ["SpanId"],
    },
    {
      name: "ParentSpanId",
      type: "Nullable(String)",
      description: "Parent span, null for the root span.",
      sourceColumns: ["ParentSpanId"],
      nullIsValue: true,
    },
    {
      name: "StartTime",
      type: "DateTime64(3)",
      description: "When the span started. Filter on this to prune partitions.",
      sourceColumns: ["StartTime"],
    },
    {
      name: "EndTime",
      type: "DateTime64(3)",
      description: "When the span ended.",
      sourceColumns: ["EndTime"],
    },
    {
      name: "DurationMs",
      type: "UInt64",
      unit: "ms",
      description: "Span duration in milliseconds.",
      sourceColumns: ["DurationMs"],
    },
    {
      name: "SpanName",
      type: "LowCardinality(String)",
      description: "Operation name of the span.",
      sourceColumns: ["SpanName"],
    },
    {
      name: "SpanKind",
      type: "UInt8",
      description: "OpenTelemetry span kind.",
      sourceColumns: ["SpanKind"],
    },
    {
      name: "StatusCode",
      type: "Nullable(UInt8)",
      description: "OpenTelemetry status code.",
      sourceColumns: ["StatusCode"],
    },
    {
      name: "Cost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Billed cost attributed to the span, in USD.",
      sourceColumns: ["Cost"],
    },
    {
      name: "NonBilledCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Cost attributed to the span that is not billed, in USD.",
      sourceColumns: ["NonBilledCost"],
    },
    {
      name: "SpanType",
      type: "LowCardinality(String)",
      description:
        "LangWatch's kind of span, such as llm, tool or rag, from langwatch.span.type. Empty when the span sent none.",
      sourceColumns: ["SpanType"],
    },
    {
      name: "ErrorType",
      type: "String",
      description:
        "The type of error the span recorded, from exception.type, else error.type. Empty when it recorded neither.",
      sourceColumns: ["ErrorType"],
    },
    {
      name: "RagContextCount",
      type: "UInt32",
      description:
        "How many contexts a retrieval span returned, the length of langwatch.rag.contexts. 0 when it returned none or sent no list.",
      sourceColumns: ["RagContextCount"],
    },
    {
      name: "DeploymentEnvironment",
      type: "String",
      description:
        "The environment the span's service ran in, from the resource's deployment.environment, else deployment.environment.name. Empty when it sent neither.",
      sourceColumns: ["DeploymentEnvironment"],
    },
  ],
};

/** Evaluations: one row per evaluation run. */
const EVALUATIONS: UngatedViewDefinition = {
  name: "evaluations",
  sourceTable: "evaluation_runs",
  description: "One row per evaluation run, with its score and outcome.",
  grain: "one row per (TenantId, EvaluationId), latest version only",
  joinKeys: ["TenantId", "TraceId"],
  timeColumn: "ScheduledAt",
  freshness: PROJECTION_FRESHNESS,
  // A newer version may carry an earlier ScheduledAt, so the floor is keyed: it keeps every version
  // of a key with any version from the bound (analytics ADR-006, amendment 2026-12-11).
  dedup: {
    keyColumns: ["TenantId", "EvaluationId"],
    versionColumn: "UpdatedAt",
    strategy: "latest-in-order",
    tieBreakColumns: ["Version"],
    floorColumn: "ScheduledAt",
    floorKind: "keyed",
    // A run's TraceId can be filled after its first version, so the twin keeps the keys on it.
    traceIdsCut: "keyed",
    floorFlag: "release_lwql_keyed_floor_more_views",
    historyExemption: LWQL_KEYED_FLOOR_DEBT,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the evaluation belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "EvaluationId",
      type: "String",
      description: "Evaluation run identifier.",
      sourceColumns: ["EvaluationId"],
    },
    {
      name: "TraceId",
      type: "Nullable(String)",
      description: "Trace the evaluation ran against, when it ran against one.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "EvaluatorId",
      type: "String",
      description: "Evaluator that produced the result.",
      sourceColumns: ["EvaluatorId"],
    },
    {
      name: "EvaluatorType",
      type: "LowCardinality(String)",
      description: "Kind of evaluator.",
      sourceColumns: ["EvaluatorType"],
    },
    {
      name: "EvaluatorName",
      type: "Nullable(String)",
      description: "Display name of the evaluator.",
      sourceColumns: ["EvaluatorName"],
    },
    {
      name: "IsGuardrail",
      type: "UInt8",
      description: "Whether the evaluator ran as a guardrail.",
      sourceColumns: ["IsGuardrail"],
    },
    {
      name: "Status",
      type: "LowCardinality(String)",
      description: "Terminal state of the run: processed, skipped, or error.",
      sourceColumns: ["Status"],
    },
    {
      name: "Score",
      type: "Nullable(Float64)",
      description: "Numeric score, when the evaluator produced one.",
      sourceColumns: ["Score"],
    },
    {
      name: "Passed",
      type: "Nullable(UInt8)",
      description: "Pass/fail outcome, when the evaluator produced one.",
      sourceColumns: ["Passed"],
    },
    {
      name: "Label",
      type: "Nullable(String)",
      description: "Categorical outcome, when the evaluator produced one.",
      sourceColumns: ["Label"],
    },
    {
      name: "Details",
      type: "Nullable(String)",
      description: "The evaluator's explanation of its result.",
      sourceColumns: ["Details"],
    },
    {
      name: "ScheduledAt",
      type: "DateTime64(3)",
      description: "When the run was scheduled. Filter on this to prune partitions.",
      sourceColumns: ["ScheduledAt"],
    },
    {
      name: "StartedAt",
      type: "Nullable(DateTime64(3))",
      description: "When the run started.",
      sourceColumns: ["StartedAt"],
    },
    {
      name: "CompletedAt",
      type: "Nullable(DateTime64(3))",
      description: "When the run finished.",
      sourceColumns: ["CompletedAt"],
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the run was written.",
      sourceColumns: ["UpdatedAt"],
    },
    {
      name: "ArchivedAt",
      type: "Nullable(DateTime64(3))",
      description: "When the run was archived, null while it is live.",
      sourceColumns: ["ArchivedAt"],
      nullIsValue: true,
    },
    {
      name: "CapturedInputs",
      type: "Nullable(String)",
      description: "The payload the evaluator was given.",
      sourceColumns: ["Inputs"],
    },
    {
      name: "EvaluatorVersion",
      type: "Nullable(UInt32)",
      description:
        "Version of the evaluator that judged the run. Null when the evaluator has no versions, or the run was written before this column existed.",
      sourceColumns: ["EvaluatorVersion"],
    },
    {
      name: "Origin",
      type: "LowCardinality(Nullable(String))",
      description:
        "Why the run happened: online (as traces arrive), backfill (over past traces), audit (a stronger model re-judging a sample) or evaluate (a direct call to the evaluate API). Null when the run did not record it.",
      sourceColumns: ["Origin"],
      nullIsValue: true,
    },
    {
      name: "Engine",
      type: "LowCardinality(Nullable(String))",
      description:
        "Kind of evaluator that judged the run: llm_judge, decision, agent, code, query or specialised. Null when the run did not record it.",
      sourceColumns: ["Engine"],
      nullIsValue: true,
    },
    {
      name: "JudgedOn",
      type: "LowCardinality(Nullable(String))",
      description:
        "What the judge read: text, audio or image. Null when the run never reached its evaluator or did not record it.",
      sourceColumns: ["JudgedOn"],
      nullIsValue: true,
    },
    {
      name: "Reason",
      type: "Nullable(String)",
      description:
        "Why the run did not pass: the reason code the judge gave for a fail, the cause of an error, or the code of a skip. Null when none was given.",
      sourceColumns: ["Reason"],
      nullIsValue: true,
    },
    {
      name: "ConversationId",
      type: "Nullable(String)",
      description:
        "Conversation (thread) the evaluated trace belongs to. Null when it has none or the run did not record it.",
      sourceColumns: ["ConversationId"],
      nullIsValue: true,
    },
    {
      name: "CostUsd",
      type: "Nullable(Float64)",
      unit: "USD",
      description:
        "What the run cost, in US dollars. Null when it cost nothing billable or the run did not record it.",
      sourceColumns: ["CostUsd"],
    },
  ],
};

/** Simulations: one row per scenario run. */
const SIMULATIONS: UngatedViewDefinition = {
  name: "simulations",
  sourceTable: "simulation_runs",
  description: "One row per simulation run, with its verdict and criteria.",
  grain: "one row per (TenantId, ScenarioRunId), latest version only",
  joinKeys: ["TenantId", "ScenarioRunId"],
  timeColumn: "StartedAt",
  freshness: PROJECTION_FRESHNESS,
  // A newer version may carry an earlier StartedAt, so the floor is keyed: it keeps every version
  // of a key with any version from the bound (analytics ADR-006, amendment 2026-12-11).
  dedup: {
    keyColumns: ["TenantId", "ScenarioRunId"],
    versionColumn: "UpdatedAt",
    strategy: "latest-in-order",
    tieBreakColumns: ["Version"],
    floorColumn: "StartedAt",
    floorKind: "keyed",
    floorFlag: "release_lwql_keyed_floor_more_views",
    historyExemption: LWQL_KEYED_FLOOR_DEBT,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the run belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "ScenarioRunId",
      type: "String",
      description: "Simulation run identifier.",
      sourceColumns: ["ScenarioRunId"],
    },
    {
      name: "ScenarioId",
      type: "String",
      description: "Scenario the run exercised.",
      sourceColumns: ["ScenarioId"],
    },
    {
      name: "BatchRunId",
      type: "String",
      description: "Batch the run belonged to.",
      sourceColumns: ["BatchRunId"],
    },
    {
      name: "ScenarioSetId",
      type: "String",
      description: "Set the scenario belongs to.",
      sourceColumns: ["ScenarioSetId"],
    },
    {
      name: "Status",
      type: "String",
      description: "Terminal state of the run.",
      sourceColumns: ["Status"],
    },
    {
      name: "Name",
      type: "Nullable(String)",
      description: "Display name of the scenario.",
      sourceColumns: ["Name"],
    },
    {
      name: "Verdict",
      type: "Nullable(String)",
      description: "The judge's verdict on the run.",
      sourceColumns: ["Verdict"],
    },
    {
      name: "MetCriteria",
      type: "Array(String)",
      description: "Criteria the run satisfied.",
      sourceColumns: ["MetCriteria"],
    },
    {
      name: "UnmetCriteria",
      type: "Array(String)",
      description: "Criteria the run failed.",
      sourceColumns: ["UnmetCriteria"],
    },
    {
      name: "InconclusiveCriteria",
      type: "Array(String)",
      description: "Criteria the judge could not decide; each is also in UnmetCriteria.",
      sourceColumns: ["InconclusiveCriteria"],
    },
    {
      name: "TraceIds",
      type: "Array(String)",
      description: "Traces recorded while the run executed.",
      sourceColumns: ["TraceIds"],
    },
    {
      name: "DurationMs",
      type: "Nullable(UInt64)",
      unit: "ms",
      description: "How long the run took, in milliseconds.",
      sourceColumns: ["DurationMs"],
    },
    {
      name: "StartedAt",
      type: "DateTime64(3)",
      description: "When the run started. Filter on this to prune partitions.",
      sourceColumns: ["StartedAt"],
    },
    {
      name: "FinishedAt",
      type: "Nullable(DateTime64(3))",
      description: "When the run finished.",
      sourceColumns: ["FinishedAt"],
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the run was written.",
      sourceColumns: ["UpdatedAt"],
    },
    {
      name: "ArchivedAt",
      type: "Nullable(DateTime64(3))",
      description: "When the run was archived, null while it is live.",
      sourceColumns: ["ArchivedAt"],
      nullIsValue: true,
    },
    {
      name: "MessageContents",
      type: "Array(String)",
      description: "What was said in the simulated conversation, in message order.",
      sourceColumns: ["Messages.Content"],
      expression: (source) => source("Messages.Content"),
    },
    {
      name: "MessageRoles",
      type: "Array(String)",
      description:
        "Role of each message in the simulated conversation, in the same order as MessageContents.",
      sourceColumns: ["Messages.Role"],
      expression: (source) => source("Messages.Role"),
    },
    {
      name: "Reasoning",
      type: "Nullable(String)",
      description: "The judge's reasoning about the conversation.",
      sourceColumns: ["Reasoning"],
    },
  ],
};

/**
 * Trace metrics: one row per trace, the analytics projection of the same fold.
 * storage anchor written once and frozen (migration 00061, ADR-071). Where they
 */
const TRACE_METRICS: UngatedViewDefinition = {
  name: "trace_metrics",
  sourceTable: "trace_analytics",
  description:
    "One row per trace, time-sorted, carrying its metrics and the user, conversation, customer and origin dimensions. Count traces with uniqExact(TraceId).",
  grain:
    "one row per (TenantId, OccurredAt, TraceId), latest version only; one row per trace wherever OccurredAt held still",
  // No `grainColumns`: `FINAL` merges on the sort key and nothing narrower, so declaring
  // `(TenantId, TraceId)` would publish a grain the engine cannot deliver — a pre-freeze row
  // whose anchor moved carries two `OccurredAt`s and comes back as two rows (see the doc
  // above). The join below is still the right one; the fanout diagnostic honestly reporting
  // `OccurredAt` unmatched is the price of not overstating the grain.
  joinKeys: ["TenantId", "TraceId"],
  timeColumn: "OccurredAt",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    keyColumns: ["TenantId", "OccurredAt", "TraceId"],
    versionColumn: "UpdatedAt",
    strategy: "latest-in-order",
    tieBreakColumns: ["Version"],
    // In the key: a floor keeps or drops a key's versions together (analytics ADR-006).
    floorColumn: "OccurredAt",
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the trace belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace identifier, unique within the project.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "OccurredAt",
      type: "DateTime64(3)",
      description: "When the trace was first observed. Filter on this to prune partitions.",
      sourceColumns: ["OccurredAt"],
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the row was written.",
      sourceColumns: ["UpdatedAt"],
    },
    {
      name: "TraceName",
      type: "String",
      description: "Display name of the trace, empty when none was recorded.",
      sourceColumns: ["TraceName"],
    },
    {
      name: "TopicId",
      type: "Nullable(String)",
      description: "Topic the trace was clustered into.",
      sourceColumns: ["TopicId"],
    },
    {
      name: "SubTopicId",
      type: "Nullable(String)",
      description: "Sub-topic the trace was clustered into.",
      sourceColumns: ["SubTopicId"],
    },
    // The three identifiers below name the *customer's* end user, thread and account, not a
    // LangWatch colleague — they are the dimensions the product groups by, hoisted out of the
    // attribute map onto typed columns.
    {
      name: "UserId",
      type: "Nullable(String)",
      description: "End user the trace was recorded for, as the SDK reported.",
      sourceColumns: ["UserId"],
    },
    {
      name: "ConversationId",
      type: "Nullable(String)",
      description: "Conversation or thread the trace belongs to.",
      sourceColumns: ["ConversationId"],
    },
    {
      name: "CustomerId",
      type: "Nullable(String)",
      description: "Customer account the trace was recorded for.",
      sourceColumns: ["CustomerId"],
    },
    {
      name: "Origin",
      type: "String",
      description: "Which product surface produced the trace.",
      sourceColumns: ["Origin"],
    },
    {
      name: "Source",
      type: "String",
      description:
        "The source the trace counts under: its Origin when LangWatch lists it, application when the origin is missing or empty, other for any origin LangWatch does not list. Filter it with {dashboard_context_sources:Array(String)}.",
      sourceColumns: ["Origin"],
      expression: (source) => sourceOfOrigin(source("Origin")),
    },
    {
      name: "Models",
      type: "Array(String)",
      description: "Every model used anywhere in the trace.",
      sourceColumns: ["Models"],
    },
    {
      name: "Labels",
      type: "Array(String)",
      description: "Labels the SDK attached to the trace.",
      sourceColumns: ["Labels"],
    },
    {
      name: "TotalCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Billed cost of the trace, in USD.",
      sourceColumns: ["TotalCost"],
    },
    {
      name: "NonBilledCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Cost of the trace that is not billed, in USD.",
      sourceColumns: ["NonBilledCost"],
    },
    {
      name: "UnpricedSpanCount",
      type: "UInt32",
      description:
        "Spans whose model has no price, so their cost is unknown rather than zero. 0 on traces stored before this was recorded.",
      sourceColumns: ["UnpricedSpanCount"],
    },
    {
      name: "UnpricedModels",
      type: "Array(LowCardinality(String))",
      description:
        "The models of those unpriced spans, sorted. Empty on traces stored before this was recorded.",
      sourceColumns: ["UnpricedModels"],
    },
    {
      name: "TotalDurationMs",
      type: "Int64",
      unit: "ms",
      description: "Wall-clock duration of the whole trace, in milliseconds.",
      sourceColumns: ["TotalDurationMs"],
    },
    {
      name: "TimeToFirstTokenMs",
      type: "Nullable(UInt32)",
      unit: "ms",
      description: "Milliseconds until the first generated token.",
      sourceColumns: ["TimeToFirstTokenMs"],
    },
    {
      name: "TokensPerSecond",
      type: "Nullable(UInt32)",
      unit: "tokens/s",
      description: "Generation throughput over the trace.",
      sourceColumns: ["TokensPerSecond"],
    },
    {
      name: "PromptTokens",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Prompt tokens across the trace.",
      sourceColumns: ["PromptTokens"],
    },
    {
      name: "CompletionTokens",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Completion tokens across the trace.",
      sourceColumns: ["CompletionTokens"],
    },
    {
      name: "CacheReadTokens",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Tokens served from the provider's prompt cache.",
      sourceColumns: ["CacheReadTokens"],
    },
    {
      name: "CacheWriteTokens",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Tokens written into the provider's prompt cache.",
      sourceColumns: ["CacheWriteTokens"],
    },
    {
      name: "ReasoningTokens",
      type: "Nullable(UInt32)",
      unit: "tokens",
      description: "Tokens the model spent reasoning.",
      sourceColumns: ["ReasoningTokens"],
    },
    {
      name: "HasError",
      type: "Bool",
      description: "Whether any span of the trace ended in an error status.",
      sourceColumns: ["HasError"],
    },
    // The metadata keys the stock widgets read, copied out of `Attributes` by ClickHouse (goose
    // 00126, tasks#1117), so a widget reads them without the map.
    {
      name: "MetadataOutputAction",
      type: "String",
      description:
        "What the user did with the output, such as accepted or edited, from the trace's metadata.output_action. Empty when the trace sent none.",
      sourceColumns: ["MetadataOutputAction"],
    },
    {
      name: "MetadataOutcome",
      type: "String",
      description:
        "How the conversation ended, such as resolved or handover, from the trace's metadata.outcome. Empty when the trace sent none.",
      sourceColumns: ["MetadataOutcome"],
    },
    {
      name: "MetadataSentToReview",
      type: "String",
      description:
        "Whether the output went to a person for review, as the text 'true' or 'false', from the trace's metadata.sent_to_review. Empty when the trace sent none.",
      sourceColumns: ["MetadataSentToReview"],
    },
    {
      name: "MetadataDocumentType",
      type: "String",
      description:
        "The kind of document the trace handled, from the trace's metadata.document_type. Empty when the trace sent none.",
      sourceColumns: ["MetadataDocumentType"],
    },
    {
      name: "MetadataFlow",
      type: "String",
      description:
        "The flow of the application that ran the trace, from the trace's metadata.flow. Empty when the trace sent none.",
      sourceColumns: ["MetadataFlow"],
    },
    {
      name: "MetadataLanguage",
      type: "String",
      description:
        "The language of the conversation, from the trace's metadata.language. Empty when the trace sent none.",
      sourceColumns: ["MetadataLanguage"],
    },
    {
      name: "MetadataSegment",
      type: "String",
      description:
        "The customer segment the trace counts under, from the trace's metadata.segment. Empty when the trace sent none.",
      sourceColumns: ["MetadataSegment"],
    },
    {
      name: "MetadataTeam",
      type: "String",
      description:
        "The team the trace counts under, from the trace's metadata.team. Empty when the trace sent none.",
      sourceColumns: ["MetadataTeam"],
    },
    {
      name: "MetadataTopic",
      type: "String",
      description:
        "The topic the application gave the trace, from the trace's metadata.topic. Empty when the trace sent none.",
      sourceColumns: ["MetadataTopic"],
    },
    // Three more keys the stock widgets read (goose 00128), so no stock widget opens a map.
    {
      name: "MetadataOutcomeReason",
      type: "String",
      description:
        "Why the conversation ended as it did, from the trace's metadata.outcome_reason. Empty when the trace sent none.",
      sourceColumns: ["MetadataOutcomeReason"],
    },
    {
      name: "MetadataPromptVersion",
      type: "String",
      description:
        "The prompt or configuration version the application names, from the trace's metadata.prompt_version. Empty when the trace sent none.",
      sourceColumns: ["MetadataPromptVersion"],
    },
    {
      name: "MetadataEnvironment",
      type: "String",
      description:
        "The environment the application ran in, from the trace's metadata.environment, else metadata.env. Empty when the trace sent neither.",
      sourceColumns: ["MetadataEnvironment"],
    },
    // Folded (goose 00133) so att-change reads it here, never the unfloored `traces` (ADR-006).
    {
      name: "LastUsedPromptVersionId",
      type: "String",
      description:
        "Version of the last managed prompt the trace used, by the rule traces.LastUsedPromptVersionId follows; the two can differ for a trace whose prompt span arrived late. Empty when the trace used none, or was last folded before this column existed.",
      sourceColumns: ["LastUsedPromptVersionId"],
    },
    // Folded (goose 00135) so the Release check reads releases with no map (ADR-004).
    {
      name: "AppVersion",
      type: "String",
      description:
        "The application version the trace ran on: the resource attribute service.version, else metadata.version, else metadata.app_version. Empty when the trace sent none, or was last folded before this column existed.",
      sourceColumns: ["AppVersion"],
    },
    // `HasAnnotation`, `EarliestSpanStartMs` and `Attributes` are withheld: the first would answer
    // "annotated?" two ways against the authoritative `annotations` table, the second is fold
    // working state (migration 00061) not a trace fact, and the third's silent trim can't tell a
    // caller absent from evicted -- re-add once the trim marks what it dropped.
  ],
};

/**
 * Trace metrics per minute: the pre-aggregated fast path. The source rollup breaks each minute
 * down by (Model, SpanType); this view groups that breakdown away, because half its measures
 * are trace facts (TraceCount, ErrorCount, DurationSum) that a per-model split would misstate.
 */
const TRACE_METRICS_BY_MINUTE: UngatedViewDefinition = {
  name: "trace_metrics_by_minute",
  sourceTable: "trace_analytics_rollup",
  description:
    "Trace and span metrics summed per minute. Every measure is a sum: divide by TraceCount for a per-trace average.",
  grain: "one row per (TenantId, BucketStart), every measure summed",
  grainColumns: ["TenantId", "BucketStart"],
  // The grain itself: the source's (Model, SpanType) breakdown is grouped away
  // in the view, so a minute join meets exactly one row. The per-model
  // breakdown lives in `model_usage_by_minute`.
  joinKeys: ["TenantId", "BucketStart"],
  timeColumn: "BucketStart",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    // The source's whole `ORDER BY` — the key the `AggregatingMergeTree`
    // merges on — which is wider than the published grain, so the view is
    // rendered as a `GROUP BY` over the grain rather than with `FINAL`.
    keyColumns: ["TenantId", "BucketStart", "Model", "SpanType"],
    aggregating: true,
    historyExemption: AGGREGATING_ROLLUP_EXEMPTION,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the bucket belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "BucketStart",
      type: "DateTime64(3)",
      description: "Start of the minute the measures cover. Filter on this to prune partitions.",
      sourceColumns: ["BucketStart"],
    },
    {
      name: "SpanCount",
      type: "UInt64",
      description: "Spans recorded in the bucket.",
      sourceColumns: ["SpanCount"],
      summed: true,
    },
    {
      name: "TraceCount",
      type: "UInt64",
      description:
        "Traces started in the bucket. Counts a trace once its root span arrives, so a trace with no root span contributes measures and no count.",
      sourceColumns: ["TraceCount"],
      summed: true,
    },
    {
      name: "ErrorCount",
      type: "UInt64",
      description: "Traces in the bucket whose root span ended in an error status.",
      sourceColumns: ["ErrorCount"],
      summed: true,
    },
    {
      name: "CostSum",
      type: "Float64",
      unit: "USD",
      description: "Total cost of the bucket's spans, in USD.",
      sourceColumns: ["CostSum"],
      summed: true,
    },
    {
      name: "NonBilledCostSum",
      type: "Float64",
      unit: "USD",
      description:
        "Cost of the bucket's spans that is not billed, in USD. Billed cost is the difference from CostSum.",
      sourceColumns: ["NonBilledCostSum"],
      summed: true,
    },
    {
      name: "DurationSum",
      type: "Int64",
      unit: "ms",
      description: "Total wall-clock duration of the bucket's traces, in milliseconds.",
      sourceColumns: ["DurationSum"],
      summed: true,
    },
    {
      name: "PromptTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Prompt tokens across the bucket's spans.",
      sourceColumns: ["PromptTokensSum"],
      summed: true,
    },
    {
      name: "CompletionTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Completion tokens across the bucket's spans.",
      sourceColumns: ["CompletionTokensSum"],
      summed: true,
    },
    {
      name: "CacheReadTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens served from the provider's prompt cache across the bucket's spans.",
      sourceColumns: ["CacheReadTokensSum"],
      summed: true,
    },
    {
      name: "CacheWriteTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens written into the provider's prompt cache across the bucket's spans.",
      sourceColumns: ["CacheWriteTokensSum"],
      summed: true,
    },
    {
      name: "ReasoningTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Reasoning tokens across the bucket's spans.",
      sourceColumns: ["ReasoningTokensSum"],
      summed: true,
    },
  ],
};

/**
 * Model usage per minute: the (Model, SpanType) breakdown of the trace rollup. Span facts only.
 */
const MODEL_USAGE_BY_MINUTE: UngatedViewDefinition = {
  name: "model_usage_by_minute",
  sourceTable: "trace_analytics_rollup",
  description:
    "Span metrics summed per minute, per model and span type: span counts, costs and tokens.",
  grain: "one merged row per (TenantId, BucketStart, Model, SpanType), every measure summed",
  // The whole bucket key: every column here is a *sum*, so a join that
  // matches less than the key meets several buckets and multiplies them —
  // a wrong number rather than a repeated row.
  joinKeys: ["TenantId", "BucketStart", "Model", "SpanType"],
  timeColumn: "BucketStart",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    // The source's whole `ORDER BY`, because that is the key the
    // `AggregatingMergeTree` merges on.
    keyColumns: ["TenantId", "BucketStart", "Model", "SpanType"],
    aggregating: true,
    historyExemption: AGGREGATING_ROLLUP_EXEMPTION,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the bucket belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "BucketStart",
      type: "DateTime64(3)",
      description: "Start of the minute the measures cover. Filter on this to prune partitions.",
      sourceColumns: ["BucketStart"],
    },
    {
      name: "Model",
      type: "LowCardinality(String)",
      description: "Model the spans in this bucket used, empty when they recorded none.",
      sourceColumns: ["Model"],
    },
    {
      name: "SpanType",
      type: "LowCardinality(String)",
      description: "Kind of span the bucket covers, empty when the spans recorded none.",
      sourceColumns: ["SpanType"],
    },
    {
      name: "SpanCount",
      type: "UInt64",
      description: "Spans recorded in the bucket.",
      sourceColumns: ["SpanCount"],
      summed: true,
    },
    {
      name: "CostSum",
      type: "Float64",
      unit: "USD",
      description: "Total cost of the bucket's spans, in USD.",
      sourceColumns: ["CostSum"],
      summed: true,
    },
    {
      name: "NonBilledCostSum",
      type: "Float64",
      unit: "USD",
      description:
        "Cost of the bucket's spans that is not billed, in USD. Billed cost is the difference from CostSum.",
      sourceColumns: ["NonBilledCostSum"],
      summed: true,
    },
    {
      name: "PromptTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Prompt tokens across the bucket's spans.",
      sourceColumns: ["PromptTokensSum"],
      summed: true,
    },
    {
      name: "CompletionTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Completion tokens across the bucket's spans.",
      sourceColumns: ["CompletionTokensSum"],
      summed: true,
    },
    {
      name: "CacheReadTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens served from the provider's prompt cache across the bucket's spans.",
      sourceColumns: ["CacheReadTokensSum"],
      summed: true,
    },
    {
      name: "CacheWriteTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens written into the provider's prompt cache across the bucket's spans.",
      sourceColumns: ["CacheWriteTokensSum"],
      summed: true,
    },
    {
      name: "ReasoningTokensSum",
      type: "UInt64",
      unit: "tokens",
      description: "Reasoning tokens across the bucket's spans.",
      sourceColumns: ["ReasoningTokensSum"],
      summed: true,
    },
  ],
};

/**
 * Evaluation metrics: one row per evaluation, the analytics projection. The one entry in the
 * catalog that does not take the shipped dedup strategy.
 */
const EVALUATION_METRICS: UngatedViewDefinition = {
  name: "evaluation_metrics",
  sourceTable: "evaluation_analytics",
  description:
    "One row per evaluation, its latest state, time-sorted, carrying its outcome, cost and the trace dimensions it inherited.",
  grain: "one row per (TenantId, EvaluationId), latest version only",
  grainColumns: ["TenantId", "EvaluationId"],
  joinKeys: ["TenantId", "TraceId"],
  timeColumn: "OccurredAt",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    strategy: "in-tuple",
    keyColumns: ["TenantId", "OccurredAt", "EvaluationId"],
    versionColumn: "UpdatedAt",
    // The fold writes OccurredAt as the running max of its events' times.
    floorColumn: "OccurredAt",
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the evaluation belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "EvaluationId",
      type: "String",
      description: "Evaluation run identifier.",
      sourceColumns: ["EvaluationId"],
    },
    {
      name: "OccurredAt",
      type: "DateTime64(3)",
      description:
        "When the evaluation reached its latest state. Filter on this to prune partitions.",
      sourceColumns: ["OccurredAt"],
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the row was written.",
      sourceColumns: ["UpdatedAt"],
    },
    {
      name: "TraceId",
      type: "Nullable(String)",
      description: "Trace the evaluation ran against, when it ran against one.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "EvaluatorType",
      type: "LowCardinality(String)",
      description: "Kind of evaluator.",
      sourceColumns: ["EvaluatorType"],
    },
    {
      name: "EvaluatorName",
      type: "Nullable(String)",
      description: "Display name of the evaluator.",
      sourceColumns: ["EvaluatorName"],
    },
    {
      name: "Status",
      type: "LowCardinality(String)",
      description: "Terminal state of the run: processed, skipped, or error.",
      sourceColumns: ["Status"],
    },
    {
      name: "IsGuardrail",
      type: "Bool",
      description: "Whether the evaluator ran as a guardrail.",
      sourceColumns: ["IsGuardrail"],
    },
    {
      name: "Passed",
      type: "Nullable(Bool)",
      description: "Pass/fail outcome, when the evaluator produced one.",
      sourceColumns: ["Passed"],
    },
    {
      name: "Score",
      type: "Nullable(Float64)",
      description: "Numeric score, when the evaluator produced one.",
      sourceColumns: ["Score"],
    },
    {
      name: "Label",
      type: "Nullable(String)",
      description: "Categorical outcome, when the evaluator produced one.",
      sourceColumns: ["Label"],
    },
    {
      name: "Model",
      type: "Nullable(String)",
      description: "Model the evaluator itself used, not the model under evaluation.",
      sourceColumns: ["Model"],
    },
    // Lifted off the evaluated trace's own row, so they carry the meaning they
    // carry on `trace_metrics` — and, for the same reason set out there, no
    // gate in the visibility policy applies to them.
    {
      name: "UserId",
      type: "Nullable(String)",
      description: "End user of the trace the evaluation ran against.",
      sourceColumns: ["UserId"],
    },
    {
      name: "ConversationId",
      type: "Nullable(String)",
      description: "Conversation the trace the evaluation ran against belongs to.",
      sourceColumns: ["ConversationId"],
    },
    {
      name: "CustomerId",
      type: "Nullable(String)",
      description: "Customer account the evaluated trace was recorded for.",
      sourceColumns: ["CustomerId"],
    },
    {
      name: "Origin",
      type: "Nullable(String)",
      description: "Which product surface produced the evaluated trace.",
      sourceColumns: ["Origin"],
    },
    {
      name: "Source",
      type: "String",
      description:
        "The source the evaluated trace counts under: its Origin when LangWatch lists it, application when the origin is missing or empty, other for any origin LangWatch does not list.",
      sourceColumns: ["Origin"],
      expression: (source) => sourceOfOrigin(source("Origin")),
    },
    {
      name: "DurationMs",
      type: "Int64",
      unit: "ms",
      description:
        "How long the evaluation took, in milliseconds. Zero when it was reported atomically.",
      sourceColumns: ["DurationMs"],
    },
    {
      name: "TotalCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Billed cost of running the evaluator, in USD.",
      sourceColumns: ["TotalCost"],
    },
    {
      name: "NonBilledCost",
      type: "Nullable(Float64)",
      unit: "USD",
      description: "Cost of running the evaluator that is not billed, in USD.",
      sourceColumns: ["NonBilledCost"],
    },
    // The evaluator's payload and its explanation (`Inputs`, `Details`,
    // `Error`, `ErrorDetails`) are not on this table at all — the analytics
    // fold never writes them. `evaluations` is where a caller permitted to see
    // captured input reads them.
    {
      name: "Attributes",
      type: "Map(String, String)",
      description: "Evaluation-level attributes, with every captured-content key removed.",
      sourceColumns: ["Attributes"],
      expression: (source) => contentFilteredMapSql(source("Attributes")),
    },
  ],
};

/** Evaluation metrics per minute: the pre-aggregated fast path. */
const EVALUATION_METRICS_BY_MINUTE: UngatedViewDefinition = {
  name: "evaluation_metrics_by_minute",
  sourceTable: "evaluation_analytics_rollup",
  description:
    "Evaluation outcomes summed per minute, per evaluator type and terminal status. Every measure is a sum: pass rate is PassCount over PassCount plus FailCount.",
  grain: "one merged row per (TenantId, BucketStart, EvaluatorType, Status), every measure summed",
  // The whole bucket key: every column here is a *sum*, so a join that
  // matches less than the key meets several buckets and multiplies them —
  // a wrong number rather than a repeated row.
  joinKeys: ["TenantId", "BucketStart", "EvaluatorType", "Status"],
  timeColumn: "BucketStart",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    keyColumns: ["TenantId", "BucketStart", "EvaluatorType", "Status"],
    aggregating: true,
    historyExemption: AGGREGATING_ROLLUP_EXEMPTION,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the bucket belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "BucketStart",
      type: "DateTime64(3)",
      description: "Start of the minute the measures cover. Filter on this to prune partitions.",
      sourceColumns: ["BucketStart"],
    },
    {
      name: "EvaluatorType",
      type: "LowCardinality(String)",
      description: "Kind of evaluator the bucket covers.",
      sourceColumns: ["EvaluatorType"],
    },
    {
      name: "Status",
      type: "LowCardinality(String)",
      description: "Terminal state the bucket covers: processed, skipped, or error.",
      sourceColumns: ["Status"],
    },
    {
      name: "EvalCount",
      type: "UInt64",
      description: "Evaluations that finished in the bucket.",
      sourceColumns: ["EvalCount"],
      summed: true,
    },
    {
      name: "PassCount",
      type: "UInt64",
      description:
        "Evaluations in the bucket the evaluator passed. Zero for evaluators that emit only a score.",
      sourceColumns: ["PassCount"],
      summed: true,
    },
    {
      name: "FailCount",
      type: "UInt64",
      description:
        "Evaluations in the bucket the evaluator failed. Zero for evaluators that emit only a score.",
      sourceColumns: ["FailCount"],
      summed: true,
    },
    {
      name: "ErrorCount",
      type: "UInt64",
      description: "Evaluations in the bucket that ended in an error.",
      sourceColumns: ["ErrorCount"],
      summed: true,
    },
    {
      name: "SkippedCount",
      type: "UInt64",
      description: "Evaluations in the bucket that were skipped.",
      sourceColumns: ["SkippedCount"],
      summed: true,
    },
    {
      name: "ScoreSum",
      type: "Float64",
      description: "Scores added up across the bucket. Divide by ScoreCount for the average score.",
      sourceColumns: ["ScoreSum"],
      summed: true,
    },
    {
      name: "ScoreCount",
      type: "UInt64",
      description:
        "Evaluations in the bucket that emitted a numeric score, the denominator for ScoreSum.",
      sourceColumns: ["ScoreCount"],
      summed: true,
    },
    {
      name: "DurationSum",
      type: "Int64",
      unit: "ms",
      description: "Total wall-clock duration of the bucket's evaluations, in milliseconds.",
      sourceColumns: ["DurationSum"],
      summed: true,
    },
    {
      name: "CostSum",
      type: "Float64",
      unit: "USD",
      description: "Total cost of the bucket's evaluations, in USD.",
      sourceColumns: ["CostSum"],
      summed: true,
    },
    {
      name: "NonBilledCostSum",
      type: "Float64",
      unit: "USD",
      description:
        "Cost of the bucket's evaluations that is not billed, in USD. Billed cost is the difference from CostSum.",
      sourceColumns: ["NonBilledCostSum"],
      summed: true,
    },
  ],
};

type UngatedColumn = UngatedViewDefinition["columns"][number];

/** The columns both views over `trace_evaluation_analytics` expose, one definition each. */
const TRACE_EVALUATION_COLUMNS = {
  TenantId: {
    name: "TenantId",
    type: "String",
    description: "Project the evaluation belongs to.",
    sourceColumns: ["TenantId"],
  },
  TraceId: {
    name: "TraceId",
    type: "String",
    description: "Trace the evaluation ran against.",
    sourceColumns: ["TraceId"],
  },
  OccurredAt: {
    name: "OccurredAt",
    type: "DateTime64(3)",
    description:
      "When the evaluation reached its latest state. Filter on this to prune partitions.",
    sourceColumns: ["OccurredAt"],
  },
  TraceOccurredAt: {
    name: "TraceOccurredAt",
    type: "DateTime64(3)",
    description:
      "When the evaluated trace was first observed, as trace_metrics.OccurredAt has it. Filter on this to keep the traces of a period.",
    sourceColumns: ["TraceOccurredAt"],
  },
  EvaluatorName: {
    name: "EvaluatorName",
    type: "Nullable(String)",
    description: "Display name of the evaluator.",
    sourceColumns: ["EvaluatorName"],
  },
  IsGuardrail: {
    name: "IsGuardrail",
    type: "Bool",
    description: "Whether the evaluator ran as a guardrail.",
    sourceColumns: ["IsGuardrail"],
  },
  Passed: {
    name: "Passed",
    type: "Nullable(Bool)",
    description: "Pass/fail outcome, when the evaluator produced one.",
    sourceColumns: ["Passed"],
  },
  Source: {
    name: "Source",
    type: "String",
    description:
      "The source the evaluation counts under, as evaluation_metrics.Source has it: its Origin when LangWatch lists it, application when the origin is missing or empty, other for any origin LangWatch does not list.",
    sourceColumns: ["Origin"],
    expression: (source) => sourceOfOrigin(source("Origin")),
  },
  TraceSource: {
    name: "TraceSource",
    type: "String",
    description:
      "The source the evaluated trace counts under, as trace_metrics.Source has it: its origin when LangWatch lists it, application when the origin is missing or empty, other for any origin LangWatch does not list. Filter it with {dashboard_context_sources:Array(String)}.",
    sourceColumns: ["TraceOrigin"],
    expression: (source) => sourceOfOrigin(source("TraceOrigin")),
  },
} satisfies Record<string, UngatedColumn>;

/**
 * Trace evaluations: one row per evaluation of a trace, written by the trace's fold beside the
 * trace's time and dimensions. Read without FINAL by the settled dedup (analytics ADR-007).
 */
const TRACE_EVALUATION_METRICS: UngatedViewDefinition = {
  name: "trace_evaluation_metrics",
  sourceTable: "trace_evaluation_analytics",
  description:
    "One row per evaluation of a trace, its live outcome, carrying the evaluated trace's time, source and dimensions, so a read by the trace's period needs no join.",
  grain:
    "one row per (TenantId, TraceId, EvaluationId): each revision grouped with its retractions, kept while its signs sum above zero",
  grainColumns: ["TenantId", "TraceId", "EvaluationId"],
  joinKeys: ["TenantId", "TraceId"],
  timeColumn: "OccurredAt",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    strategy: "settled",
    keyColumns: ["TenantId", "OccurredAt", "TraceId", "EvaluationId"],
    versionColumn: "Revision",
    signColumn: "Sign",
    floorColumn: "OccurredAt",
  },
  columns: [
    TRACE_EVALUATION_COLUMNS.TenantId,
    TRACE_EVALUATION_COLUMNS.TraceId,
    {
      name: "EvaluationId",
      type: "String",
      description: "Evaluation run identifier.",
      sourceColumns: ["EvaluationId"],
    },
    TRACE_EVALUATION_COLUMNS.OccurredAt,
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the row was written.",
      sourceColumns: ["UpdatedAt"],
    },
    TRACE_EVALUATION_COLUMNS.TraceOccurredAt,
    TRACE_EVALUATION_COLUMNS.EvaluatorName,
    {
      name: "Status",
      type: "LowCardinality(String)",
      description: "Terminal state of the run: processed, skipped, or error.",
      sourceColumns: ["Status"],
    },
    TRACE_EVALUATION_COLUMNS.IsGuardrail,
    TRACE_EVALUATION_COLUMNS.Passed,
    {
      name: "Label",
      type: "Nullable(String)",
      description: "Categorical outcome, when the evaluator produced one.",
      sourceColumns: ["Label"],
    },
    TRACE_EVALUATION_COLUMNS.Source,
    TRACE_EVALUATION_COLUMNS.TraceSource,
    {
      name: "CustomerId",
      type: "Nullable(String)",
      description: "Customer account the evaluated trace was recorded for.",
      sourceColumns: ["CustomerId"],
    },
    {
      name: "TopicId",
      type: "Nullable(String)",
      description: "Topic the evaluated trace was clustered into.",
      sourceColumns: ["TopicId"],
    },
    {
      name: "Labels",
      type: "Array(String)",
      description: "Labels the SDK attached to the evaluated trace.",
      sourceColumns: ["Labels"],
    },
    {
      name: "MetadataTopic",
      type: "String",
      description:
        "The topic the application gave the trace, from the trace's metadata.topic. Empty when the trace sent none.",
      sourceColumns: ["MetadataTopic"],
    },
    {
      name: "MetadataDocumentType",
      type: "String",
      description:
        "The kind of document the trace handled, from the trace's metadata.document_type. Empty when the trace sent none.",
      sourceColumns: ["MetadataDocumentType"],
    },
    {
      name: "MetadataLanguage",
      type: "String",
      description:
        "The language of the conversation, from the trace's metadata.language. Empty when the trace sent none.",
      sourceColumns: ["MetadataLanguage"],
    },
    {
      name: "MetadataTeam",
      type: "String",
      description:
        "The team the trace counts under, from the trace's metadata.team. Empty when the trace sent none.",
      sourceColumns: ["MetadataTeam"],
    },
    {
      name: "MetadataFlow",
      type: "String",
      description:
        "The flow of the application that ran the trace, from the trace's metadata.flow. Empty when the trace sent none.",
      sourceColumns: ["MetadataFlow"],
    },
    {
      name: "MetadataSegment",
      type: "String",
      description:
        "The customer segment the trace counts under, from the trace's metadata.segment. Empty when the trace sent none.",
      sourceColumns: ["MetadataSegment"],
    },
    {
      name: "MetadataPromptVersion",
      type: "String",
      description:
        "The prompt or configuration version the application names, from the trace's metadata.prompt_version. Empty when the trace sent none.",
      sourceColumns: ["MetadataPromptVersion"],
    },
  ],
};

/** The narrow grain the count widgets read: every dimension they filter or group by. */
const TRACE_EVALUATION_CHECKS_GRAIN = [
  "TenantId",
  "TraceId",
  "OccurredAt",
  "TraceOccurredAt",
  "EvaluatorName",
  "Passed",
  "IsGuardrail",
  "Source",
  "TraceSource",
];

/**
 * Trace evaluation checks: the live evaluations of `trace_evaluation_metrics` counted per narrow
 * grain, so a count widget groups a few columns instead of every column (analytics ADR-007).
 */
const TRACE_EVALUATION_CHECKS: UngatedViewDefinition = {
  name: "trace_evaluation_checks",
  sourceTable: "trace_evaluation_analytics",
  description:
    "Live evaluations of traces counted per trace, evaluator and outcome, carrying the evaluated trace's time and source. Sum Evaluations to count evaluations.",
  grain:
    "one row per (TenantId, TraceId, OccurredAt, TraceOccurredAt, EvaluatorName, Passed, IsGuardrail, Source, TraceSource), Evaluations summed",
  joinKeys: TRACE_EVALUATION_CHECKS_GRAIN,
  timeColumn: "OccurredAt",
  freshness: PROJECTION_FRESHNESS,
  // The grain is the key the view's GROUP BY sums signs over; the source's own key is wider.
  dedup: {
    strategy: "settled",
    keyColumns: TRACE_EVALUATION_CHECKS_GRAIN,
    signColumn: "Sign",
    aggregating: true,
    floorColumn: "OccurredAt",
  },
  columns: [
    TRACE_EVALUATION_COLUMNS.TenantId,
    TRACE_EVALUATION_COLUMNS.TraceId,
    TRACE_EVALUATION_COLUMNS.OccurredAt,
    TRACE_EVALUATION_COLUMNS.TraceOccurredAt,
    TRACE_EVALUATION_COLUMNS.EvaluatorName,
    TRACE_EVALUATION_COLUMNS.Passed,
    TRACE_EVALUATION_COLUMNS.IsGuardrail,
    TRACE_EVALUATION_COLUMNS.Source,
    TRACE_EVALUATION_COLUMNS.TraceSource,
    {
      name: "Evaluations",
      type: "Int64",
      description:
        "Live evaluations in the row. Sum it to count evaluations; a row never holds zero.",
      sourceColumns: ["Sign"],
      aggregate: true,
      expression: (source) => `sum(${source("Sign")})`,
    },
  ],
};

/**
 * Conversations: trace_analytics grouped by ConversationId, keyed by the latest trace. Each
 * measure holds however many versions of a trace it reads, so cost sums are left out; a time
 * bound counts only the traces inside it (analytics ADR-011).
 */
const CONVERSATIONS: UngatedViewDefinition = {
  name: "conversations",
  sourceTable: "trace_analytics",
  description:
    "One row per conversation: the traces sharing a ConversationId, keyed by the latest trace. Traces without a conversation are left out. Under a lower bound on LastTraceAt, only the traces from that bound on count. An upper bound filters the grouped LastTraceAt, so a conversation with a trace after it is left out.",
  grain: "one row per (TenantId, ConversationId), traces without a conversation left out",
  joinKeys: ["TenantId", "ConversationId"],
  timeColumn: "LastTraceAt",
  freshness: PROJECTION_FRESHNESS,
  // NULL and '' both fail `!= ''`, so one predicate leaves out every trace without a conversation.
  where: `${LWQL_SOURCE_ALIAS}.\`ConversationId\` != ''`,
  whereSourceColumns: ["ConversationId"],
  dedup: {
    keyColumns: ["TenantId", "ConversationId"],
    // Grouped like a rollup: the floored twin cuts trace_analytics by OccurredAt before grouping.
    aggregating: true,
    regroups: true,
    versionColumn: "UpdatedAt",
    floorColumn: "LastTraceAt",
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the conversation belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "ConversationId",
      type: "Nullable(String)",
      description: "Conversation or thread identifier, as the SDK reported. Never empty here.",
      sourceColumns: ["ConversationId"],
    },
    {
      name: "TraceId",
      type: "String",
      description:
        "The conversation's latest trace by OccurredAt, a tie going to the larger trace id. A pass keys its rows by it.",
      // OccurredAt is granted through LastTraceAt; a trace-id column reads only trace ids.
      sourceColumns: ["TraceId"],
      aggregate: true,
      expression: (source) =>
        `argMax(${source("TraceId")}, (${source("OccurredAt")}, ${source("TraceId")}))`,
    },
    {
      name: "FirstTraceAt",
      type: "DateTime64(3)",
      description: "When the conversation's first trace was observed.",
      sourceColumns: ["OccurredAt"],
      aggregate: true,
      expression: (source) => `min(${source("OccurredAt")})`,
    },
    {
      name: "LastTraceAt",
      type: "DateTime64(3)",
      description:
        "When the conversation's latest trace was observed. Filter on this to prune partitions.",
      sourceColumns: ["OccurredAt"],
      aggregate: true,
      expression: (source) => `max(${source("OccurredAt")})`,
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When the newest row of any trace in the conversation was written.",
      sourceColumns: ["UpdatedAt"],
      aggregate: true,
      expression: (source) => `max(${source("UpdatedAt")})`,
    },
    {
      name: "TraceCount",
      type: "UInt64",
      description: "Distinct traces in the conversation.",
      sourceColumns: ["TraceId"],
      aggregate: true,
      expression: (source) => `uniqExact(${source("TraceId")})`,
    },
    {
      name: "UserId",
      type: "Nullable(String)",
      description: "End user of the latest trace that names one, as the SDK reported.",
      sourceColumns: ["UserId", "OccurredAt", "TraceId", "UpdatedAt"],
      aggregate: true,
      expression: (source) => latestOfConversation({ source, column: "UserId" }),
    },
    {
      name: "CustomerId",
      type: "Nullable(String)",
      description: "Customer account of the latest trace that names one.",
      sourceColumns: ["CustomerId", "OccurredAt", "TraceId", "UpdatedAt"],
      aggregate: true,
      expression: (source) => latestOfConversation({ source, column: "CustomerId" }),
    },
    {
      name: "Origin",
      type: "String",
      description:
        "Which product surface produced the latest trace. Empty until it is known, which counts as application.",
      sourceColumns: ["Origin", "OccurredAt", "TraceId", "UpdatedAt"],
      aggregate: true,
      expression: (source) => latestOfConversation({ source, column: "Origin" }),
    },
    {
      name: "Models",
      type: "Array(String)",
      description: "Every model used anywhere in the conversation, sorted, each once.",
      sourceColumns: ["Models"],
      aggregate: true,
      expression: (source) => `arraySort(groupUniqArrayArray(${source("Models")}))`,
    },
    {
      name: "Labels",
      type: "Array(String)",
      description:
        "Every label the SDK attached to any trace of the conversation, sorted, each once.",
      sourceColumns: ["Labels"],
      aggregate: true,
      expression: (source) => `arraySort(groupUniqArrayArray(${source("Labels")}))`,
    },
    {
      name: "HasError",
      type: "Bool",
      description: "Whether any span of any trace in the conversation ended in an error status.",
      sourceColumns: ["HasError"],
      aggregate: true,
      expression: (source) => `max(${source("HasError")})`,
    },
  ],
};

/** A column's value on the conversation's newest row that holds one: argMax skips a NULL. */
function latestOfConversation({
  source,
  column,
}: {
  source: (name: string) => string;
  column: string;
}): string {
  const newest = [source("OccurredAt"), source("TraceId"), source("UpdatedAt")].join(", ");
  return `argMax(${source(column)}, (${newest}))`;
}

/**
 * Coding-agent sessions: one row per coding-agent session, the aggregate the fold maintains
 * (ADR-056, migration 00051 and its ALTERs).
 */
const CODING_AGENT_SESSIONS: UngatedViewDefinition = {
  name: "coding_sessions",
  sourceTable: "coding_agent_sessions",
  description:
    "One row per coding-agent session, with its shape, economics, git context and outcome. Deduplicated by session.",
  grain: "one row per (TenantId, SessionId), latest version only",
  grainColumns: ["TenantId", "SessionId"],
  joinKeys: ["TenantId", "SessionId"],
  timeColumn: "StartedAt",
  freshness: PROJECTION_FRESHNESS,
  // StartedAt is the minimum of the session's signals, so a newer version may carry an earlier
  // one (ADR-071), and the dedup groups by the grain, not StartedAt. The floor is keyed: it keeps
  // every version of a session with any version from the bound (analytics ADR-006, 2026-12-11).
  dedup: {
    strategy: "in-tuple",
    keyColumns: ["TenantId", "StartedAt", "SessionId"],
    versionColumn: "UpdatedAt",
    floorColumn: "StartedAt",
    floorKind: "keyed",
    floorFlag: "release_lwql_keyed_floor_more_views",
    historyExemption: LWQL_KEYED_FLOOR_DEBT,
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the session belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "SessionId",
      type: "String",
      description: "The agent's own session id, the aggregate key.",
      sourceColumns: ["SessionId"],
    },
    {
      name: "SessionKeySource",
      type: "LowCardinality(String)",
      description: "Whether the session id came from the agent or was the trace id in its absence.",
      sourceColumns: ["SessionKeySource"],
    },
    {
      name: "StartedAt",
      type: "DateTime64(3)",
      description: "When the session started. Filter on this to prune partitions.",
      sourceColumns: ["StartedAt"],
    },
    {
      name: "Agent",
      type: "LowCardinality(String)",
      description: "Which coding agent produced the session.",
      sourceColumns: ["Agent"],
    },
    {
      name: "AgentVersion",
      type: "LowCardinality(String)",
      description: "Version of the agent that ran the session.",
      sourceColumns: ["AgentVersion"],
    },
    {
      name: "TraceIds",
      type: "Array(String)",
      description: "Every trace that contributed to the session.",
      sourceColumns: ["TraceIds"],
    },
    {
      name: "FinalRequestId",
      type: "String",
      description: "Request id of the last model call, ending the session.",
      sourceColumns: ["FinalRequestId"],
    },
    {
      name: "UserId",
      type: "String",
      description: "User the session ran for.",
      sourceColumns: ["UserId"],
    },
    {
      name: "TerminalType",
      type: "LowCardinality(String)",
      description: "Terminal the session ran in.",
      sourceColumns: ["TerminalType"],
    },
    {
      name: "Entrypoint",
      type: "LowCardinality(String)",
      description: "How the agent was launched.",
      sourceColumns: ["Entrypoint"],
    },
    {
      name: "RepositoryHost",
      type: "LowCardinality(String)",
      description: "Forge the checkout points at, empty when none was reported.",
      sourceColumns: ["RepositoryHost"],
    },
    {
      name: "RepositoryOwner",
      type: "LowCardinality(String)",
      description: "Owner of the repository the session ran against.",
      sourceColumns: ["RepositoryOwner"],
    },
    {
      name: "RepositoryName",
      type: "LowCardinality(String)",
      description: "Name of the repository the session ran against.",
      sourceColumns: ["RepositoryName"],
    },
    {
      name: "GitBranch",
      type: "String",
      description: "Branch the session ended on, empty when none was reported.",
      sourceColumns: ["GitBranch"],
    },
    {
      name: "GitBranches",
      type: "Array(String)",
      description: "Every branch the session drove, in first-seen order.",
      sourceColumns: ["GitBranches"],
    },
    {
      name: "GitWorktree",
      type: "String",
      description: "Working directory the session ran in.",
      sourceColumns: ["GitWorktree"],
    },
    {
      name: "Title",
      type: "String",
      description: "The conversation title generated for the session.",
      sourceColumns: ["Title"],
    },
    {
      name: "TitleSource",
      type: "LowCardinality(String)",
      description: "Which source named the session: prompt, generated or name.",
      sourceColumns: ["TitleSource"],
    },
    {
      name: "ParentSessionId",
      type: "String",
      description: "Session that spawned this one, empty when no lineage was reported.",
      sourceColumns: ["ParentSessionId"],
    },
    {
      name: "IsFork",
      type: "Bool",
      description: "Whether the session forked its parent's context.",
      sourceColumns: ["IsFork"],
    },
    {
      name: "Auxiliary",
      type: "Bool",
      description:
        "Whether the session was a helper thread the agent ran for itself, such as generating a conversation title or a recap. The sessions list omits these.",
      sourceColumns: ["Auxiliary"],
    },
    {
      name: "ModelCalls",
      type: "UInt32",
      description: "Model API calls made in the session.",
      sourceColumns: ["ModelCalls"],
    },
    {
      name: "ToolCalls",
      type: "UInt32",
      description: "Tool calls made in the session.",
      sourceColumns: ["ToolCalls"],
    },
    {
      name: "SubAgents",
      type: "UInt32",
      description: "Sub-agents the session spawned.",
      sourceColumns: ["SubAgents"],
    },
    {
      name: "Prompts",
      type: "UInt32",
      description: "Prompts the user issued in the session.",
      sourceColumns: ["Prompts"],
    },
    {
      name: "PromptChars",
      type: "UInt64",
      description: "Characters of prompt text, measured not carried.",
      sourceColumns: ["PromptChars"],
    },
    {
      name: "ResponseChars",
      type: "UInt64",
      description: "Characters of response text, measured not carried.",
      sourceColumns: ["ResponseChars"],
    },
    {
      name: "ToolCounts",
      type: "Map(String, UInt32)",
      description: "Calls per tool.",
      sourceColumns: ["ToolCounts"],
      expression: (source) =>
        plainKeyedMapSql({
          mapSql: contentFilteredMapSql(source("ToolCounts")),
          valueType: "UInt32",
        }),
    },
    {
      name: "ToolDurationMs",
      type: "Map(String, UInt64)",
      unit: "ms",
      description: "Milliseconds spent per tool.",
      sourceColumns: ["ToolDurationMs"],
      expression: (source) =>
        plainKeyedMapSql({
          mapSql: contentFilteredMapSql(source("ToolDurationMs")),
          valueType: "UInt64",
        }),
    },
    {
      name: "FilesTouched",
      type: "Array(String)",
      description: "Files the session read or wrote.",
      sourceColumns: ["FilesTouched"],
    },
    {
      name: "Skills",
      type: "Array(LowCardinality(String))",
      description: "Skills the session invoked.",
      sourceColumns: ["Skills"],
    },
    {
      name: "SubAgentTypes",
      type: "Array(LowCardinality(String))",
      description: "Types of sub-agent the session spawned.",
      sourceColumns: ["SubAgentTypes"],
    },
    {
      name: "SlashCommands",
      type: "Array(LowCardinality(String))",
      description: "Slash commands the session ran.",
      sourceColumns: ["SlashCommands"],
    },
    {
      name: "Models",
      type: "Array(LowCardinality(String))",
      description: "Models the session used.",
      sourceColumns: ["Models"],
    },
    {
      name: "McpServers",
      type: "Array(LowCardinality(String))",
      description: "MCP servers the session reached.",
      sourceColumns: ["McpServers"],
    },
    {
      name: "McpTools",
      type: "Array(LowCardinality(String))",
      description: "MCP tools the session called.",
      sourceColumns: ["McpTools"],
    },
    {
      name: "InputTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Input tokens across the session.",
      sourceColumns: ["InputTokens"],
    },
    {
      name: "OutputTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Output tokens across the session.",
      sourceColumns: ["OutputTokens"],
    },
    {
      name: "CacheReadTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens served from the provider's prompt cache.",
      sourceColumns: ["CacheReadTokens"],
    },
    {
      name: "CacheCreationTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens written into the provider's prompt cache.",
      sourceColumns: ["CacheCreationTokens"],
    },
    {
      name: "CostUsd",
      type: "Float64",
      unit: "USD",
      description: "Computed cost of the session, in USD.",
      sourceColumns: ["CostUsd"],
    },
    {
      name: "AgentReportedCostUsd",
      type: "Float64",
      unit: "USD",
      description: "Cost the agent reported for itself, in USD.",
      sourceColumns: ["AgentReportedCostUsd"],
    },
    {
      name: "ModelCallMs",
      type: "UInt64",
      unit: "ms",
      description: "Milliseconds spent in model calls.",
      sourceColumns: ["ModelCallMs"],
    },
    {
      name: "ToolMs",
      type: "UInt64",
      unit: "ms",
      description: "Milliseconds spent running tools.",
      sourceColumns: ["ToolMs"],
    },
    {
      name: "TtftMsTotal",
      type: "UInt64",
      unit: "ms",
      description: "Summed milliseconds to first token, the numerator for a mean.",
      sourceColumns: ["TtftMsTotal"],
    },
    {
      name: "TtftSamples",
      type: "UInt32",
      description: "Calls that recorded a time to first token, the denominator.",
      sourceColumns: ["TtftSamples"],
    },
    {
      name: "BlockedOnUserMs",
      type: "UInt64",
      unit: "ms",
      description: "Milliseconds the agent waited for a human to approve a tool.",
      sourceColumns: ["BlockedOnUserMs"],
    },
    {
      name: "ActiveTimeUserSec",
      type: "UInt64",
      description: "Seconds of active user time in the session.",
      sourceColumns: ["ActiveTimeUserSec"],
    },
    {
      name: "ActiveTimeCliSec",
      type: "UInt64",
      description: "Seconds of active CLI time in the session.",
      sourceColumns: ["ActiveTimeCliSec"],
    },
    {
      name: "ToolResultBytes",
      type: "UInt64",
      description: "Bytes of tool output fed back into the context.",
      sourceColumns: ["ToolResultBytes"],
    },
    {
      name: "ToolInputBytes",
      type: "UInt64",
      description: "Bytes of tool input the session sent.",
      sourceColumns: ["ToolInputBytes"],
    },
    {
      name: "Compactions",
      type: "UInt32",
      description: "Times the session's context was compacted.",
      sourceColumns: ["Compactions"],
    },
    {
      name: "CompactionTriggers",
      type: "Map(String, UInt32)",
      description: "Compactions by trigger kind.",
      sourceColumns: ["CompactionTriggers"],
      expression: (source) =>
        plainKeyedMapSql({
          mapSql: contentFilteredMapSql(source("CompactionTriggers")),
          valueType: "UInt32",
        }),
    },
    {
      name: "CompactionTokensBefore",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens in context before compaction.",
      sourceColumns: ["CompactionTokensBefore"],
    },
    {
      name: "CompactionTokensAfter",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens in context after compaction.",
      sourceColumns: ["CompactionTokensAfter"],
    },
    {
      name: "PeakContextTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Largest single call's context, at its worst.",
      sourceColumns: ["PeakContextTokens"],
    },
    {
      name: "CacheRebuildCount",
      type: "UInt32",
      description: "Calls that re-created most of the context instead of reading cache.",
      sourceColumns: ["CacheRebuildCount"],
    },
    {
      name: "LargestCacheRebuildTokens",
      type: "UInt64",
      unit: "tokens",
      description: "The single worst cache rebuild's tokens.",
      sourceColumns: ["LargestCacheRebuildTokens"],
    },
    {
      name: "FailedTools",
      type: "UInt32",
      description: "Tool calls that failed.",
      sourceColumns: ["FailedTools"],
    },
    {
      name: "ErrorTypes",
      type: "Map(String, UInt32)",
      description: "Failures by error class.",
      sourceColumns: ["ErrorTypes"],
      expression: (source) =>
        plainKeyedMapSql({
          mapSql: contentFilteredMapSql(source("ErrorTypes")),
          valueType: "UInt32",
        }),
    },
    {
      name: "ApiErrors",
      type: "UInt32",
      description: "API errors the session hit.",
      sourceColumns: ["ApiErrors"],
    },
    {
      name: "RateLimited",
      type: "UInt32",
      description: "Times the session was rate limited, inferred from 429s.",
      sourceColumns: ["RateLimited"],
    },
    {
      name: "RateLimitEvents",
      type: "UInt32",
      description: "Rate-limit events the agent reported.",
      sourceColumns: ["RateLimitEvents"],
    },
    {
      name: "RetriesExhausted",
      type: "UInt32",
      description: "Calls that exhausted their retries.",
      sourceColumns: ["RetriesExhausted"],
    },
    {
      name: "RetryMs",
      type: "UInt64",
      unit: "ms",
      description: "Milliseconds spent retrying.",
      sourceColumns: ["RetryMs"],
    },
    {
      name: "Attempts",
      type: "UInt32",
      description: "Call attempts, including retries.",
      sourceColumns: ["Attempts"],
    },
    {
      name: "Refusals",
      type: "UInt32",
      description: "Times the model refused.",
      sourceColumns: ["Refusals"],
    },
    {
      name: "RefusalCategories",
      type: "Array(LowCardinality(String))",
      description: "Categories of the refusals.",
      sourceColumns: ["RefusalCategories"],
    },
    {
      name: "InternalErrors",
      type: "UInt32",
      description: "Internal errors during the session.",
      sourceColumns: ["InternalErrors"],
    },
    {
      name: "ToolsDenied",
      type: "UInt32",
      description: "Tool calls a guardrail denied, so they never ran.",
      sourceColumns: ["ToolsDenied"],
    },
    {
      name: "ToolsAborted",
      type: "UInt32",
      description: "Tool calls the human aborted.",
      sourceColumns: ["ToolsAborted"],
    },
    {
      name: "PermissionMode",
      type: "LowCardinality(String)",
      description: "Permission mode the session ran under.",
      sourceColumns: ["PermissionMode"],
    },
    {
      name: "PermissionChanges",
      type: "UInt32",
      description: "Times the permission mode changed.",
      sourceColumns: ["PermissionChanges"],
    },
    {
      name: "HooksBlocked",
      type: "UInt32",
      description: "Times a hook blocked an action.",
      sourceColumns: ["HooksBlocked"],
    },
    {
      name: "HooksCancelled",
      type: "UInt32",
      description: "Times a hook cancelled an action.",
      sourceColumns: ["HooksCancelled"],
    },
    {
      name: "HookMs",
      type: "UInt64",
      unit: "ms",
      description: "Milliseconds spent in hooks.",
      sourceColumns: ["HookMs"],
    },
    {
      name: "LinesAdded",
      type: "UInt64",
      description: "Lines of code the session added.",
      sourceColumns: ["LinesAdded"],
    },
    {
      name: "LinesRemoved",
      type: "UInt64",
      description: "Lines of code the session removed.",
      sourceColumns: ["LinesRemoved"],
    },
    {
      name: "Commits",
      type: "UInt32",
      description: "Commits the session made.",
      sourceColumns: ["Commits"],
    },
    {
      name: "PullRequests",
      type: "UInt32",
      description: "Pull requests the session opened.",
      sourceColumns: ["PullRequests"],
    },
    {
      name: "EditsAccepted",
      type: "UInt32",
      description: "Edits the user accepted.",
      sourceColumns: ["EditsAccepted"],
    },
    {
      name: "EditsRejected",
      type: "UInt32",
      description: "Edits the user rejected.",
      sourceColumns: ["EditsRejected"],
    },
    {
      name: "LanguagesEdited",
      type: "Array(LowCardinality(String))",
      description: "Languages the session edited.",
      sourceColumns: ["LanguagesEdited"],
    },
    {
      name: "AtMentions",
      type: "UInt32",
      description: "At-mentions the user made.",
      sourceColumns: ["AtMentions"],
    },
    {
      name: "StopReason",
      type: "LowCardinality(String)",
      description: "How the session ended.",
      sourceColumns: ["StopReason"],
    },
    {
      name: "Truncated",
      type: "Bool",
      description: "Whether the final reply was cut off rather than finished.",
      sourceColumns: ["Truncated"],
    },
  ],
};

/**
 * One row per declaration in `from`: its set, from `TimeUnixMs` (a prompt hook's: the newest prompt
 * within 30 s no earlier declaration followed) to the next one's, `Until` (NULL: no next). A twin
 * keeps `sessions`' sessions with a row from its bound. Why: ADR-005, "one row per declaration".
 */
function declarationsOf({
  from,
  sessions,
  floor,
}: {
  from: string;
  sessions: string;
  floor: string | undefined;
}): string {
  const windowSessions =
    floor === undefined
      ? ""
      : `\n        AND (TenantId, SessionId) IN (SELECT TenantId, SessionId FROM ${sessions} WHERE TimeUnixMs >= ${floor})`;
  const inEffect = floor === undefined ? "" : `\nWHERE ifNull(Until > ${floor}, true)`;
  // Linear in a session's prompts and declarations: no lambda captures another array.
  return `SELECT TenantId, SessionId, TimeUnixMs, Until, Attributes, true AS Governs
FROM (
  SELECT TenantId, SessionId, Declarations.3 AS Sets,
    arrayMap((declaredAt, fromPrompt, prompt, previous) -> if(
        fromPrompt AND prompt >= declaredAt - toIntervalSecond(30) AND prompt > previous,
        assumeNotNull(prompt), declaredAt),
      Declarations.1, Declarations.2, PromptBefore,
      arraySlice(arrayPushFront(Declarations.1, toDateTime64(0, 3)), 1, length(Declarations))) AS Starts,
    arrayPushBack(arrayPopFront(CAST(Starts, 'Array(Nullable(DateTime64(3)))')), NULL) AS Untils
  FROM (
    SELECT TenantId, SessionId, Declarations,
      arraySort(arrayConcat(
        arrayMap(at -> (at, false), Prompts), arrayMap(at -> (at, true), Declarations.1))) AS Moments,
      arrayFilter((prompt, moment) -> moment.2,
        arrayFill((prompt, moment) -> NOT moment.2, arrayMap(moment -> if(moment.2, NULL, moment.1), Moments), Moments),
        Moments) AS PromptBefore
    FROM (
      SELECT TenantId, SessionId,
        groupArrayIf(TimeUnixMs, EventKind = 'user_prompt') AS Prompts,
        arraySort(declared -> declared.1, groupArrayIf(
          (TimeUnixMs, EventKind = 'prompt_attributes_declared', Attributes), EventKind != 'user_prompt')) AS Declarations
      FROM ${from}
      WHERE EventKind IN ('user_prompt', 'attributes_declared', 'prompt_attributes_declared')${windowSessions}
      GROUP BY TenantId, SessionId
      HAVING notEmpty(Declarations)
    )
  )
)
ARRAY JOIN Starts AS TimeUnixMs, Untils AS Until, Sets AS Attributes${inEffect}`;
}

/** The declarations as the session events hold them: every partition a session's events are in. */
function attributeDeclarationsSql({ table, floor }: { table: string; floor?: string }): string {
  return declarationsOf({ from: table, sessions: table, floor });
}

/**
 * The same from coding-agent's copy, whose sort key prunes the read to the window's sessions; the
 * window still comes from the view's own source, which its partitions bound (ADR-005).
 */
function copiedDeclarationsSql({
  table,
  source,
  floor,
}: {
  table: string;
  source: string;
  floor?: string;
}): string {
  return declarationsOf({ from: `${table} FINAL`, sessions: source, floor });
}

/**
 * Coding-agent session events: one row per per-call fact of a session (ADR-056, migration 00073 and
 * 00087) — a model call, compaction, rate limit, API error, tool run, prompt or sub-agent
 * completion.
 */
const CODING_AGENT_SESSION_EVENTS: UngatedViewDefinition = {
  name: "coding_session_events",
  sourceTable: "coding_agent_session_events",
  description:
    "One row per coding-agent session event: model calls, compactions, rate limits, tool runs and more, in event order.",
  grain: "one row per (TenantId, SessionId, TimeUnixMs, RecordId)",
  joinKeys: ["TenantId", "SessionId"],
  timeColumn: "TimeUnixMs",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    keyColumns: ["TenantId", "SessionId", "TimeUnixMs", "RecordId"],
    versionColumn: "UpdatedAt",
    floorColumn: "TimeUnixMs",
    historyExemption: {
      kind: "debt",
      reason:
        "the declarations copy is unpartitioned and ordered by hashed session, so the window's " +
        "sessions sit in nearly every granule: its join reads and groups the copy whole until " +
        "the copy far outnumbers them, so its reads and memory grow with history",
      issue: LWQL_HISTORY_DEBT_ISSUE,
      waives: "rowsReadAndMemory",
    },
  },
  join: {
    table: "coding_agent_session_events",
    alias: "declared",
    kind: "LEFT",
    // One relation row per declaration, each session's intervals `[TimeUnixMs, Until)` disjoint.
    matchesAtMostOneRow: true,
    select: attributeDeclarationsSql,
    on:
      `declared.\`TenantId\` = ${LWQL_SOURCE_ALIAS}.\`TenantId\` AND ` +
      `declared.\`SessionId\` = ${LWQL_SOURCE_ALIAS}.\`SessionId\` AND ` +
      // The one declaration in effect at the row: no session's list is copied onto every row.
      `declared.\`TimeUnixMs\` <= ${LWQL_SOURCE_ALIAS}.\`TimeUnixMs\` AND ` +
      `ifNull(${LWQL_SOURCE_ALIAS}.\`TimeUnixMs\` < declared.\`Until\`, true)`,
    onSourceColumns: { primary: ["TenantId", "SessionId"] },
    sourceColumns: ["TenantId", "SessionId", "EventKind", "Attributes", "TimeUnixMs"],
    filled: {
      table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
      markColumn: "SessionId",
      markValue: SESSION_DECLARATIONS_FILLED_MARKER,
      select: copiedDeclarationsSql,
      // FINAL reads the sort key and the version too.
      sourceColumns: [
        "TenantId",
        "SessionId",
        "TimeUnixMs",
        "RecordId",
        "EventKind",
        "Attributes",
        "UpdatedAt",
      ],
    },
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the event belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "SessionId",
      type: "String",
      description: "Session the event belongs to.",
      sourceColumns: ["SessionId"],
    },
    {
      name: "TimeUnixMs",
      type: "DateTime64(3)",
      unit: "ms",
      description: "When the event happened. Filter on this to prune partitions.",
      sourceColumns: ["TimeUnixMs"],
    },
    {
      name: "RecordId",
      type: "FixedString(64)",
      description: "The canonical log record's content hash, the dedup identity.",
      sourceColumns: ["RecordId"],
    },
    {
      name: "EventKind",
      type: "LowCardinality(String)",
      description:
        "What kind of event this row is. attributes_declared and prompt_attributes_declared rows are attribute declarations, not activity: filter on EventKind when counting events.",
      sourceColumns: ["EventKind"],
    },
    {
      name: "Agent",
      type: "LowCardinality(String)",
      description: "Which coding agent produced the event.",
      sourceColumns: ["Agent"],
    },
    {
      name: "SessionKeySource",
      type: "LowCardinality(String)",
      description: "Whether the session id came from the agent or was the trace id in its absence.",
      sourceColumns: ["SessionKeySource"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace the event correlated to, empty when none was resolved.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "SpanId",
      type: "String",
      description: "Span the event correlated to, empty when none was resolved.",
      sourceColumns: ["SpanId"],
    },
    {
      name: "PromptId",
      type: "String",
      description: "Per-prompt turn id, empty when the agent emits none.",
      sourceColumns: ["PromptId"],
    },
    {
      name: "QuerySource",
      type: "LowCardinality(String)",
      description: "Who issued the call, the per-call sub-agent attribution.",
      sourceColumns: ["QuerySource"],
    },
    {
      name: "AgentType",
      type: "LowCardinality(String)",
      description: "Sub-agent type when the event carries one.",
      sourceColumns: ["AgentType"],
    },
    {
      name: "EventSequence",
      type: "Int64",
      description: "Ordering tie-break within one TimeUnixMs, -1 when absent.",
      sourceColumns: ["EventSequence"],
    },
    {
      name: "RequestId",
      type: "String",
      description: "Request id of a model call.",
      sourceColumns: ["RequestId"],
    },
    {
      name: "Model",
      type: "LowCardinality(String)",
      description: "Model a model-call event used.",
      sourceColumns: ["Model"],
    },
    {
      name: "InputTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Input tokens of a model call.",
      sourceColumns: ["InputTokens"],
    },
    {
      name: "OutputTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Output tokens of a model call.",
      sourceColumns: ["OutputTokens"],
    },
    {
      name: "CacheReadTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Cache-read tokens of a model call.",
      sourceColumns: ["CacheReadTokens"],
    },
    {
      name: "CacheCreationTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Cache-creation tokens of a model call.",
      sourceColumns: ["CacheCreationTokens"],
    },
    {
      name: "CostUsd",
      type: "Float64",
      unit: "USD",
      description: "Cost of a model call, in USD.",
      sourceColumns: ["CostUsd"],
    },
    {
      name: "DurationMs",
      type: "UInt32",
      unit: "ms",
      description: "Duration of a model call, in milliseconds.",
      sourceColumns: ["DurationMs"],
    },
    {
      name: "TtftMs",
      type: "UInt32",
      unit: "ms",
      description: "Milliseconds to first token of a model call.",
      sourceColumns: ["TtftMs"],
    },
    {
      name: "Attempt",
      type: "UInt16",
      description: "Attempt number of a model call.",
      sourceColumns: ["Attempt"],
    },
    {
      name: "Speed",
      type: "LowCardinality(String)",
      description: "Speed tier of a model call.",
      sourceColumns: ["Speed"],
    },
    {
      name: "StopReason",
      type: "LowCardinality(String)",
      description: "Stop reason of a model call.",
      sourceColumns: ["StopReason"],
    },
    {
      name: "PreTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens in context before a compaction.",
      sourceColumns: ["PreTokens"],
    },
    {
      name: "PostTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Tokens in context after a compaction.",
      sourceColumns: ["PostTokens"],
    },
    {
      name: "CompactionTrigger",
      type: "LowCardinality(String)",
      description: "What triggered a compaction.",
      sourceColumns: ["CompactionTrigger"],
    },
    {
      name: "PrecomputeReuse",
      type: "LowCardinality(String)",
      description: "Precompute reuse of a compaction.",
      sourceColumns: ["PrecomputeReuse"],
    },
    {
      name: "StatusCode",
      type: "LowCardinality(String)",
      description: "Status code of an API error, rate limit or exhausted retry.",
      sourceColumns: ["StatusCode"],
    },
    {
      name: "ErrorType",
      type: "LowCardinality(String)",
      description: "Error class of an API error.",
      sourceColumns: ["ErrorType"],
    },
    {
      name: "RateLimitCarrier",
      type: "LowCardinality(String)",
      description: "Which carrier reported a rate limit: event or info.",
      sourceColumns: ["RateLimitCarrier"],
    },
    {
      name: "RetryDurationMs",
      type: "UInt64",
      unit: "ms",
      description: "Milliseconds a retry waited.",
      sourceColumns: ["RetryDurationMs"],
    },
    {
      name: "ToolName",
      type: "LowCardinality(String)",
      description: "Tool a tool event ran.",
      sourceColumns: ["ToolName"],
    },
    {
      name: "Success",
      type: "LowCardinality(String)",
      description: "Whether a tool run or compaction succeeded.",
      sourceColumns: ["Success"],
    },
    {
      name: "Decision",
      type: "LowCardinality(String)",
      description: "The decision on a tool run.",
      sourceColumns: ["Decision"],
    },
    {
      name: "DecisionSource",
      type: "LowCardinality(String)",
      description: "What made the decision on a tool run.",
      sourceColumns: ["DecisionSource"],
    },
    {
      name: "ToolInputBytes",
      type: "UInt64",
      description: "Bytes of a tool's input.",
      sourceColumns: ["ToolInputBytes"],
    },
    {
      name: "ToolResultBytes",
      type: "UInt64",
      description: "Bytes of a tool's output.",
      sourceColumns: ["ToolResultBytes"],
    },
    {
      name: "PromptChars",
      type: "UInt32",
      description: "Characters of a user prompt, measured not carried.",
      sourceColumns: ["PromptChars"],
    },
    {
      name: "TotalTokens",
      type: "UInt64",
      unit: "tokens",
      description: "Total tokens of a sub-agent completion.",
      sourceColumns: ["TotalTokens"],
    },
    {
      name: "RepositoryHost",
      type: "LowCardinality(String)",
      description: "Forge active when the event happened.",
      sourceColumns: ["RepositoryHost"],
    },
    {
      name: "RepositoryOwner",
      type: "LowCardinality(String)",
      description: "Repository owner active when the event happened.",
      sourceColumns: ["RepositoryOwner"],
    },
    {
      name: "RepositoryName",
      type: "LowCardinality(String)",
      description: "Repository name active when the event happened.",
      sourceColumns: ["RepositoryName"],
    },
    {
      name: "Branch",
      type: "String",
      description: "Branch active when the event happened.",
      sourceColumns: ["Branch"],
    },
    {
      name: "AccountId",
      type: "String",
      description:
        "Subscription account the call ran on: langwatch.account.id, else the agent's own account id. Set on model_call and rate_limit rows only; empty on other kinds and when none was sent.",
      sourceColumns: ["AccountId"],
    },
    {
      name: "AccountName",
      type: "String",
      description:
        "Label the account's owner set. Set on model_call and rate_limit rows only; empty on other kinds and when none was sent.",
      sourceColumns: ["AccountName"],
    },
    {
      name: "AccountSource",
      type: "LowCardinality(String)",
      description:
        "Where the login came from: personal, pool or computer, as the launcher reported it. Set on model_call and rate_limit rows only.",
      sourceColumns: ["AccountSource"],
    },
    {
      name: "AccountUsagePercent",
      type: "Nullable(Float64)",
      description:
        "The provider's own usage figure for the account, 0 to 100, as reported with the call. Set on model_call and rate_limit rows only; NULL on other kinds and when none was sent.",
      sourceColumns: ["AccountUsagePercent"],
    },
    {
      name: "AccountUsageWindow",
      type: "LowCardinality(String)",
      description:
        "Which usage window the reading is for, such as five_hour or seven_day. Set on model_call and rate_limit rows only, and only with a percent, reset or limit.",
      sourceColumns: ["AccountUsageWindow"],
    },
    {
      name: "AccountUsageResetsAt",
      type: "Nullable(DateTime64(3))",
      description:
        "When that usage window resets. Set on model_call and rate_limit rows only; NULL when not reported.",
      sourceColumns: ["AccountUsageResetsAt"],
    },
    {
      name: "AccountUsageReadAt",
      type: "Nullable(DateTime64(3))",
      description:
        "When the launcher read the usage figure. Set on model_call and rate_limit rows only, and only with a percent, reset or limit; NULL otherwise.",
      sourceColumns: ["AccountUsageReadAt"],
    },
    {
      name: "AccountLimitedUntil",
      type: "Nullable(DateTime64(3))",
      description:
        "While the account is out of usage, when it can run again. Set on model_call and rate_limit rows only; NULL otherwise.",
      sourceColumns: ["AccountLimitedUntil"],
    },
    {
      name: "Attributes",
      // Not the source's `Map(LowCardinality(String), String)`: the view casts to
      // one type every server version returns (plainStringMapSql).
      type: "Map(String, String)",
      description:
        "Custom attributes of the turn the event belongs to, as a tool declared them for the session (for example Attributes['kanban.conversation'] or Attributes['laze.channel']). Keys are <namespace>.<name>; empty when nothing was declared. Declarations are rows of their own, EventKind attributes_declared or prompt_attributes_declared.",
      sourceColumns: ["Attributes", "TimeUnixMs"],
      joinedSourceColumns: ["Attributes", "TimeUnixMs"],
      // The declaration in effect at the row (the join's ON); a row no declaration
      // governs keeps the set stored on it (rows stamped when written).
      expression: (source, joined) =>
        plainStringMapSql(
          contentFilteredMapSql(
            `if(${joined!("Governs")}, ${joined!("Attributes")}, ${source("Attributes")})`,
          ),
        ),
    },
  ],
};

/**
 * Judgments: one row per Instant Eval run, trace and question. No content gate: a
 * judgement is a probability, a score or a label, and the text it was formed from
 * is never copied here. The `Error` column is off-catalog like every error carrier.
 */
const JUDGMENTS: UngatedViewDefinition = {
  name: "judgments",
  sourceTable: "instant_eval_judgments",
  description: "One row per Instant Eval run, trace and question, with the verdict the judge gave.",
  grain: "one row per (TenantId, RunId, TraceId, SpanId, QuestionId), latest version only",
  joinKeys: ["TenantId", "TraceId"],
  timeColumn: "CreatedAt",
  freshness: PROJECTION_FRESHNESS,
  dedup: {
    keyColumns: ["TenantId", "RunId", "TraceId", "SpanId", "QuestionId"],
    versionColumn: "UpdatedAt",
    // FINAL keeps the caller's WHERE on the table read, so partitions prune without a twin.
    historyExemption: { kind: "bounded", reason: "FINAL: the caller's bound reaches the read" },
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Project the judgement belongs to.",
      sourceColumns: ["TenantId"],
    },
    {
      name: "RunId",
      type: "String",
      description: "The Instant Eval run that asked the question.",
      sourceColumns: ["RunId"],
    },
    {
      name: "TraceId",
      type: "String",
      description: "Trace whose text was judged.",
      sourceColumns: ["TraceId"],
    },
    {
      name: "QuestionId",
      type: "String",
      description: "The question, named by the output column the run's statement aliased it to.",
      sourceColumns: ["QuestionId"],
    },
    {
      name: "ThreadId",
      type: "String",
      description:
        "Conversation the judged text came from, empty when the statement judged a trace rather than a thread.",
      sourceColumns: ["ThreadId"],
    },
    {
      name: "SpanId",
      type: "String",
      description: "Span the judged text came from, empty unless the statement judged one span.",
      sourceColumns: ["SpanId"],
    },
    {
      name: "Kind",
      type: "LowCardinality(String)",
      description: "What was asked: boolean, score or category.",
      sourceColumns: ["Kind"],
    },
    {
      name: "Status",
      type: "LowCardinality(String)",
      description:
        "Whether it was answered: judged, skipped or failed. A skip is an answer of `we did not judge this`.",
      sourceColumns: ["Status"],
    },
    {
      name: "Passed",
      type: "Nullable(UInt8)",
      description:
        "Whether a boolean question's probability cleared its threshold. Null for the other kinds.",
      sourceColumns: ["Passed"],
    },
    {
      name: "Score",
      type: "Nullable(Float64)",
      description: "The probability-weighted mean inside the declared range, for a score question.",
      sourceColumns: ["Score"],
    },
    {
      name: "Label",
      type: "String",
      description: "The most likely option, for a category question.",
      sourceColumns: ["Label"],
    },
    {
      name: "Probability",
      type: "Nullable(Float64)",
      description:
        "Probability of yes for a boolean question, or of the chosen label for a category one. The judge is calibrated, so 0.9 means nine times in ten.",
      sourceColumns: ["Probability"],
    },
    {
      name: "Probabilities",
      type: "String",
      description:
        "Every option's probability for a category question, as a JSON object of option name to probability. Empty for the other kinds.",
      sourceColumns: ["Probabilities"],
    },
    {
      name: "OccurredAt",
      type: "DateTime64(3)",
      description:
        "When the judged row happened, carried from the statement so a judgement can be joined to a trace inside a bounded period.",
      sourceColumns: ["OccurredAt"],
    },
    {
      name: "CreatedAt",
      type: "DateTime64(3)",
      description: "When the judgement was written. Filter on this to prune partitions.",
      sourceColumns: ["CreatedAt"],
    },
    {
      name: "UpdatedAt",
      type: "DateTime64(3)",
      description: "When this version of the judgement was written.",
      sourceColumns: ["UpdatedAt"],
    },
  ],
};

/**
 * Who may read each ClickHouse view, by table and column, keyed by view name. Every source column
 * is exposed, renamed or omitted here; the views below take their gates from it.
 * @see specs/lwql/catalogue-grants.feature
 */
export const LWQL_CLICKHOUSE_CATALOGUE = defineLwqlCatalog({
  traces: LWQL_TRACES_CATALOGUE,
  spans: defineTableCatalogue({
    sourceTable: "stored_spans",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      ProjectionId: "omit",
      IdLayout: "omit",
      TenantId: "inherit",
      TraceId: "inherit",
      SpanId: "inherit",
      ParentSpanId: "inherit",
      ParentTraceId: "omit",
      ParentIsRemote: "omit",
      Sampled: "inherit",
      StartTime: "inherit",
      EndTime: "inherit",
      DurationMs: "inherit",
      SpanName: "inherit",
      SpanKind: "inherit",
      ServiceName: "inherit",
      ResourceAttributes: "inherit",
      SpanAttributes: "inherit",
      StatusCode: "inherit",
      StatusMessage: "omit",
      ScopeName: "inherit",
      ScopeVersion: "omit",
      "Events.Timestamp": "omit",
      "Events.Name": "omit",
      "Events.Attributes": "omit",
      "Links.TraceId": "omit",
      "Links.SpanId": "omit",
      "Links.Attributes": "omit",
      DroppedAttributesCount: "omit",
      DroppedEventsCount: "omit",
      DroppedLinksCount: "omit",
      Cost: { access: { allOf: ["cost:view"] } },
      NonBilledCost: { access: { allOf: ["cost:view"] } },
      CreatedAt: "omit",
      UpdatedAt: "omit",
      _retention_days: "omit",
      _size_bytes: "omit",
      CapturedInput: { source: "SpanAttributes", content: "input" },
      CapturedOutput: { source: "SpanAttributes", content: "output" },
    },
  }),
  evaluations: defineTableCatalogue({
    sourceTable: "evaluation_runs",
    access: { allOf: ["analytics:view", "evaluations:view"] },
    columns: {
      ProjectionId: "omit",
      IdLayout: "omit",
      TenantId: "inherit",
      EvaluationId: "inherit",
      Version: "omit",
      EvaluatorId: "inherit",
      EvaluatorType: "inherit",
      EvaluatorName: "inherit",
      TraceId: "inherit",
      IsGuardrail: "inherit",
      Status: "inherit",
      Score: "inherit",
      Passed: "inherit",
      Label: "inherit",
      // An LLM judge's explanation routinely quotes the conversation it scored.
      Details: { content: ["input", "output", "tools"] },
      Error: "omit",
      ErrorDetails: "omit",
      CreatedAt: "omit",
      UpdatedAt: "inherit",
      ArchivedAt: "inherit",
      ScheduledAt: "inherit",
      StartedAt: "inherit",
      CompletedAt: "inherit",
      CostId: "omit",
      Attempts: "omit",
      LastAttemptAt: "omit",
      LastAttemptError: "omit",
      NextAttemptAt: "omit",
      LastProcessedEventId: "omit",
      LastEventOccurredAt: "omit",
      EvaluatorVersion: "inherit",
      Origin: "inherit",
      Engine: "inherit",
      JudgedOn: "inherit",
      Reason: { content: "output" },
      ConversationId: "inherit",
      CostUsd: { access: { allOf: ["cost:view"] } },
      JudgeInputTokens: "omit",
      JudgeCacheReadTokens: "omit",
      BatchPeriodEnd: "omit",
      _retention_days: "omit",
      _size_bytes: "omit",
      CapturedInputs: { source: "Inputs", content: ["input", "tools"] },
    },
  }),
  simulations: defineTableCatalogue({
    sourceTable: "simulation_runs",
    access: { allOf: ["analytics:view", "scenarios:view"] },
    columns: {
      ProjectionId: "omit",
      TenantId: "inherit",
      ScenarioRunId: "inherit",
      ScenarioId: "inherit",
      BatchRunId: "inherit",
      ScenarioSetId: "inherit",
      Version: "omit",
      Status: "inherit",
      Name: "inherit",
      Description: "omit",
      Metadata: "omit",
      "Messages.Id": "omit",
      "Messages.TraceId": "omit",
      "Messages.Rest": "omit",
      TraceIds: "inherit",
      Verdict: "inherit",
      // A reviewer's free text about a response routinely quotes the response, tool calls included.
      Reasoning: { content: ["output", "tools"] },
      MetCriteria: "inherit",
      UnmetCriteria: "inherit",
      Error: "omit",
      DurationMs: "inherit",
      StartedAt: "inherit",
      QueuedAt: "omit",
      CreatedAt: "omit",
      UpdatedAt: "inherit",
      FinishedAt: "inherit",
      ArchivedAt: "inherit",
      LastSnapshotOccurredAt: "omit",
      TotalCost: "omit",
      RoleCosts: "omit",
      RoleLatencies: "omit",
      TraceMetricsJson: "omit",
      LastEventOccurredAt: "omit",
      CancellationRequestedAt: "omit",
      _retention_days: "omit",
      _size_bytes: "omit",
      "Evaluations.EvaluatorId": "omit",
      "Evaluations.Name": "omit",
      "Evaluations.Status": "omit",
      "Evaluations.Required": "omit",
      "Evaluations.Passed": "omit",
      "Evaluations.Score": "omit",
      "Evaluations.Label": "omit",
      "Evaluations.Details": "omit",
      "Evaluations.CostAmount": "omit",
      "Evaluations.CostCurrency": "omit",
      "Evaluations.InputsJson": "omit",
      InconclusiveCriteria: "inherit",
      "Criteria.Criterion": "omit",
      "Criteria.Requirement": "omit",
      "Criteria.Status": "omit",
      "Criteria.Reasoning": "omit",
      // A transcript: what the user said and what the model answered.
      MessageContents: { source: "Messages.Content", content: ["input", "output", "tools"] },
      MessageRoles: { source: "Messages.Role" },
    },
  }),
  trace_metrics: defineTableCatalogue({
    sourceTable: "trace_analytics",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      Version: "omit",
      OccurredAt: "inherit",
      CreatedAt: "omit",
      UpdatedAt: "inherit",
      TraceName: "inherit",
      TopicId: "inherit",
      SubTopicId: "inherit",
      UserId: "inherit",
      ConversationId: "inherit",
      CustomerId: "inherit",
      Origin: "inherit",
      Source: { source: "Origin" },
      Models: "inherit",
      Labels: "inherit",
      TotalCost: { access: { allOf: ["cost:view"] } },
      NonBilledCost: { access: { allOf: ["cost:view"] } },
      UnpricedSpanCount: { access: { allOf: ["cost:view"] } },
      UnpricedModels: { access: { allOf: ["cost:view"] } },
      TotalDurationMs: "inherit",
      TimeToFirstTokenMs: "inherit",
      TokensPerSecond: "inherit",
      PromptTokens: "inherit",
      CompletionTokens: "inherit",
      CacheReadTokens: "inherit",
      CacheWriteTokens: "inherit",
      ReasoningTokens: "inherit",
      HasError: "inherit",
      HasAnnotation: "omit",
      Attributes: "omit",
      _retention_days: "omit",
      SpanCount: "omit",
      AnnotationIds: "omit",
      RootSpanStartTimeMs: "omit",
      TraceNameFromFallback: "omit",
      RootMetadataFromFallback: "omit",
      TraceNameUserOverridden: "omit",
      LastEventOccurredAt: "omit",
      AppliedEventIds: "omit",
      EarliestSpanStartMs: "omit",
      MetadataOutputAction: "inherit",
      MetadataOutcome: "inherit",
      MetadataSentToReview: "inherit",
      MetadataDocumentType: "inherit",
      MetadataFlow: "inherit",
      MetadataLanguage: "inherit",
      MetadataSegment: "inherit",
      MetadataTeam: "inherit",
      MetadataTopic: "inherit",
      MetadataOutcomeReason: "inherit",
      MetadataPromptVersion: "inherit",
      MetadataEnvironment: "inherit",
      // The fold's working state for trace_evaluation_analytics (goose 00129), not a trace fact.
      EvaluationOutcomes: "omit",
      EvaluationRowsDigest: "omit",
      LastUsedPromptVersionId: "inherit",
      AppVersion: "inherit",
    },
  }),
  trace_metrics_by_minute: defineTableCatalogue({
    sourceTable: "trace_analytics_rollup",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      BucketStart: "inherit",
      Model: "omit",
      SpanType: "omit",
      SpanCount: "inherit",
      TraceCount: "inherit",
      ErrorCount: "inherit",
      CostSum: { access: { allOf: ["cost:view"] } },
      NonBilledCostSum: { access: { allOf: ["cost:view"] } },
      DurationSum: "inherit",
      PromptTokensSum: "inherit",
      CompletionTokensSum: "inherit",
      CacheReadTokensSum: "inherit",
      CacheWriteTokensSum: "inherit",
      ReasoningTokensSum: "inherit",
      _retention_days: "omit",
    },
  }),
  model_usage_by_minute: defineTableCatalogue({
    sourceTable: "trace_analytics_rollup",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      BucketStart: "inherit",
      Model: "inherit",
      SpanType: "inherit",
      SpanCount: "inherit",
      TraceCount: "omit",
      ErrorCount: "omit",
      CostSum: { access: { allOf: ["cost:view"] } },
      NonBilledCostSum: { access: { allOf: ["cost:view"] } },
      DurationSum: "omit",
      PromptTokensSum: "inherit",
      CompletionTokensSum: "inherit",
      CacheReadTokensSum: "inherit",
      CacheWriteTokensSum: "inherit",
      ReasoningTokensSum: "inherit",
      _retention_days: "omit",
    },
  }),
  evaluation_metrics: defineTableCatalogue({
    sourceTable: "evaluation_analytics",
    access: { allOf: ["analytics:view", "evaluations:view"] },
    columns: {
      TenantId: "inherit",
      EvaluationId: "inherit",
      Version: "omit",
      OccurredAt: "inherit",
      CreatedAt: "omit",
      UpdatedAt: "inherit",
      EvaluatorType: "inherit",
      EvaluatorName: "inherit",
      Status: "inherit",
      IsGuardrail: "inherit",
      Passed: "inherit",
      Score: "inherit",
      Label: "inherit",
      Model: "inherit",
      TraceId: "inherit",
      UserId: "inherit",
      ConversationId: "inherit",
      CustomerId: "inherit",
      Origin: "inherit",
      Source: { source: "Origin" },
      DurationMs: "inherit",
      TotalCost: { access: { allOf: ["cost:view"] } },
      NonBilledCost: { access: { allOf: ["cost:view"] } },
      Attributes: "inherit",
      _retention_days: "omit",
      StartedAt: "omit",
      CompletedAt: "omit",
      AppliedEventIds: "omit",
    },
  }),
  evaluation_metrics_by_minute: defineTableCatalogue({
    sourceTable: "evaluation_analytics_rollup",
    access: { allOf: ["analytics:view", "evaluations:view"] },
    columns: {
      TenantId: "inherit",
      BucketStart: "inherit",
      EvaluatorType: "inherit",
      Status: "inherit",
      EvalCount: "inherit",
      PassCount: "inherit",
      FailCount: "inherit",
      ErrorCount: "inherit",
      SkippedCount: "inherit",
      ScoreSum: "inherit",
      ScoreCount: "inherit",
      DurationSum: "inherit",
      CostSum: { access: { allOf: ["cost:view"] } },
      NonBilledCostSum: { access: { allOf: ["cost:view"] } },
      _retention_days: "omit",
    },
  }),
  trace_evaluation_metrics: defineTableCatalogue({
    sourceTable: "trace_evaluation_analytics",
    access: { allOf: ["analytics:view", "evaluations:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      EvaluationId: "inherit",
      OccurredAt: "inherit",
      UpdatedAt: "inherit",
      TraceOccurredAt: "inherit",
      EvaluatorName: "inherit",
      Status: "inherit",
      IsGuardrail: "inherit",
      Passed: "inherit",
      Label: "inherit",
      Source: { source: "Origin" },
      TraceSource: { source: "TraceOrigin" },
      CustomerId: "inherit",
      TopicId: "inherit",
      Labels: "inherit",
      MetadataTopic: "inherit",
      MetadataDocumentType: "inherit",
      MetadataLanguage: "inherit",
      MetadataTeam: "inherit",
      MetadataFlow: "inherit",
      MetadataSegment: "inherit",
      MetadataPromptVersion: "inherit",
      // Read by the settled dedup only (analytics ADR-007).
      Sign: "omit",
      Revision: "omit",
      _retention_days: "omit",
    },
  }),
  trace_evaluation_checks: defineTableCatalogue({
    sourceTable: "trace_evaluation_analytics",
    access: { allOf: ["analytics:view", "evaluations:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      OccurredAt: "inherit",
      TraceOccurredAt: "inherit",
      EvaluatorName: "inherit",
      Passed: "inherit",
      IsGuardrail: "inherit",
      Source: { source: "Origin" },
      TraceSource: { source: "TraceOrigin" },
      Evaluations: { source: "Sign" },
      EvaluationId: "omit",
      UpdatedAt: "omit",
      Status: "omit",
      Label: "omit",
      CustomerId: "omit",
      TopicId: "omit",
      Labels: "omit",
      MetadataTopic: "omit",
      MetadataDocumentType: "omit",
      MetadataLanguage: "omit",
      MetadataTeam: "omit",
      MetadataFlow: "omit",
      MetadataSegment: "omit",
      MetadataPromptVersion: "omit",
      Revision: "omit",
      _retention_days: "omit",
    },
  }),
  conversations: defineTableCatalogue({
    sourceTable: "trace_analytics",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      Version: "omit",
      FirstTraceAt: { source: "OccurredAt" },
      LastTraceAt: { source: "OccurredAt" },
      TraceCount: { source: "TraceId" },
      CreatedAt: "omit",
      UpdatedAt: "inherit",
      TraceName: "omit",
      TopicId: "omit",
      SubTopicId: "omit",
      UserId: "inherit",
      ConversationId: "inherit",
      CustomerId: "inherit",
      Origin: "inherit",
      Models: "inherit",
      Labels: "inherit",
      TotalCost: "omit",
      NonBilledCost: "omit",
      UnpricedSpanCount: "omit",
      UnpricedModels: "omit",
      TotalDurationMs: "omit",
      TimeToFirstTokenMs: "omit",
      TokensPerSecond: "omit",
      PromptTokens: "omit",
      CompletionTokens: "omit",
      CacheReadTokens: "omit",
      CacheWriteTokens: "omit",
      ReasoningTokens: "omit",
      HasError: "inherit",
      HasAnnotation: "omit",
      Attributes: "omit",
      _retention_days: "omit",
      SpanCount: "omit",
      AnnotationIds: "omit",
      RootSpanStartTimeMs: "omit",
      TraceNameFromFallback: "omit",
      RootMetadataFromFallback: "omit",
      TraceNameUserOverridden: "omit",
      LastEventOccurredAt: "omit",
      AppliedEventIds: "omit",
      EarliestSpanStartMs: "omit",
      MetadataOutputAction: "omit",
      MetadataOutcome: "omit",
      MetadataSentToReview: "omit",
      MetadataDocumentType: "omit",
      MetadataFlow: "omit",
      MetadataLanguage: "omit",
      MetadataSegment: "omit",
      MetadataTeam: "omit",
      MetadataTopic: "omit",
      MetadataOutcomeReason: "omit",
      MetadataPromptVersion: "omit",
      MetadataEnvironment: "omit",
      EvaluationOutcomes: "omit",
      EvaluationRowsDigest: "omit",
      LastUsedPromptVersionId: "omit",
      AppVersion: "omit",
    },
  }),
  coding_sessions: defineTableCatalogue({
    sourceTable: "coding_agent_sessions",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      SessionId: "inherit",
      SessionKeySource: "inherit",
      Version: "omit",
      StartedAt: "inherit",
      CreatedAt: "omit",
      UpdatedAt: "omit",
      Agent: "inherit",
      AgentVersion: "inherit",
      TraceIds: "inherit",
      FinalRequestId: "inherit",
      UserId: "inherit",
      TerminalType: "inherit",
      Entrypoint: "inherit",
      ModelCalls: "inherit",
      ToolCalls: "inherit",
      SubAgents: "inherit",
      Prompts: "inherit",
      PromptChars: "inherit",
      ResponseChars: "inherit",
      Steps: "omit",
      ToolCounts: "inherit",
      ToolDurationMs: "inherit",
      FilesTouched: "inherit",
      Skills: "inherit",
      SubAgentTypes: "inherit",
      SlashCommands: "inherit",
      Models: "inherit",
      McpServers: "inherit",
      McpTools: "inherit",
      InputTokens: "inherit",
      OutputTokens: "inherit",
      CacheReadTokens: "inherit",
      CacheCreationTokens: "inherit",
      CostUsd: { access: { allOf: ["cost:view"] } },
      ModelCallMs: "inherit",
      ToolMs: "inherit",
      TtftMsTotal: "inherit",
      TtftSamples: "inherit",
      BlockedOnUserMs: "inherit",
      ActiveTimeUserSec: "inherit",
      ActiveTimeCliSec: "inherit",
      ToolResultBytes: "inherit",
      ToolInputBytes: "inherit",
      Compactions: "inherit",
      CompactionTokensBefore: "inherit",
      CompactionTokensAfter: "inherit",
      PeakContextTokens: "inherit",
      CacheRebuildCount: "inherit",
      LargestCacheRebuildTokens: "inherit",
      FailedTools: "inherit",
      ErrorTypes: "inherit",
      ApiErrors: "inherit",
      RateLimited: "inherit",
      RetriesExhausted: "inherit",
      RetryMs: "inherit",
      Attempts: "inherit",
      Refusals: "inherit",
      RefusalCategories: "inherit",
      InternalErrors: "inherit",
      ToolsDenied: "inherit",
      ToolsAborted: "inherit",
      PermissionMode: "inherit",
      PermissionChanges: "inherit",
      HooksBlocked: "inherit",
      HooksCancelled: "inherit",
      HookMs: "inherit",
      LinesAdded: "inherit",
      LinesRemoved: "inherit",
      Commits: "inherit",
      PullRequests: "inherit",
      EditsAccepted: "inherit",
      EditsRejected: "inherit",
      LanguagesEdited: "inherit",
      AtMentions: "inherit",
      StopReason: "inherit",
      Truncated: "inherit",
      _retention_days: "omit",
      SubAgentIds: "omit",
      PreviousCallContextTokens: "omit",
      StepStartedAt: "omit",
      MetricSeries: "omit",
      LastEventOccurredAt: "omit",
      AppliedEventIds: "omit",
      RateLimitEvents: "inherit",
      CompactionTriggers: "inherit",
      ParentSessionId: "inherit",
      IsFork: "inherit",
      RepositoryHost: "inherit",
      RepositoryOwner: "inherit",
      RepositoryName: "inherit",
      GitBranch: "inherit",
      GitWorktree: "inherit",
      // Conversation-derived: migration 00075 gates it on captured input.
      Title: { content: "input" },
      GitBranches: "inherit",
      TitleSource: "inherit",
      AgentReportedCostUsd: { access: { allOf: ["cost:view"] } },
      Auxiliary: "inherit",
      UsageByContext: "omit",
      GitBranchRepositories: "omit",
    },
  }),
  coding_session_events: defineTableCatalogue({
    sourceTable: "coding_agent_session_events",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      SessionId: "inherit",
      TimeUnixMs: "inherit",
      RecordId: "inherit",
      EventKind: "inherit",
      Agent: "inherit",
      SessionKeySource: "inherit",
      TraceId: "inherit",
      SpanId: "inherit",
      PromptId: "inherit",
      QuerySource: "inherit",
      AgentType: "inherit",
      EventSequence: "inherit",
      RequestId: "inherit",
      Model: "inherit",
      InputTokens: "inherit",
      OutputTokens: "inherit",
      CacheReadTokens: "inherit",
      CacheCreationTokens: "inherit",
      CostUsd: { access: { allOf: ["cost:view"] } },
      DurationMs: "inherit",
      TtftMs: "inherit",
      Attempt: "inherit",
      Speed: "inherit",
      StopReason: "inherit",
      PreTokens: "inherit",
      PostTokens: "inherit",
      CompactionTrigger: "inherit",
      PrecomputeReuse: "inherit",
      StatusCode: "inherit",
      ErrorType: "inherit",
      RateLimitCarrier: "inherit",
      RetryDurationMs: "inherit",
      ToolName: "inherit",
      Success: "inherit",
      Decision: "inherit",
      DecisionSource: "inherit",
      ToolInputBytes: "inherit",
      ToolResultBytes: "inherit",
      PromptChars: "inherit",
      TotalTokens: "inherit",
      UpdatedAt: "omit",
      _retention_days: "omit",
      RepositoryHost: "inherit",
      RepositoryOwner: "inherit",
      RepositoryName: "inherit",
      Branch: "inherit",
      AiUnits: "omit",
      AccountId: "inherit",
      AccountName: "inherit",
      AccountSource: "inherit",
      AccountUsagePercent: "inherit",
      AccountUsageWindow: "inherit",
      AccountUsageResetsAt: "inherit",
      AccountUsageReadAt: "inherit",
      AccountLimitedUntil: "inherit",
      // Read off the declaration rows of the same table, through the as-of join.
      Attributes: "inherit",
    },
  }),
  coding_tool_results: defineTableCatalogue({
    sourceTable: "stored_spans",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      ProjectionId: "omit",
      IdLayout: "omit",
      TenantId: "inherit",
      TraceId: "inherit",
      SpanId: "inherit",
      ParentSpanId: "omit",
      ParentTraceId: "omit",
      ParentIsRemote: "omit",
      Sampled: "omit",
      StartTime: "inherit",
      EndTime: "omit",
      DurationMs: "omit",
      SpanName: "omit",
      SpanKind: "omit",
      ServiceName: "omit",
      ResourceAttributes: "omit",
      StatusMessage: "omit",
      ScopeName: "omit",
      ScopeVersion: "omit",
      "Events.Timestamp": "omit",
      "Events.Name": "omit",
      "Events.Attributes": "omit",
      "Links.TraceId": "omit",
      "Links.SpanId": "omit",
      "Links.Attributes": "omit",
      DroppedAttributesCount: "omit",
      DroppedEventsCount: "omit",
      DroppedLinksCount: "omit",
      Cost: "omit",
      NonBilledCost: "omit",
      CreatedAt: "omit",
      UpdatedAt: "omit",
      _retention_days: "omit",
      _size_bytes: "omit",
      // Joined from `log_records`: reached through the join on `TraceId`.
      SessionId: { source: "TraceId" },
      ToolUseId: { source: "SpanAttributes" },
      ToolName: { source: "SpanAttributes" },
      Success: { source: "StatusCode" },
      OutputText: { source: "SpanAttributes", content: ["output", "tools"] }, // a tool's result
      CapturedAt: { source: "TraceId" },
    },
  }),
  judgments: defineTableCatalogue({
    sourceTable: "instant_eval_judgments",
    access: { allOf: ["analytics:view", "evaluations:view"] },
    columns: {
      TenantId: "inherit",
      RunId: "inherit",
      TraceId: "inherit",
      QuestionId: "inherit",
      ThreadId: "inherit",
      SpanId: "inherit",
      Kind: "inherit",
      Status: "inherit",
      Passed: "inherit",
      Score: "inherit",
      Label: "inherit",
      Probability: "inherit",
      Probabilities: "inherit",
      Error: "omit",
      OccurredAt: "inherit",
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "omit",
    },
  }),
  billing_events: defineTableCatalogue({
    sourceTable: "billable_events",
    access: { allOf: ["analytics:view", "organization:view"] },
    columns: {
      OrganizationId: "inherit",
      TenantId: "inherit",
      EventId: "inherit",
      EventType: "inherit",
      DeduplicationKey: "inherit",
      DeduplicationKeyHash: "inherit",
      EventTimestamp: "inherit",
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
    },
  }),
  // Not the table's own name: on self-hosted the view shares the fact table's database
  // (`selfProvisioning.ts`), so the default name would collide with it.
  coding_trace_sessions: defineTableCatalogue({
    sourceTable: "coding_agent_trace_sessions",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      SessionId: "inherit",
      OccurredAt: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "inherit",
    },
  }),
  trace_platform_labels: defineTableCatalogue({
    sourceTable: "trace_labels",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      Label: "inherit",
      Source: "inherit",
      Removed: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "omit",
    },
  }),
  dspy_optimizer_steps: defineTableCatalogue({
    sourceTable: "dspy_steps",
    access: { allOf: ["analytics:view", "experiments:view"] },
    columns: {
      Id: "inherit",
      TenantId: "inherit",
      ExperimentId: "inherit",
      RunId: "inherit",
      StepIndex: { content: "output" },
      WorkflowVersionId: "inherit",
      Score: "inherit",
      Label: "inherit",
      OptimizerName: "inherit",
      OptimizerParameters: { content: "output" },
      Predictors: { content: "output" },
      Examples: { content: "output" },
      LlmCalls: { content: "output" },
      LlmCallsTotal: "inherit",
      LlmCallsTotalTokens: "inherit",
      LlmCallsTotalCost: { access: { allOf: ["cost:view"] } },
      CreatedAt: "inherit",
      InsertedAt: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  span_metrics: defineTableCatalogue({
    sourceTable: "span_analytics",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      TraceId: "inherit",
      SpanId: "inherit",
      ParentSpanId: "inherit",
      StartTime: "inherit",
      EndTime: "inherit",
      DurationMs: "inherit",
      SpanName: "inherit",
      SpanKind: "inherit",
      StatusCode: "inherit",
      Cost: { access: { allOf: ["cost:view"] } },
      NonBilledCost: { access: { allOf: ["cost:view"] } },
      SpanType: "inherit",
      ErrorType: "inherit",
      RagContextCount: "inherit",
      // Withheld: the analytics views expose no captured content, not even its hash (#6856).
      InputHash: "omit",
      DeploymentEnvironment: "inherit",
      ProjectedAt: "omit",
      _retention_days: "omit",
    },
  }),
  experiment_items: defineTableCatalogue({
    sourceTable: "experiment_run_items",
    access: { allOf: ["analytics:view", "experiments:view"] },
    columns: {
      ProjectionId: "inherit",
      TenantId: "inherit",
      RunId: "inherit",
      ExperimentId: "inherit",
      RowIndex: "inherit",
      TargetId: "inherit",
      ResultType: "inherit",
      DatasetEntry: { content: "input" },
      Predicted: { content: "output" },
      TargetCost: { access: { allOf: ["cost:view"] } },
      TargetDurationMs: "inherit",
      TargetError: { content: "output" },
      TargetDomainError: { content: "output" },
      TraceId: "inherit",
      EvaluatorId: "inherit",
      EvaluatorName: "inherit",
      EvaluationStatus: "inherit",
      Score: "inherit",
      Label: "inherit",
      Passed: "inherit",
      EvaluationDetails: { content: "output" },
      EvaluationCost: { access: { allOf: ["cost:view"] } },
      EvaluationInputs: { content: "input" },
      EvaluationDurationMs: "inherit",
      CarriedOver: "inherit",
      CreatedAt: "inherit",
      OccurredAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  experiment_run_results: defineTableCatalogue({
    sourceTable: "experiment_runs",
    access: { allOf: ["analytics:view", "experiments:view"] },
    columns: {
      ProjectionId: "inherit",
      TenantId: "inherit",
      RunId: "inherit",
      ExperimentId: "inherit",
      WorkflowVersionId: "inherit",
      Version: "inherit",
      Total: "inherit",
      Progress: "inherit",
      CompletedCount: "inherit",
      FailedCount: "inherit",
      TotalCost: { access: { allOf: ["cost:view"] } },
      TotalDurationMs: "inherit",
      AvgScoreBps: "inherit",
      PassRateBps: "inherit",
      Targets: { content: "output" },
      TotalScoreSum: "inherit",
      ScoreCount: "inherit",
      PassedCount: "inherit",
      GradedCount: "inherit",
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
      StartedAt: "inherit",
      FinishedAt: "inherit",
      StoppedAt: "inherit",
      LastProcessedEventId: "inherit",
      LastEventOccurredAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
      ExpectedTargetResults: "inherit",
      ExpectedEvaluatorResults: "inherit",
      Concurrency: "inherit",
    },
  }),
  gateway_budget_ledger: defineTableCatalogue({
    sourceTable: "gateway_budget_ledger_events",
    access: { allOf: ["analytics:view", "gatewayBudgets:view"] },
    columns: {
      TenantId: "inherit",
      BudgetId: "inherit",
      Scope: "inherit",
      ScopeId: "inherit",
      Window: "inherit",
      VirtualKeyId: "inherit",
      ProviderCredentialId: "inherit",
      GatewayRequestId: "inherit",
      AmountUSD: { access: { allOf: ["cost:view"] } },
      TokensInput: "inherit",
      TokensOutput: "inherit",
      TokensCacheRead: "inherit",
      TokensCacheWrite: "inherit",
      Model: "inherit",
      ProviderSlot: "inherit",
      DurationMS: "inherit",
      Status: "inherit",
      OccurredAt: "inherit",
      CreatedAt: "inherit",
      EventTimestamp: "inherit",
      ProviderKey: "inherit",
      AmountNanoUSD: { access: { allOf: ["cost:view"] } },
    },
  }),
  gateway_budget_totals: defineTableCatalogue({
    sourceTable: "gateway_budget_scope_totals",
    access: { allOf: ["analytics:view", "gatewayBudgets:view"] },
    columns: {
      TenantId: "inherit",
      Scope: "inherit",
      ScopeId: "inherit",
      Window: "inherit",
      PeriodStart: "inherit",
      BudgetId: "inherit",
      SpendUSD: { access: { allOf: ["cost:view"] } },
      TokensInput: "inherit",
      TokensOutput: "inherit",
      TokensCacheRead: "inherit",
      TokensCacheWrite: "inherit",
      RequestCount: "inherit",
      UpdatedAt: "inherit",
      SpendNanoUSD: { access: { allOf: ["cost:view"] } },
    },
  }),
  gateway_request_spend: defineTableCatalogue({
    sourceTable: "gateway_spend",
    access: { allOf: ["analytics:view", "gatewayUsage:view"] },
    columns: {
      TenantId: "inherit",
      GatewayRequestId: "inherit",
      OrganizationId: "inherit",
      VirtualKeyId: "inherit",
      PrincipalUserId: "inherit",
      EndUserId: "inherit",
      TraceId: "inherit",
      Model: "inherit",
      ProviderKey: "inherit",
      RequestType: "inherit",
      Status: "inherit",
      ErrorClass: "inherit",
      HttpStatus: "inherit",
      NeedsReconciliation: "inherit",
      SettleReason: "inherit",
      TokensInput: "inherit",
      TokensOutput: "inherit",
      TokensCacheRead: "inherit",
      TokensCacheWrite: "inherit",
      TokensReasoning: "inherit",
      CostNanoUSD: { access: { allOf: ["cost:view"] } },
      RateVersion: "inherit",
      Labels: "inherit",
      Metadata: { content: "output" },
      PodId: "inherit",
      PodSeq: "inherit",
      DurationMS: "inherit",
      OccurredAt: "inherit",
      Version: "inherit",
      CreatedAt: "inherit",
      LastEventOccurredAt: "inherit",
      EventTimestamp: "inherit",
      // Materialised from the free-form `Metadata` JSON (migration 00076).
      MetadataMap: { content: "output" },
      CharsInput: "inherit",
      AudioMS: "inherit",
      TokensCacheWrite1h: "inherit",
      TokensInputAudio: "inherit",
      TokensOutputAudio: "inherit",
      TokensInputImage: "inherit",
      TokensOutputImage: "inherit",
      ImageCount: "inherit",
      WebSearchRequests: "inherit",
    },
  }),
  governance_cost_restatements: defineTableCatalogue({
    sourceTable: "governance_cost_rollup_restatement_index",
    access: { allOf: ["analytics:view", "governanceCost:view"] },
    columns: {
      TenantId: "inherit",
      RestatementKey: "inherit",
      Day: "inherit",
      CostSource: { access: { allOf: ["cost:view"] } },
      IngestionSourceId: "inherit",
      Provider: "inherit",
      Model: "inherit",
      AgentId: "inherit",
      CurrencyCode: "inherit",
      RawActorId: "inherit",
      EventTimestamp: "inherit",
      _retention_days: "inherit",
    },
  }),
  governance_daily_cost_rollup: defineTableCatalogue({
    sourceTable: "governance_cost_rollup_1d",
    access: { allOf: ["analytics:view", "governanceCost:view"] },
    columns: {
      TenantId: "inherit",
      Day: "inherit",
      CostSource: { access: { allOf: ["cost:view"] } },
      IngestionSourceId: "inherit",
      Provider: "inherit",
      Model: "inherit",
      AgentId: "inherit",
      CurrencyCode: "inherit",
      RawActorId: "inherit",
      OrganizationId: "inherit",
      ExactOrEstimate: "inherit",
      AmountNanoUsd: { access: { allOf: ["cost:view"] } },
      AmountNanoMinor: { access: { allOf: ["cost:view"] } },
      TokensInput: "inherit",
      TokensOutput: "inherit",
      TokensCacheRead: "inherit",
      TokensCacheWrite: "inherit",
      RequestCount: "inherit",
      RevisionCount: "inherit",
      PreviousAmountNanoUsd: { access: { allOf: ["cost:view"] } },
      PulledItemsJson: { content: "output" },
      Version: "inherit",
      AppliedEventIds: "inherit",
      CreatedAt: "inherit",
      LastEventOccurredAt: "inherit",
      EventTimestamp: "inherit",
      RevisedAt: "inherit",
      LastObservedAt: "inherit",
      _retention_days: "inherit",
    },
  }),
  governance_hourly_kpis: defineTableCatalogue({
    sourceTable: "governance_kpis",
    access: { allOf: ["analytics:view", "governanceCost:view"] },
    columns: {
      TenantId: "inherit",
      SourceId: "inherit",
      HourBucket: "inherit",
      TraceId: "inherit",
      SourceType: "inherit",
      SpendUsd: { access: { allOf: ["cost:view"] } },
      PromptTokens: "inherit",
      CompletionTokens: "inherit",
      CreatedAt: "inherit",
      LastEventOccurredAt: "inherit",
    },
  }),
  governance_security_events: defineTableCatalogue({
    sourceTable: "governance_ocsf_events",
    access: { allOf: ["analytics:view", "complianceExport:view"] },
    columns: {
      TenantId: "inherit",
      OcsfSchemaVersion: "inherit",
      EventId: "inherit",
      TraceId: "inherit",
      SourceId: "inherit",
      SourceType: "inherit",
      ClassUid: "inherit",
      CategoryUid: "inherit",
      ActivityId: "inherit",
      TypeUid: "inherit",
      SeverityId: "inherit",
      EventTime: "inherit",
      ActorUserId: "inherit",
      ActorEmail: { content: "output" },
      ActorEnduserId: "inherit",
      ActionName: "inherit",
      TargetName: "inherit",
      AnomalyAlertId: "inherit",
      RawOcsfJson: { content: "output" },
      CreatedAt: "inherit",
      LastUpdatedAt: "inherit",
    },
  }),
  langy_conversation_messages: defineTableCatalogue({
    sourceTable: "langy_messages",
    access: { allOf: ["analytics:view", "langy:view"] },
    columns: {
      TenantId: "inherit",
      ConversationId: "inherit",
      MessageId: "inherit",
      Role: "inherit",
      Parts: { content: "output" },
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
    },
  }),
  langy_usage_events: defineTableCatalogue({
    sourceTable: "langy_analytics_events",
    access: { allOf: ["analytics:view", "langy:view"] },
    columns: {
      TenantId: "inherit",
      EventId: "inherit",
      EventType: "inherit",
      EventVersion: "inherit",
      AggregateId: "inherit",
      TurnId: "inherit",
      UserId: "inherit",
      Role: "inherit",
      ToolName: "inherit",
      Outcome: "inherit",
      Model: "inherit",
      DurationMs: "inherit",
      OccurredAt: "inherit",
      AcceptedAt: "inherit",
      ProjectedAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  ...LWQL_CLICKHOUSE_EVENT_TABLES.tables,
  legacy_log_records: defineTableCatalogue({
    sourceTable: "stored_log_records",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      ProjectionId: "inherit",
      TenantId: "inherit",
      TraceId: "inherit",
      SpanId: "inherit",
      TimeUnixMs: "inherit",
      SeverityNumber: "inherit",
      SeverityText: "inherit",
      Body: { content: "output" },
      Attributes: "inherit",
      ResourceAttributes: "inherit",
      ScopeName: "inherit",
      ScopeVersion: "inherit",
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  legacy_metric_records: defineTableCatalogue({
    sourceTable: "stored_metric_records",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      ProjectionId: "inherit",
      TenantId: "inherit",
      TraceId: "inherit",
      SpanId: "inherit",
      MetricName: "inherit",
      MetricUnit: "inherit",
      MetricType: "inherit",
      Value: "inherit",
      TimeUnixMs: "inherit",
      Attributes: "inherit",
      ResourceAttributes: "inherit",
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  log_ingestion_usage: defineTableCatalogue({
    sourceTable: "log_usage_estimates",
    access: { allOf: ["analytics:view", "organization:view"] },
    columns: {
      OrganizationId: "inherit",
      TenantId: "inherit",
      RecordId: "inherit",
      ProviderKind: "inherit",
      AcceptedAt: "inherit",
      AcceptedHour: "inherit",
      CanonicalSourceBytes: "inherit",
      WrittenAt: "inherit",
      DedupVersion: "inherit",
    },
  }),
  logs: defineTableCatalogue({
    sourceTable: "log_records",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      RecordId: "inherit",
      ResourceSchemaUrl: "inherit",
      ResourceAttributesJson: { content: "output" },
      ResourceAttributesFlatJson: { content: "output" },
      ResourceAttributeKeys: { content: "output" },
      ResourceDroppedAttributesCount: "inherit",
      ScopeSchemaUrl: "inherit",
      ScopeName: "inherit",
      ScopeVersion: "inherit",
      ScopeAttributesJson: { content: "output" },
      ScopeAttributeKeys: { content: "output" },
      ScopeDroppedAttributesCount: "inherit",
      WireTraceId: "inherit",
      WireSpanId: "inherit",
      CorrelationSource: "inherit",
      TimeUnixNano: "inherit",
      ObservedTimeUnixNano: "inherit",
      TimeUnixMs: "inherit",
      SeverityNumber: "inherit",
      SeverityText: "inherit",
      BodyType: "inherit",
      // Request or response content: `EventName`, not the column, says which.
      BodyJson: { content: ["input", "output", "tools"] },
      BodyText: { content: ["input", "output", "tools"] },
      AttributesJson: { content: ["input", "output", "tools"] },
      AttributesFlatJson: { content: ["input", "output", "tools"] },
      AttributeKeys: { content: "output" },
      DroppedAttributesCount: "inherit",
      Flags: "inherit",
      EventName: "inherit",
      ProviderKind: "inherit",
      ProviderEventKind: "inherit",
      ProviderEventSequence: { content: "output" },
      ProviderConversationId: "inherit",
      ProviderPromptId: "inherit",
      PiiRedactionLevel: "inherit",
      CanonicalPayload: { content: ["input", "output", "tools"] },
      OccurredAt: "inherit",
      AcceptedAt: "inherit",
      WrittenAt: "inherit",
      DedupVersion: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
      TraceId: { source: "CorrelationTraceId" },
      SpanId: { source: "CorrelationSpanId" },
      SessionId: { source: "ProviderSessionId" },
    },
  }),
  metric_ingestion_usage: defineTableCatalogue({
    sourceTable: "metric_usage_estimates",
    access: { allOf: ["analytics:view", "organization:view"] },
    columns: {
      OrganizationId: "inherit",
      TenantId: "inherit",
      PointId: "inherit",
      SeriesId: "inherit",
      MetricName: "inherit",
      AcceptedAt: "inherit",
      AcceptedHour: "inherit",
      CanonicalSourceBytes: "inherit",
      WrittenAt: "inherit",
      DedupVersion: "inherit",
    },
  }),
  metric_points: defineTableCatalogue({
    sourceTable: "metric_data_points",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      PointId: "inherit",
      SeriesId: "inherit",
      ResourceSchemaUrl: "inherit",
      ResourceAttributesJson: { content: "output" },
      ResourceAttributeKeys: { content: "output" },
      ScopeSchemaUrl: "inherit",
      ScopeName: "inherit",
      ScopeVersion: "inherit",
      ScopeAttributesJson: { content: "output" },
      ScopeAttributeKeys: { content: "output" },
      MetricName: "inherit",
      MetricDescription: { content: "output" },
      MetricUnit: "inherit",
      MetricKind: "inherit",
      AggregationTemporality: "inherit",
      IsMonotonic: "inherit",
      PointAttributesJson: { content: "output" },
      PointAttributeKeys: { content: "output" },
      StartTimeUnixNano: "inherit",
      TimeUnixNano: "inherit",
      TimeUnixMs: "inherit",
      Flags: "inherit",
      ValueType: "inherit",
      ValueInt: "inherit",
      ValueDouble: "inherit",
      Count: "inherit",
      Sum: "inherit",
      Min: "inherit",
      Max: "inherit",
      ExplicitBounds: "inherit",
      BucketCounts: "inherit",
      ExponentialScale: "inherit",
      ExponentialZeroThreshold: "inherit",
      ZeroCount: "inherit",
      PositiveOffset: "inherit",
      PositiveBucketCounts: "inherit",
      NegativeOffset: "inherit",
      NegativeBucketCounts: "inherit",
      SummaryQuantilesJson: { content: "output" },
      // Both, as `logs.CanonicalPayload`: the validator gates a bare name catalogue-wide.
      CanonicalPayload: { content: ["input", "output", "tools"] },
      OccurredAt: "inherit",
      AcceptedAt: "inherit",
      WrittenAt: "inherit",
      DedupVersion: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  metric_rollups: defineTableCatalogue({
    sourceTable: "metric_time_rollups",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      SeriesId: "inherit",
      MetricName: "inherit",
      MetricUnit: "inherit",
      MetricKind: "inherit",
      AggregationTemporality: "inherit",
      IsMonotonic: "inherit",
      BucketStart: "inherit",
      BucketEnd: "inherit",
      GaugeLast: "inherit",
      Min: "inherit",
      Max: "inherit",
      Sum: "inherit",
      Count: "inherit",
      ExplicitBounds: "inherit",
      BucketCounts: "inherit",
      ExponentialScale: "inherit",
      ExponentialZeroThreshold: "inherit",
      ZeroCount: "inherit",
      PositiveOffset: "inherit",
      PositiveBucketCounts: "inherit",
      NegativeOffset: "inherit",
      NegativeBucketCounts: "inherit",
      ResetCount: "inherit",
      GapCount: "inherit",
      SourcePointCount: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  metric_series_definitions: defineTableCatalogue({
    sourceTable: "metric_series",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      SeriesId: "inherit",
      ResourceSchemaUrl: "inherit",
      ResourceAttributesJson: { content: "output" },
      ResourceAttributeKeys: { content: "output" },
      ScopeSchemaUrl: "inherit",
      ScopeName: "inherit",
      ScopeVersion: "inherit",
      ScopeAttributesJson: { content: "output" },
      ScopeAttributeKeys: { content: "output" },
      MetricName: "inherit",
      MetricDescription: { content: "output" },
      MetricUnit: "inherit",
      MetricKind: "inherit",
      AggregationTemporality: "inherit",
      IsMonotonic: "inherit",
      PointAttributesJson: { content: "output" },
      PointAttributeKeys: { content: "output" },
      LastSeenAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
  objects: defineTableCatalogue({
    sourceTable: "stored_objects",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      id: "inherit",
      purpose: "inherit",
      owner_kind: "inherit",
      owner_id: "inherit",
      media_type: "inherit",
      size_bytes: "inherit",
      sha256: "inherit",
      storage_uri: "inherit",
      created_at: "inherit",
      inserted_at: "inherit",
      TenantId: { source: "project_id" },
    },
  }),
  session_metrics: defineTableCatalogue({
    sourceTable: "session_metric_series",
    access: { allOf: ["analytics:view", "traces:view"] },
    columns: {
      TenantId: "inherit",
      SessionId: "inherit",
      SeriesId: "inherit",
      MetricName: "inherit",
      MetricUnit: "inherit",
      Agent: "inherit",
      Attributes: "inherit",
      Value: "inherit",
      DataPointCount: "inherit",
      AsOf: "inherit",
      UpdatedAt: "inherit",
      _retention_days: "inherit",
    },
  }),
  simulation_metric_rollups: defineTableCatalogue({
    sourceTable: "simulation_run_metrics_rollup",
    access: { allOf: ["analytics:view", "scenarios:view"] },
    columns: {
      TenantId: "inherit",
      ScenarioRunId: "inherit",
      TraceId: "inherit",
      TotalCost: { access: { allOf: ["cost:view"] } },
      RoleCosts: { access: { allOf: ["cost:view"] } },
      RoleLatencies: "inherit",
      OccurredAt: "inherit",
      PartitionMonth: "inherit",
    },
  }),
  simulation_trace_metrics: defineTableCatalogue({
    sourceTable: "simulation_run_metrics",
    access: { allOf: ["analytics:view", "scenarios:view"] },
    columns: {
      TenantId: "inherit",
      ScenarioRunId: "inherit",
      TraceId: "inherit",
      TotalCost: { access: { allOf: ["cost:view"] } },
      RoleCosts: { access: { allOf: ["cost:view"] } },
      RoleLatencies: "inherit",
      OccurredAt: "inherit",
      EventId: "inherit",
    },
  }),
  test_suite_runs: defineTableCatalogue({
    sourceTable: "suite_runs",
    access: { allOf: ["analytics:view", "scenarios:view"] },
    columns: {
      ProjectionId: "inherit",
      TenantId: "inherit",
      SuiteRunId: "inherit",
      BatchRunId: "inherit",
      ScenarioSetId: "inherit",
      SuiteId: "inherit",
      Version: "inherit",
      Status: "inherit",
      Total: "inherit",
      StartedCount: "inherit",
      CompletedCount: "inherit",
      FailedCount: "inherit",
      Progress: "inherit",
      PassRateBps: "inherit",
      PassedCount: "inherit",
      GradedCount: "inherit",
      // Run-view plumbing (the runs a capped suite run holds back), not an analytics fact.
      HeldBackRuns: "omit",
      CreatedAt: "inherit",
      UpdatedAt: "inherit",
      StartedAt: "inherit",
      FinishedAt: "inherit",
      LastEventOccurredAt: "inherit",
      _retention_days: "inherit",
      _size_bytes: "inherit",
    },
  }),
});

/** The whole LangWatchQL catalogue: every view a statement may name, and who may read it. */
export const LWQL_CATALOG = defineLwqlCatalog({
  ...LWQL_CLICKHOUSE_CATALOGUE,
  ...LWQL_POSTGRES_CATALOGUE,
});

/**
 * The column every LangWatchQL dataset names its owning tenant with. The fact tables because
 * that is their column, the PostgreSQL-engine tables because the approved view renamed the
 * application's `projectId` to match.
 */
export const TENANT_COLUMN = "TenantId";

/** A view's catalogue table, by the view name a statement uses. */
function catalogueTable(view: string): LwqlTableCatalogue {
  const tables: LwqlCatalogue = LWQL_CLICKHOUSE_CATALOGUE;
  const table = tables[view];
  if (table === undefined) throw new Error(`lwql view "${view}" has no catalogue table`);
  return table;
}

/** A hand-written view, gated as its catalogue table says. */
function handWrittenView(view: UngatedViewDefinition): LangWatchQLViewDefinition {
  return withCatalogueGates({ view, table: catalogueTable(view.name) });
}

/**
 * One derived view: its catalogue table decides the source, the exposed names and the gates;
 * `joinKeys` reaching another view are stated here.
 */
function clickhouseView(view: string, joinKeys?: readonly string[]): LangWatchQLViewDefinition {
  const table = catalogueTable(view);
  const exposed = exposedCatalogueColumns({ table });
  return defineCatalogTable(table.sourceTable, {
    ...CLICKHOUSE_OVERRIDES[table.sourceTable],
    name: view,
    ...(joinKeys ? { joinKeys } : {}),
    aliases: Object.fromEntries(
      exposed.filter((column) => column.name !== column.source).map((c) => [c.name, c.source]),
    ),
    skipColumns: Object.fromEntries(
      Object.entries(table.columns)
        .filter(([, entry]) => entry === "omit")
        .map(([name]) => [name, "omitted by the catalogue"]),
    ),
    columnGates: catalogueColumnGates({ table }),
  });
}

/**
 * LangWatchQL schema, ClickHouse facts then PostgreSQL entities/dimensions, in publish order --
 * one catalog since residence is a dataset property; only provisioning generators ask an
 * entry's residence. Generations/sessions stay unexposed: derived from spans/traces, not mapped.
 */
export const LWQL_VIEW_CATALOG: readonly LangWatchQLViewDefinition[] = [
  handWrittenView(TRACES),
  handWrittenView(SPANS),
  handWrittenView(SPAN_METRICS),
  handWrittenView(EVALUATIONS),
  handWrittenView(SIMULATIONS),
  handWrittenView(TRACE_METRICS),
  handWrittenView(TRACE_METRICS_BY_MINUTE),
  handWrittenView(MODEL_USAGE_BY_MINUTE),
  handWrittenView(EVALUATION_METRICS),
  handWrittenView(EVALUATION_METRICS_BY_MINUTE),
  handWrittenView(TRACE_EVALUATION_METRICS),
  handWrittenView(TRACE_EVALUATION_CHECKS),
  handWrittenView(CONVERSATIONS),
  handWrittenView(CODING_AGENT_SESSIONS),
  handWrittenView(CODING_AGENT_SESSION_EVENTS),
  handWrittenView(CODING_TOOL_RESULTS),
  handWrittenView(JUDGMENTS),
  // ClickHouse derived views — opt-in, one explicit entry per source table.
  clickhouseView("billing_events", ["TenantId", "OrganizationId", "EventId"]),
  clickhouseView("coding_trace_sessions", ["TenantId", "TraceId", "SessionId"]),
  clickhouseView("trace_platform_labels", ["TenantId", "TraceId"]),
  clickhouseView("dspy_optimizer_steps", [
    "TenantId",
    "ExperimentId",
    "RunId",
    "WorkflowVersionId",
  ]),
  clickhouseView("experiment_items", [
    "TenantId",
    "ProjectionId",
    "RunId",
    "ExperimentId",
    "TraceId",
  ]),
  clickhouseView("experiment_run_results", [
    "TenantId",
    "ProjectionId",
    "RunId",
    "ExperimentId",
    "WorkflowVersionId",
  ]),
  clickhouseView("gateway_budget_ledger", [
    "TenantId",
    "BudgetId",
    "ScopeId",
    "VirtualKeyId",
    "GatewayRequestId",
  ]),
  clickhouseView("gateway_budget_totals", [
    "TenantId",
    "Scope",
    "ScopeId",
    "Window",
    "PeriodStart",
    "BudgetId",
  ]),
  clickhouseView("gateway_request_spend", [
    "TenantId",
    "GatewayRequestId",
    "OrganizationId",
    "VirtualKeyId",
    "TraceId",
  ]),
  clickhouseView("governance_cost_restatements", [
    "TenantId",
    "IngestionSourceId",
    "AgentId",
    "RawActorId",
  ]),
  clickhouseView("governance_daily_cost_rollup", [
    "TenantId",
    "IngestionSourceId",
    "AgentId",
    "RawActorId",
    "OrganizationId",
  ]),
  clickhouseView("governance_hourly_kpis", ["TenantId", "SourceId", "TraceId"]),
  clickhouseView("governance_security_events", ["TenantId", "EventId", "TraceId", "SourceId"]),
  clickhouseView("langy_conversation_messages", ["TenantId"]),
  clickhouseView("langy_usage_events", ["TenantId", "EventId", "AggregateId"]),
  ...Object.keys(LWQL_CLICKHOUSE_EVENT_TABLES.tables).map((view) =>
    clickhouseView(view, LWQL_CLICKHOUSE_EVENT_TABLES.joinKeys[view]),
  ),
  clickhouseView("legacy_log_records", ["TenantId", "ProjectionId", "TraceId", "SpanId"]),
  clickhouseView("legacy_metric_records", ["TenantId", "ProjectionId", "TraceId", "SpanId"]),
  clickhouseView("log_ingestion_usage", ["TenantId", "OrganizationId", "RecordId"]),
  clickhouseView("logs", ["TenantId", "TraceId", "SpanId"]),
  clickhouseView("metric_ingestion_usage", ["TenantId", "OrganizationId", "PointId", "SeriesId"]),
  clickhouseView("metric_points", ["TenantId", "PointId", "SeriesId"]),
  clickhouseView("metric_rollups", ["TenantId", "SeriesId"]),
  clickhouseView("metric_series_definitions", ["TenantId", "SeriesId"]),
  clickhouseView("objects", ["TenantId"]),
  clickhouseView("session_metrics", ["TenantId", "SessionId", "SeriesId"]),
  clickhouseView("simulation_metric_rollups", ["TenantId", "ScenarioRunId", "TraceId"]),
  clickhouseView("simulation_trace_metrics", ["TenantId", "ScenarioRunId", "TraceId", "EventId"]),
  clickhouseView("test_suite_runs", ["TenantId", "ProjectionId"]),
  // Deliberately excluded (absent = unqueryable), see specs/lwql/catalog-inclusion.feature:
  // the *_mv materialised-view objects, the *_id_index tables (read plumbing that maps an id to
  // its time range, dev/docs/plans/id-index-2026-10-10.md), goose_db_version (tooling, no tenant
  // column), instant_eval_runs (read through the runs API), lwql_api_key_tenant_map
  // (access-control plumbing the row policy reads) and trace_removals (read only by the views).
  ...LWQL_POSTGRES_CATALOG,
];

/** Looks a view up by the name a caller writes. */
export function pickLwqlViewByName(name: string): LangWatchQLViewDefinition | undefined {
  return LWQL_VIEW_CATALOG.find((view) => view.name === name);
}
