import { authzPermissionSchema, type AuthzPermission } from "@langwatch/authorization";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { LangWatchQLTimeWindow } from "./analytics.lwql-time-window.ts";
import type {
  LangWatchQLAcceptedStatement,
  LangWatchQLAppFunctionCall,
} from "./langwatch-ql-app-functions.ts";

/** One column in a LangWatchQL result. */
const langWatchQLColumnSchemaDefinition = z
  .object({
    name: z.string(),
    type: z.string(),
  })
  .strict();
export interface LangWatchQLColumnSchema extends Named<typeof langWatchQLColumnSchemaDefinition> {}
export const langWatchQLColumnSchema: LangWatchQLColumnSchema = langWatchQLColumnSchemaDefinition;
export type LangWatchQLColumn = z.infer<typeof langWatchQLColumnSchema>;

/** Query cost and returned-row accounting from the backend. */
const langWatchQLStatisticsSchemaDefinition = z
  .object({
    elapsedMs: z.number(),
    rowsRead: z.number(),
    bytesRead: z.number(),
    rowsReturned: z.number(),
  })
  .strict();
export interface LangWatchQLStatisticsSchema extends Named<
  typeof langWatchQLStatisticsSchemaDefinition
> {}
export const langWatchQLStatisticsSchema: LangWatchQLStatisticsSchema =
  langWatchQLStatisticsSchemaDefinition;
export type LangWatchQLStatistics = z.infer<typeof langWatchQLStatisticsSchema>;

export const LWQL_DIAGNOSTIC_CODES = [
  "MULTI_PROJECT_RESULT",
  "POSSIBLE_FANOUT",
  "UNBOUNDED_TIME_RANGE",
  "MISSING_TIME_BUCKETS",
  "INCOMPLETE_COMPARISON_PERIOD",
  "APP_FUNCTION_VALUE_TRUNCATED",
  "APP_FUNCTION_UNRESOLVED_KEYS",
  "APP_FUNCTION_RESULT_TRUNCATED",
  "INSTANT_EVAL_SKIPPED",
  "SHARE_WINDOW_LIMITED",
  "SOURCES_IGNORED",
  "GRANULARITY_COARSENED",
  "SLOW_QUERY",
] as const;
export const langWatchQLDiagnosticCodeSchema = z.enum(LWQL_DIAGNOSTIC_CODES);
export type LangWatchQLDiagnosticCode = z.infer<typeof langWatchQLDiagnosticCodeSchema>;

/** A non-fatal note attached to a completed result. */
const langWatchQLDiagnosticSchemaDefinition = z
  .object({
    code: langWatchQLDiagnosticCodeSchema,
    message: z.string(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export interface LangWatchQLDiagnosticSchema extends Named<
  typeof langWatchQLDiagnosticSchemaDefinition
> {}
export const langWatchQLDiagnosticSchema: LangWatchQLDiagnosticSchema =
  langWatchQLDiagnosticSchemaDefinition;
export type LangWatchQLDiagnostic = z.infer<typeof langWatchQLDiagnosticSchema>;

/**
 * How much of the data a query reads is present, so a widget never shows missing as zero.
 * @see modules/analytics/specs/analytics-query-completeness.feature
 */
const queryCompletenessSchemaDefinition = z.object({
  /** complete: every field fully present; partial: some field or price missing on some rows;
   *  missing: a field the query needs is on no row; no_traffic: no rows in the window at all. */
  state: z.enum(["complete", "partial", "missing", "no_traffic"]),
  /** What `total` counts: the rows of the view the query reads ("traces", "spans",
   *  "evaluations"). */
  unit: z.string(),
  total: z.number(),
  /** One entry per nullable field the query reads, with how many of `total` carry it. */
  fields: z.array(z.object({ field: z.string(), label: z.string(), present: z.number() })),
  /** Only when the query follows the board granularity: EVERY bucket in the window, empty ones
   *  with n 0. */
  buckets: z.array(z.object({ start: z.string(), n: z.number() })).optional(),
  /** Only when the query reads cost: rows with at least one unpriced span, and those models. */
  unpriced: z.object({ count: z.number(), models: z.array(z.string()) }).optional(),
});
export interface QueryCompletenessSchema extends Named<typeof queryCompletenessSchemaDefinition> {}
export const queryCompletenessSchema: QueryCompletenessSchema = queryCompletenessSchemaDefinition;
export type QueryCompleteness = z.infer<typeof queryCompletenessSchema>;
export type QueryCompletenessState = QueryCompleteness["state"];

/**
 * Every placeholder the statement declares, by its SQL name, with the value the run bound, plus
 * the `period` it followed. A flat map, so the SQL name is the key an agent already knows. Never
 * holds a protection or a key (permissions stay server-side).
 */
const langWatchQLRunParamsSchemaDefinition = z.record(z.string(), z.unknown());
export interface LangWatchQLRunParamsSchema extends Named<
  typeof langWatchQLRunParamsSchemaDefinition
> {}
export const langWatchQLRunParamsSchema: LangWatchQLRunParamsSchema =
  langWatchQLRunParamsSchemaDefinition;
export type LangWatchQLRunParams = z.infer<typeof langWatchQLRunParamsSchema>;

/** The complete result envelope returned by the query transport. */
const langWatchQLQueryResultSchemaDefinition = z
  .object({
    columns: z.array(langWatchQLColumnSchema).readonly(),
    rows: z.array(z.record(z.string(), z.unknown())).readonly(),
    statistics: langWatchQLStatisticsSchema,
    diagnostics: z.array(langWatchQLDiagnosticSchema).readonly(),
    followsTimeWindow: z.boolean(),
    followsGranularity: z.boolean(),
    granularitySeconds: z.number().optional(),
    coarsenedFromSeconds: z.number().optional(),
    /** Absent when the run had no time window or read no catalogued view, and on a failure. */
    completeness: queryCompletenessSchema.optional(),
    /** What the run was bound to; absent on a pass and on a failure. */
    params: langWatchQLRunParamsSchema.optional(),
  })
  .strict();
export interface LangWatchQLQueryResultSchema extends Named<
  typeof langWatchQLQueryResultSchemaDefinition
> {}
export const langWatchQLQueryResultSchema: LangWatchQLQueryResultSchema =
  langWatchQLQueryResultSchemaDefinition;
export type LangWatchQLQueryResult = z.infer<typeof langWatchQLQueryResultSchema>;

/**
 * A gate the schema publishes: captured content, a registry permission, or `costs`, which is
 * published beside `cost:view` so a reader of main's schema keeps its meaning.
 */
const langWatchQLGateSchemaDefinition = z.union([
  z.enum(["input", "output", "tools", "restricted", "costs"]),
  authzPermissionSchema,
]);
export interface LangWatchQLGateSchema extends Named<typeof langWatchQLGateSchemaDefinition> {}
export const langWatchQLGateSchema: LangWatchQLGateSchema = langWatchQLGateSchemaDefinition;
export type LangWatchQLGate = z.infer<typeof langWatchQLGateSchema>;

const langWatchQLSchemaColumnSchemaDefinition = z
  .object({
    name: z.string(),
    type: z.string(),
    description: z.string(),
    unit: z.string().nullable(),
    gates: z.array(langWatchQLGateSchema).readonly(),
    available: z.boolean(),
  })
  .strict();
export interface LangWatchQLSchemaColumnSchema extends Named<
  typeof langWatchQLSchemaColumnSchemaDefinition
> {}
export const langWatchQLSchemaColumnSchema: LangWatchQLSchemaColumnSchema =
  langWatchQLSchemaColumnSchemaDefinition;
export type LangWatchQLSchemaColumn = z.infer<typeof langWatchQLSchemaColumnSchema>;

const langWatchQLSchemaDatasetSchemaDefinition = z
  .object({
    name: z.string(),
    description: z.string(),
    grain: z.string(),
    joinKeys: z.array(z.string()).readonly(),
    /**
     * Filter on this to prune partitions, or `null` for a view with no temporal
     * column. Explicitly `null` rather than absent, like `unit`, so a consumer
     * can tell "this view has no time column" from an older API.
     */
    timeColumn: z.string().nullable(),
    freshness: z.string(),
    columns: z.array(langWatchQLSchemaColumnSchema).readonly(),
    exampleSql: z.string(),
  })
  .strict();
export interface LangWatchQLSchemaDatasetSchema extends Named<
  typeof langWatchQLSchemaDatasetSchemaDefinition
> {}
export const langWatchQLSchemaDatasetSchema: LangWatchQLSchemaDatasetSchema =
  langWatchQLSchemaDatasetSchemaDefinition;
export type LangWatchQLSchemaDataset = z.infer<typeof langWatchQLSchemaDatasetSchema>;

/** One app function as the schema endpoint publishes it. */
const langWatchQLSchemaAppFunctionSchemaDefinition = z
  .object({
    name: z.string(),
    /** `conversation_bounded(thread_key, max_tokens, until_trace_id)`. */
    signature: z.string(),
    description: z.string(),
    /** ClickHouse type of the hydrated column, which the result re-declares. */
    returns: z.string(),
    /** `json` for a payload a consumer should parse back, `text` for prose. */
    encoding: z.string(),
    /** What the first argument names, which is what the cap counts. */
    keyKind: z.string(),
    /**
     * Whether the value is read from a trace or judged by a model: the two
     * cost different things, a read against a metered classification per row.
     */
    kind: z.enum(["extraction", "eval"]),
    /** How many distinct keys of that kind one run may read. */
    cap: z.number().int().positive(),
    /** Permissions that must all be held to call it. Empty for an ungated one. */
    gates: z.array(langWatchQLGateSchema).readonly(),
    available: z.boolean(),
    exampleSql: z.string(),
  })
  .strict();
export interface LangWatchQLSchemaAppFunctionSchema extends Named<
  typeof langWatchQLSchemaAppFunctionSchemaDefinition
> {}
export const langWatchQLSchemaAppFunctionSchema: LangWatchQLSchemaAppFunctionSchema =
  langWatchQLSchemaAppFunctionSchemaDefinition;
export type LangWatchQLSchemaAppFunction = z.infer<typeof langWatchQLSchemaAppFunctionSchema>;

const langWatchQLSchemaDefinition = z
  .object({
    database: z.string(),
    /** Every function name a query may call, equal to the validator's allowlist. */
    functions: z.array(z.string()).readonly(),
    views: z.array(langWatchQLSchemaDatasetSchema).readonly(),
    /** Last, so every field a consumer already read keeps the position it had. */
    appFunctions: z.array(langWatchQLSchemaAppFunctionSchema).readonly(),
  })
  .strict();
/** Named apart from the `LangWatchQLSchema` data type below, which it infers. */
export interface LangWatchQLZodSchema extends Named<typeof langWatchQLSchemaDefinition> {}
export const langWatchQLSchema: LangWatchQLZodSchema = langWatchQLSchemaDefinition;
export type LangWatchQLSchema = z.infer<typeof langWatchQLSchema>;

const MIN_UTC_YEAR = 0;
const MAX_UTC_YEAR = 9999;
const lwqlTimeWindowBound = z
  .union([z.string(), z.number(), z.date()])
  .pipe(z.coerce.date())
  .refine(
    (value) => {
      const year = value.getUTCFullYear();
      return year >= MIN_UTC_YEAR && year <= MAX_UTC_YEAR;
    },
    { message: `UTC year must be between ${MIN_UTC_YEAR} and ${MAX_UTC_YEAR}.` },
  )
  .transform((value) => value.toISOString());

export const lwqlTimeWindowSchema: z.ZodType<LangWatchQLTimeWindow> = z
  .object({
    start: lwqlTimeWindowBound,
    end: lwqlTimeWindowBound,
  })
  .strict();
/**
 * Deliberately NOT a second `LangWatchQLTimeWindow`: that name belongs to the import-free
 * `./analytics.lwql-time-window` the browser loads; this only adds the zod validator. The
 * schema's type annotation above stops the two drifting -- a mismatch fails to compile here.
 */

/** The tenant identity a restricted LangWatchQL execution runs as. */
export type LangWatchQLCaller = Readonly<{
  /** Project id is used for audit logging; the database enforces tenant isolation. */
  id: string;
  /** Project-scoped secret hashed into the restricted tenant capability. */
  lwqlKey: string;
}>;

/**
 * The catalogue permissions a caller holds at one scope, as authz answered them. Every table and
 * column the catalogue declares resolves from this set; an absent permission reads as denied.
 */
export type LangWatchQLCatalogueAccess = Readonly<{ permissions: readonly AuthzPermission[] }>;

/** The caller-specific gates the LangWatchQL catalog understands. */
export type LangWatchQLProtections = Readonly<{
  canSeeCosts?: boolean | null;
  canSeeCapturedInput?: boolean | null;
  canSeeCapturedOutput?: boolean | null;
  /**
   * Per data-privacy category beyond input and output. An absent `tools` entry reads as visible,
   * as on span reads, so a producer must name `tools` with `canSee: false` to restrict it.
   */
  contentCategories?: LangWatchQLContentCategories | null;
  /**
   * The custom attributes a data-privacy rule hides from this caller, as the rules' own patterns
   * (`*` matches any run of characters). Absent when none is hidden.
   */
  hiddenAttributes?: readonly string[];
  catalogue: LangWatchQLCatalogueAccess;
  /** The privacy policy could not be read, so content is hidden for now, not by a rule. */
  isContentPolicyUnreadable?: boolean;
}>;

/** Whether the caller may see the content a project captured beyond its input and output. */
export type LangWatchQLContentCategories = Readonly<{
  tools?: Readonly<{ canSee: boolean }> | null;
  /**
   * What a rule can hide beyond input, output and tools: the system prompt and the attributes a
   * custom rule restricts. An absent entry reads as visible too, so a producer names it.
   */
  restricted?: Readonly<{ canSee: boolean }> | null;
}>;

/**
 * Who a session-authenticated restricted execution runs as, plus what that member may see.
 * Dashboard reads both off `AnalyticsApi` rather than resolving either itself, so a chart and
 * the workbench agree on one caller's protections.
 */
export type LangWatchQLRunCaller = Readonly<{
  project: LangWatchQLCaller;
  protections: LangWatchQLProtections;
}>;

/** How a surface handles a saved chart whose requested period exceeds its bucket budget. */
export type LangWatchQLBudgetOverflowMode = "refuse" | "coarsen";

/** The requesting surface's trusted context for running a restricted query. */
export type LangWatchQLRunContext = Readonly<{
  project: LangWatchQLCaller;
  protections: LangWatchQLProtections;
  timeWindow?: LangWatchQLTimeWindow;
  granularitySeconds?: number;
  onBudgetOverflow?: LangWatchQLBudgetOverflowMode;
  /** The reader's IANA zone for `{dashboard_context_timezone:String}`; UTC when absent. */
  timeZone?: string;
  /** A widget query's sources (AC200), `null` for its default; the default when absent. */
  sources?: RunSources;
  /** The projects a card names (AC207); absent, the board's project. */
  projects?: readonly string[] | "all";
  /** The member a card's named projects are checked for; absent, none may be named. */
  userId?: string;
  /** The caller's request, as main's query took it: a hang-up stops judging (eval-functions). */
  signal?: AbortSignal;
  /**
   * Who ran it, for its log line and metrics, and the widget its kept eval results name
   * (ADR-189); it never changes what the query reads.
   */
  telemetry?: LangWatchQLRunTelemetry;
  /**
   * Set only by a service's own fixed statement that needs no period, with why; never by a
   * transport. Lets it read a view `release_lwql_require_time_bound` would refuse unbounded.
   */
  timeBoundExemption?: Readonly<{ reason: string }>;
  /**
   * Set only by a background job, never by a transport: automation's value alert sweep and the
   * insights run's board check. The run counts against that job's own window for the project, not
   * the members' per-minute one, so neither can starve the other (actions.md 6.10).
   */
  rateBudget?: LangWatchQLRateBudget;
}>;

/** The per-project windows a run may count against besides the members' one. */
export const LWQL_RATE_BUDGETS = [
  "alert_sweep",
  "backfill",
  "backfill_preview",
  "insight_board_check",
] as const;
export type LangWatchQLRateBudget = (typeof LWQL_RATE_BUDGETS)[number];
/** Statements the value alert sweep may run per project per minute, apart from members'. */
export const LWQL_ALERT_SWEEP_PER_MINUTE = 30;
/** Statements the insights board check may run per project per minute, apart from members'. */
export const LWQL_INSIGHT_BOARD_CHECK_PER_MINUTE = 30;
/** Passes a backfill may run per project per minute, apart from members' and live ones. */
export const LWQL_BACKFILL_PER_MINUTE = 30;
/** Passes the previews of backfills may run per project per minute; one takes up to ten. */
export const LWQL_BACKFILL_PREVIEW_PER_MINUTE = 60;

/**
 * The door a run came in by, named by the server and never by the browser: the `caller` of its
 * log line and the one label its metrics split by besides the outcome.
 * @see modules/dashboard/specs/dashboards-telemetry.feature
 */
export const LWQL_TELEMETRY_CALLERS = [
  "dashboard_widget",
  "workbench",
  "rest_api",
  "cli",
  "mcp",
  "langy",
  "saved_chart",
  "source_presence",
  "insight_run",
] as const;
/** One door a run can come in by. */
export type LangWatchQLTelemetryCaller = (typeof LWQL_TELEMETRY_CALLERS)[number];

/** Where a run came from, as its log line records it. The ids never become metric labels. */
export type LangWatchQLRunTelemetry = Readonly<{
  caller: LangWatchQLTelemetryCaller;
  dashboardId?: string;
  widgetId?: string;
  templateId?: string;
}>;

/** Input shared by every restricted LangWatchQL execution surface. */
export type LangWatchQLExecuteInput = LangWatchQLRunContext &
  Readonly<{
    sql: string;
    parameters?: Readonly<Record<string, unknown>>;
  }>;

/** The key columns a pass may select beside `TraceId`, when the statement projects them. */
export const LWQL_PASS_KEY_COLUMNS = [
  "ThreadId",
  "SpanId",
  "OccurredAt",
  "ConversationId",
] as const;
export const langWatchQLPassKeyColumnSchema = z.enum(LWQL_PASS_KEY_COLUMNS);
export type LangWatchQLPassKeyColumn = z.infer<typeof langWatchQLPassKeyColumnSchema>;

export function isLangWatchQLPassKeyColumn(name: string): name is LangWatchQLPassKeyColumn {
  return langWatchQLPassKeyColumnSchema.validate(name);
}

/** The parameters a pass binds itself: its key cursor and its sample's bucket count. */
export const LWQL_PASS_AFTER_TRACE_PARAMETER = "instant_eval_after_trace_id";
export const LWQL_PASS_AFTER_SPAN_PARAMETER = "instant_eval_after_span_id";
export const LWQL_PASS_SAMPLE_BUCKET_PARAMETER = "instant_eval_buckets";
export const LWQL_PASS_NEWEST_SINCE_PARAMETER = "lwql_pass_newest_since_ms";

/** The parameter a newest-first pass ends its window at. */
export const LWQL_PASS_NEWEST_UNTIL_PARAMETER = "lwql_pass_newest_until_ms";

/** The column a statement outputs its rows' time under, for a `newest` pass to order by. */
export const LWQL_PASS_ROW_TIME_COLUMN = "lwql_row_time";

const passRowCountSchema = z.number().int().positive();
const passKeyColumnsSchema = z.array(langWatchQLPassKeyColumnSchema).readonly();

/**
 * The fixed wrappers Analytics composes around an accepted statement, by kind. A caller names
 * one and never writes the wrapper's SQL.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */
const langWatchQLPassSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("probe") }).strict(),
  z.object({ kind: z.literal("count"), limit: passRowCountSchema }).strict(),
  z
    .object({
      kind: z.literal("keys"),
      keyColumns: passKeyColumnsSchema,
      limit: passRowCountSchema,
      after: z.object({ traceId: z.string(), spanId: z.string().nullable() }).strict().optional(),
      /** "spread" pages in the row ids' hash order: any prefix is an even, stable sample. */
      order: z.literal("spread").optional(),
      /**
       * The newest traces first, one row each, of those since this time (epoch milliseconds) by
       * the trace's own time. One page: it takes no cursor.
       */
      newestSinceMs: z.number().int().nonnegative().optional(),
      /** With `newestSinceMs`: only the traces before this time. */
      newestUntilMs: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      /** The newest traces, each once, by the time the statement outputs as `lwql_row_time`. */
      kind: z.literal("newest"),
      limit: passRowCountSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("sample"),
      keyColumns: passKeyColumnsSchema,
      limit: passRowCountSchema,
      buckets: passRowCountSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("page"),
      traceIds: z.array(z.string()).readonly(),
      // A grouped view keys a row by a trace it cannot filter below its GROUP BY; its key can.
      conversationIds: z.array(z.string()).readonly().optional(),
    })
    .strict(),
]);
export interface LangWatchQLPassSchema extends Named<typeof langWatchQLPassSchemaDefinition> {}
export const langWatchQLPassSchema: LangWatchQLPassSchema = langWatchQLPassSchemaDefinition;
export type LangWatchQLPass = z.infer<typeof langWatchQLPassSchema>;

/**
 * The caller's answer to whether this project may call an eval function. Instant Evals owns
 * that rule (flag, licence, opt-in) and states it on every pass; there is no default, so a
 * caller that does not know says false. @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
const langWatchQLEvalAnswerSchemaDefinition = z
  .object({ isInstantEvalsEnabled: z.boolean() })
  .strict()
  .readonly();
export interface LangWatchQLEvalAnswerSchema extends Named<
  typeof langWatchQLEvalAnswerSchemaDefinition
> {}
export const langWatchQLEvalAnswerSchema: LangWatchQLEvalAnswerSchema =
  langWatchQLEvalAnswerSchemaDefinition;
export type LangWatchQLEvalAnswer = z.infer<typeof langWatchQLEvalAnswerSchema>;

/**
 * A lower time bound a pass puts on every view its statement reads, for a stored statement that
 * carries none: each view keeps the rows from `fromMs` (epoch milliseconds) on its time column.
 */
export type LangWatchQLPassWindow = Readonly<{ fromMs: number }>;

/** A statement re-validated by the full policy, then run inside the wrapper its pass names. */
export type LangWatchQLPassInput = Pick<
  LangWatchQLExecuteInput,
  "project" | "protections" | "sql" | "parameters"
> &
  Readonly<{
    pass: LangWatchQLPass;
    window?: LangWatchQLPassWindow;
    /** Binds the statement's period parameters, as a dashboard's window binds them (ADR-261). */
    timeWindow?: LangWatchQLTimeWindow;
  }> &
  LangWatchQLEvalAnswer;

/**
 * One restricted execution over a SET of projects — every project an API key may read. Their
 * secrets become the tenant-capability set, so the query reads the union of their rows; an
 * empty set is a valid scope that reads zero rows.
 */
export type LangWatchQLProjectSetExecuteInput = Omit<
  LangWatchQLExecuteInput,
  "project" | "projects"
> &
  Readonly<{ projects: readonly LangWatchQLCaller[] }>;

/**
 * A member project an aggregate reads through a shared grant, and the epoch milliseconds its
 * grant opens at; 0 is its whole history (ADR-177 decision 3).
 */
export type LangWatchQLMemberWindow = Readonly<{ projectId: string; from: number }>;

/** What an aggregate's run adds to a project-set run: its members' windows. */
export type LangWatchQLMemberScope = Readonly<{
  memberWindows?: readonly LangWatchQLMemberWindow[];
}>;

/**
 * What the extraction half of a judged plan is asked for: one page's traces,
 * read back through the statement with the judged columns holding their text.
 */
export type LangWatchQLTextHydrationInput = Readonly<{
  project: LangWatchQLCaller;
  protections: LangWatchQLProtections;
  sql: string;
  parameters?: Readonly<Record<string, unknown>>;
  /** The statement's app-function calls, as the validator recorded them. */
  calls: readonly LangWatchQLAppFunctionCall[];
  traceIds: readonly string[];
  /**
   * The conversations the page's rows belong to, for a statement over `conversations`: the page
   * then also requires its ConversationId among them, which reaches below the view's GROUP BY.
   */
  conversationIds?: readonly string[];
  /** The window the page reads inside, as its keys pass read; absent, the statement's own. */
  window?: LangWatchQLPassWindow;
  /** The period parameters the keys pass bound, bound the same for the page (ADR-261). */
  timeWindow?: LangWatchQLTimeWindow;
}> &
  LangWatchQLEvalAnswer;

/** A hydrated page and whether every row fit: past the byte ceiling, trailing rows are dropped. */
export type LangWatchQLTextPage = Readonly<{
  rows: readonly Record<string, unknown>[];
  isComplete: boolean;
}>;

/**
 * The eval-function gate Analytics hands the engine below it: resolved from the project's
 * rollout on a member's own statement, taken from the caller's {@link LangWatchQLEvalAnswer}
 * on a pass.
 */
export type LangWatchQLEvalGate = Readonly<{
  /** Whether an eval function may be called. Absent means no. */
  isInstantEvalsEnabled?: boolean;
}>;

/**
 * Input used to admit a statement before it is stored as a reusable artifact.
 * The gate defaults to closed: a chart stores SQL somebody else runs later, so
 * a gate resolved at save time would be the wrong caller's answer.
 */
export type LangWatchQLValidationInput = Readonly<{
  projectId: string;
  protections: LangWatchQLProtections;
  sql: string;
  parameters?: Readonly<Record<string, unknown>>;
  timeWindow?: LangWatchQLTimeWindow;
}> &
  LangWatchQLEvalGate;

/**
 * Analytics' separate restricted-query lifecycle and trust boundary. Ordinary Analytics reads
 * go through AnalyticsApi; LangWatchQL owns its own tenant capability, restricted identity, query
 * ceilings and close lifecycle, so consumers depend only on this contract, never a server impl.
 */
export abstract class LangWatchQLService {
  abstract get available(): boolean;
  /** The database this deployment's views live in. */
  abstract get database(): string;
  abstract close(): Promise<void>;
  abstract describeSchema(
    input: { protections: LangWatchQLProtections } & LangWatchQLEvalGate,
  ): LangWatchQLSchema;
  abstract validate(input: LangWatchQLValidationInput): LangWatchQLAcceptedStatement;
  /** For a run about to start: the placement gate, then the route, then the statement on it. */
  abstract validateForRun(input: LangWatchQLValidationInput): Promise<LangWatchQLAcceptedStatement>;
  /**
   * Refuses saving a statement its run would refuse `TIME_RANGE_REQUIRED`; the run reads
   * `projects`, or `projectId` alone when none are named.
   */
  abstract assertSavedTimeBound(input: {
    projectId: string;
    projects?: readonly string[] | null | undefined;
    sql: string;
    protections: LangWatchQLProtections;
  }): Promise<void>;
  abstract execute(
    input: LangWatchQLExecuteInput & LangWatchQLEvalGate,
  ): Promise<LangWatchQLQueryResult>;
  abstract executeForProjects(
    input: LangWatchQLProjectSetExecuteInput & LangWatchQLEvalGate & LangWatchQLMemberScope,
  ): Promise<LangWatchQLQueryResult>;
  abstract executePass(
    input: LangWatchQLPassInput & LangWatchQLEvalGate,
  ): Promise<LangWatchQLQueryResult>;
}

/**
 * Which gate closed, when one did. `disabled` is the project's own switch, which an
 * administrator can change; `unprovisioned` is a deployment with no LangWatchQL identity, which
 * they cannot -- different refusals the page has to tell apart.
 */
export const langWatchQLUnavailableReasonSchema = z.enum(["disabled", "unprovisioned"]);
export type LangWatchQLUnavailableReason = z.infer<typeof langWatchQLUnavailableReasonSchema>;

/**
 * One object with an optional reason rather than a union, so a consumer that
 * only cares whether the surface is on keeps reading `available` and nothing
 * else.
 */
const langWatchQLAvailabilitySchemaDefinition = z
  .object({
    /** What the navigation entry and the page gate on. */
    available: z.boolean(),
    /** Absent when available. */
    reason: langWatchQLUnavailableReasonSchema.optional(),
  })
  .strict();
export interface LangWatchQLAvailabilitySchema extends Named<
  typeof langWatchQLAvailabilitySchemaDefinition
> {}
export const langWatchQLAvailabilitySchema: LangWatchQLAvailabilitySchema =
  langWatchQLAvailabilitySchemaDefinition;
export type LangWatchQLAvailability = z.infer<typeof langWatchQLAvailabilitySchema>;

/** The origins LangWatch stamps, in the order the editor shows them. */
export const KNOWN_TRACE_ORIGINS = [
  "application",
  "simulation",
  "evaluation",
  "sample",
  "coding_agent",
  "ai_tool",
  "gateway",
  "workflow",
  "playground",
  "langy",
] as const;

/** Every origin not in {@link KNOWN_TRACE_ORIGINS}. An unstamped trace is `application`'s. */
export const OTHER_TRACE_SOURCE = "other";

/**
 * A dashboard query's sources, the trace origins it counts (dashboards-v2 AC200). Here, not in
 * the trace contract, because that contract depends on this package.
 */
export const TRACE_SOURCES = [...KNOWN_TRACE_ORIGINS, OTHER_TRACE_SOURCE] as const;
export type TraceSource = (typeof TRACE_SOURCES)[number];

/** What an unset query counts, and what a new widget's query stores. */
export const DEFAULT_WIDGET_SOURCES: readonly TraceSource[] = ["application"];

const traceSourceSchema = z.enum(TRACE_SOURCES);
const traceSourcesSchemaDefinition = z.array(traceSourceSchema).max(TRACE_SOURCES.length);
export interface TraceSourcesSchema extends Named<typeof traceSourcesSchemaDefinition> {}
export const traceSourcesSchema: TraceSourcesSchema = traceSourcesSchemaDefinition;

/**
 * What a run names: a widget query's list (empty counts nothing), `null` for an unset widget
 * query (the server counts {@link DEFAULT_WIDGET_SOURCES}), or absent for a run no widget owns.
 */
export type RunSources = readonly TraceSource[] | null;

/** A query's sources as it runs: its list, or {@link DEFAULT_WIDGET_SOURCES} when unset. */
export function effectiveSources(
  stored: readonly TraceSource[] | null | undefined,
): readonly TraceSource[] {
  return stored ?? DEFAULT_WIDGET_SOURCES;
}
