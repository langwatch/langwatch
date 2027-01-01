import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { TraceSummaryData } from "./features/ingest/trace-projection.ts";
import { evaluationResultSchema, evaluationSchema, traceSchema } from "./trace-format.schemas.ts";
import type {
  ChatMessage,
  Evaluation,
  EvaluationResult,
  LLMSpan,
  Span,
  SpanTimestamps,
  Trace,
} from "./trace-format.schemas.ts";
import type { TraceDateField } from "./trace-legacy-read.types.ts";

/**
 * The results the legacy trace read answers with. They are the contract between that read and
 * every transport over it — the tRPC surface, the v1 REST search, the export composer — so they
 * live beside the trace formats they are built from rather than inside any one caller.
 */

/**
 * A trace as the list/search read returns it: the stored trace plus the two
 * things that read joins on — the guardrail that blocked it, if one did, and
 * whether it carries annotations.
 */
export type TraceWithGuardrail = Trace & {
  lastGuardrail: (EvaluationResult & { name?: string }) | undefined;
  annotations?: {
    hasAnnotation: boolean;
    count: number;
  };
};

/**
 * Result structure for getAllTracesForProject.
 * Used by the ClickHouse trace service.
 */
export interface TracesForProjectResult {
  groups: TraceWithGuardrail[][];
  totalHits: number;
  traceChecks: Record<string, Evaluation[]>;
  scrollId?: string;
  /**
   * Updated axis only. The upper bound this scroll actually covered, in epoch ms — the moment
   * it was pinned to, which is at or before the requested `endDate`. A scroll reads each trace
   * as of its start so mid-scroll writes cannot move rows out from under the cursor.
   */
  updatedThrough?: number;
}

/** The window and page size a summaries-only list read takes: the list read's own query. */
export type TraceSummaryListQuery = Pick<
  TraceLegacyListInput,
  "projectId" | "startDate" | "endDate" | "pageSize"
>;

/** The list read's axis, keyset cursor and compiled filter, for a summaries-only read. */
export interface TraceSummaryListOptions {
  dateField?: TraceDateField;
  scrollId?: string | null;
  filterWhere?: { sql: string; params: Record<string, unknown> };
  /**
   * Updated axis only: lower bound (epoch ms) on `OccurredAt`, the partition key, so the read can
   * prune old weekly partitions. A trace updated in the window but anchored before it is dropped.
   */
  occurredAtFloorMs?: number;
}

/** One keyset page of latest trace summaries; `updatedThrough` as on the list read. */
export interface TraceSummaryPage {
  summaries: TraceSummaryData[];
  scrollId?: string;
  updatedThrough?: number;
}

/**
 * Result structure for topic count aggregations.
 */
export interface TopicCountsResult {
  topicCounts: { key: string; count: number }[];
  subtopicCounts: { key: string; count: number }[];
}

/**
 * Result structure for customers and labels aggregations.
 */
export interface CustomersAndLabelsResult {
  customers: string[];
  labels: string[];
}

/**
 * Result structure for getDistinctFieldNames. Returns unique span names, metadata keys and
 * evaluator names for a project, so field-mapping dropdowns can offer every name the project
 * produced (not just the ones on the currently loaded trace).
 */
export interface DistinctFieldNamesResult {
  spanNames: { key: string; label: string }[];
  metadataKeys: { key: string; label: string }[];
  evaluationNames: { key: string; label: string }[];
}

/**
 * Result structure for findSpanForPromptStudio.
 * Contains all the data needed to populate the prompt studio UI.
 */
export interface PromptStudioSpanResult {
  spanId: string;
  traceId: string;
  spanName: string | null;
  messages: ChatMessage[];
  llmConfig: {
    model: string | null;
    /** Absent when the span carried no system message: JSON drops the key. */
    systemPrompt?: ChatMessage["content"];
    temperature: number | string | null;
    maxTokens: number | null;
    topP: number | null;
    frequencyPenalty: number | null;
    presencePenalty: number | null;
    seed: number | string | null;
    topK: number | null;
    minP: number | null;
    repetitionPenalty: number | null;
    reasoning: string | null;
    verbosity: string | null;
    litellmParams: Record<string, unknown>;
  };
  vendor: string | null;
  /** Absent when the span recorded no error: JSON drops a key holding `undefined`. */
  error?: Span["error"] | null;
  /** Absent on a span with no timing, for the same reason. */
  timestamps?: SpanTimestamps;
  /** Absent when the span carried no metrics: JSON drops a key holding `undefined`. */
  metrics?: LLMSpan["metrics"] | null;
  /** Prompt handle from span attributes (new combined or old format) */
  promptHandle: string | null;
  /** Prompt version number from span attributes (new combined or old format) */
  promptVersionNumber: number | null;
  /** Prompt tag from span attributes (e.g., "production", "staging") */
  promptTag: string | null;
  /** Prompt variables extracted from span attributes */
  promptVariables: Record<string, string> | null;
}

/**
 * The minimum every legacy trace read is scoped by: one project and one window over the
 * occurred axis. A deployment's real filter schema is richer — the shared analytics filters,
 * free text, a trace-id list, negation — and it is the application that owns it.
 */
export type TraceLegacyFilterInput = {
  projectId: string;
  startDate: number;
  endDate: number;
};

/** The same, plus the paging and ordering the list/search read understands. */
export type TraceLegacyListInput = TraceLegacyFilterInput & {
  /**
   * The deployment's own filter schema, carried through untouched. Opaque
   * here because the application owns its shape and the read hands it
   * straight to its repository.
   */
  filters?: unknown;
  /** Narrows the read to named traces, when the caller already has ids. */
  traceIds?: string[];
  query?: string;
  pageSize?: number;
  groupBy?: string;
  sortBy?: string;
  sortDirection?: string;
  /** Keyset cursor. Offset paging was removed in the ClickHouse migration. */
  scrollId?: string | null;
  updatedAt?: number;
};

// ---------------------------------------------------------------------------
// The same results, as parsers the tRPC surface declares its answers with.
// ---------------------------------------------------------------------------

/**
 * A trace as the list/search read returns it: the stored trace plus the two
 * things that read joins on — the guardrail that blocked it, if one did, and
 * whether it carries annotations.
 */
const traceWithGuardrailSchema = z.object({
  ...traceSchema.shape,
  lastGuardrail: z
    .object({ ...evaluationResultSchema.shape, name: z.string().optional() })
    .optional(),
  annotations: z.object({ hasAnnotation: z.boolean(), count: z.number() }).optional(),
});

const tracesForProjectResultSchemaDefinition = z.object({
  groups: z.array(z.array(traceWithGuardrailSchema)),
  totalHits: z.number(),
  traceChecks: z.record(z.string(), z.array(evaluationSchema)),
  scrollId: z.string().optional(),
  updatedThrough: z.number().optional(),
});
export interface TracesForProjectResultSchema extends Named<
  typeof tracesForProjectResultSchemaDefinition
> {}
export const tracesForProjectResultSchema: TracesForProjectResultSchema =
  tracesForProjectResultSchemaDefinition;

const topicCountsResultSchemaDefinition = z.object({
  topicCounts: z.array(z.object({ key: z.string(), count: z.number() })),
  subtopicCounts: z.array(z.object({ key: z.string(), count: z.number() })),
});
export interface TopicCountsResultSchema extends Named<typeof topicCountsResultSchemaDefinition> {}
export const topicCountsResultSchema: TopicCountsResultSchema = topicCountsResultSchemaDefinition;

const customersAndLabelsResultSchemaDefinition = z.object({
  customers: z.array(z.string()),
  labels: z.array(z.string()),
});
export interface CustomersAndLabelsResultSchema extends Named<
  typeof customersAndLabelsResultSchemaDefinition
> {}
export const customersAndLabelsResultSchema: CustomersAndLabelsResultSchema =
  customersAndLabelsResultSchemaDefinition;

const fieldNameSchema = z.object({ key: z.string(), label: z.string() });

const distinctFieldNamesResultSchemaDefinition = z.object({
  spanNames: z.array(fieldNameSchema),
  metadataKeys: z.array(fieldNameSchema),
  evaluationNames: z.array(fieldNameSchema),
});
export interface DistinctFieldNamesResultSchema extends Named<
  typeof distinctFieldNamesResultSchemaDefinition
> {}
export const distinctFieldNamesResultSchema: DistinctFieldNamesResultSchema =
  distinctFieldNamesResultSchemaDefinition;

/** A trace's settled total cost; null when no span of it carried a cost. */
const traceCostSchemaDefinition = z.object({
  traceId: z.string(),
  totalCost: z.number().nullable(),
});
export interface TraceCostSchema extends Named<typeof traceCostSchemaDefinition> {}
export const traceCostSchema: TraceCostSchema = traceCostSchemaDefinition;

export type TraceCost = z.infer<typeof traceCostSchema>;

/** Which arrivals a late trace count covers, epoch ms: one count per `since`, all to `until`. */
export type LateTraceCountInput = Readonly<{
  projectId: string;
  since: readonly number[];
  until: number;
}>;

/**
 * One closed window of traces, by the date their summary holds, and when it was read; epoch ms.
 * `afterTraceId` goes on after the last trace an earlier, full answer gave for the window.
 */
export type ReadTraceWindow = Readonly<{
  startMs: number;
  endMs: number;
  readAtMs: number;
  afterTraceId?: string;
}>;

/** Which windows a late arrival read covers, and the most arrivals it answers with. */
export type LateArrivalsInput = Readonly<{
  projectId: string;
  windows: readonly ReadTraceWindow[];
  limit: number;
}>;

/** A trace that was not stored yet when its window, named by its end, was read. */
export type LateArrival = Readonly<{ traceId: string; windowEndMs: number }>;

/** The most trace ids one headline lookup names. */
export const TRACE_HEADLINES_MAX_IDS = 50;

const traceHeadlinesInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    traceIds: z.array(z.string().min(1)).max(TRACE_HEADLINES_MAX_IDS),
  })
  .strict();
export interface TraceHeadlinesInputSchema extends Named<
  typeof traceHeadlinesInputSchemaDefinition
> {}
export const traceHeadlinesInputSchema: TraceHeadlinesInputSchema =
  traceHeadlinesInputSchemaDefinition;
export type TraceHeadlinesInput = z.infer<typeof traceHeadlinesInputSchema>;

/** A trace's name and duration, never its content; name is null when the trace has none. */
const traceHeadlineSchemaDefinition = z.object({
  traceId: z.string(),
  name: z.string().nullable(),
  durationMs: z.number().nullable(),
});
export interface TraceHeadlineSchema extends Named<typeof traceHeadlineSchemaDefinition> {}
export const traceHeadlineSchema: TraceHeadlineSchema = traceHeadlineSchemaDefinition;
export type TraceHeadline = z.infer<typeof traceHeadlineSchema>;

/** One agent in a trace: a `gen_ai.agent.name` or id, else the span's `service.name`. */
const agentCallGraphNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["agent", "service", "unknown"]),
  spanCount: z.number(),
  llmSpanCount: z.number(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  /** Null when no LLM span of this agent carries a cost. */
  cost: z.number().nullable(),
  /** True when the agent's first span names a parent that is not in the trace. */
  hasMissingParent: z.boolean(),
});

/** Calls from one agent to another, counted at the span where the agent changes. */
const agentCallGraphEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  callCount: z.number(),
  errorCount: z.number(),
  totalDurationMs: z.number(),
  maxDurationMs: z.number(),
  /** True when at least one of the calls is an A2A span. */
  a2a: z.boolean(),
  /** The span of the first call, which the view selects on click. */
  firstSpanId: z.string(),
});

const agentCallGraphSchemaDefinition = z.object({
  nodes: z.array(agentCallGraphNodeSchema),
  edges: z.array(agentCallGraphEdgeSchema),
});
export interface AgentCallGraphSchema extends Named<typeof agentCallGraphSchemaDefinition> {}
export const agentCallGraphSchema: AgentCallGraphSchema = agentCallGraphSchemaDefinition;

export type AgentCallGraph = z.infer<typeof agentCallGraphSchema>;
export type AgentCallGraphNode = z.infer<typeof agentCallGraphNodeSchema>;
export type AgentCallGraphEdge = z.infer<typeof agentCallGraphEdgeSchema>;
