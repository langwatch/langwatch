/**
 * Every action the open online evaluation editor answers to Langy, in one table read by the page
 * and the server. There is no save: the member presses it. ADR-290.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import type { AuthzPermission } from "@langwatch/authorization";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { monitorDraftSchema } from "./online-evaluation-draft-fields.ts";
import { monitorUpdatePayloadSchema } from "./online-evaluation-monitor-update.ts";

const draftIssueSchema = z.object({ field: z.string(), message: z.string() });

const testedRowSchema = z.object({
  traceId: z.string(),
  conversationId: z.string().optional(),
  status: z.enum(["running", "processed", "skipped", "error", "gone"]),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
  details: z.string().nullable(),
});
export type MonitorTestedRow = z.infer<typeof testedRowSchema>;

const monitorEditorStateSchemaDefinition = z.object({
  /** Sent back with an update, which is refused where the member changed a field since. */
  revision: z.string(),
  /** Null for an evaluation not saved yet. */
  monitorId: z.string().nullable(),
  draft: monitorDraftSchema,
  /** What the judge's prompt or code may read. */
  variables: z.array(z.string()),
  /** Whether the server accepts the query as it is; `checking` until it answered. */
  query: z.enum(["accepted", "checking", "refused"]),
  /** What still stops a save. */
  issues: z.array(draftIssueSchema),
  /** Null while the matches are counted, and when they could not be. */
  matchedPerDay: z.object({ count: z.number(), isAtLeast: z.boolean() }).nullable(),
  /** The fields Langy wrote that the member has not kept, undone or changed. */
  langyWrote: z.array(z.string()),
  test: z.object({
    status: z.enum(["not_run", "running", "done", "failed"]),
    rows: z.array(testedRowSchema),
  }),
});
export interface MonitorEditorStateSchema extends Named<
  typeof monitorEditorStateSchemaDefinition
> {}
export const monitorEditorStateSchema: MonitorEditorStateSchema =
  monitorEditorStateSchemaDefinition;
export type MonitorEditorState = z.infer<typeof monitorEditorStateSchema>;

const monitorGetStatePayloadSchemaDefinition = z
  .strictObject({})
  .describe(
    "Read the online evaluation editor the member has open: the draft under the API's field names, its revision, what still stops a save, how many traces match a day, and the verdicts of its last test. Read it before the first update.",
  );
export interface MonitorGetStatePayloadSchema extends Named<
  typeof monitorGetStatePayloadSchemaDefinition
> {}
export const monitorGetStatePayloadSchema: MonitorGetStatePayloadSchema =
  monitorGetStatePayloadSchemaDefinition;

/** What came of an update: written, or why nothing was. The state is the one after it. */
const monitorUpdateResultSchemaDefinition = z.discriminatedUnion("status", [
  z.object({ status: z.literal("written"), state: monitorEditorStateSchema }),
  z.object({
    status: z.literal("draft_changed"),
    /** The fields sent that the member changed since the revision. */
    changed: z.array(z.string()),
    state: monitorEditorStateSchema,
  }),
  z.object({
    status: z.literal("refused"),
    issues: z.array(draftIssueSchema),
    state: monitorEditorStateSchema,
  }),
]);
export interface MonitorUpdateResultSchema extends Named<
  typeof monitorUpdateResultSchemaDefinition
> {}
export const monitorUpdateResultSchema: MonitorUpdateResultSchema =
  monitorUpdateResultSchemaDefinition;
export type MonitorUpdateResult = z.infer<typeof monitorUpdateResultSchema>;

const monitorPreviewPayloadSchemaDefinition = z
  .strictObject({})
  .describe(
    "Read the traces listed under Test it: the latest the draft's query matches, each with what the judge would read. Free, and no judge runs.",
  );
export interface MonitorPreviewPayloadSchema extends Named<
  typeof monitorPreviewPayloadSchemaDefinition
> {}
export const monitorPreviewPayloadSchema: MonitorPreviewPayloadSchema =
  monitorPreviewPayloadSchemaDefinition;

const monitorPreviewResultSchemaDefinition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("listed"),
    revision: z.string(),
    /** Whether more matched than are listed. */
    hasMore: z.boolean(),
    traces: z.array(
      z.object({
        traceId: z.string(),
        conversationId: z.string().optional(),
        /** Each variable as text, cut when it is long. */
        variables: z.record(z.string(), z.string()),
      }),
    ),
  }),
  z.object({
    status: z.literal("blocked"),
    revision: z.string(),
    issues: z.array(draftIssueSchema),
  }),
]);
export interface MonitorPreviewResultSchema extends Named<
  typeof monitorPreviewResultSchemaDefinition
> {}
export const monitorPreviewResultSchema: MonitorPreviewResultSchema =
  monitorPreviewResultSchemaDefinition;
export type MonitorPreviewResult = z.infer<typeof monitorPreviewResultSchema>;

const monitorTestPayloadSchemaDefinition = z
  .strictObject({})
  .describe(
    "Run the draft's judge on the traces listed under Test it. It costs money, so the member is asked first with the price, and one yes covers this test of this draft. It answers when the test starts: read the verdicts with monitor.getState.",
  );
export interface MonitorTestPayloadSchema extends Named<
  typeof monitorTestPayloadSchemaDefinition
> {}
export const monitorTestPayloadSchema: MonitorTestPayloadSchema =
  monitorTestPayloadSchemaDefinition;

/** What a test would run on and cost, read before the member is asked. */
const monitorTestQuoteSchemaDefinition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    /** Names this draft, its range and number of traces and its price: a yes covers no other. */
    key: z.string().min(1),
    name: z.string(),
    /** One sentence for the member, such as "It runs on 5 traces and costs about $0.02.". */
    cost: z.string(),
  }),
  z.object({
    status: z.literal("blocked"),
    revision: z.string(),
    issues: z.array(draftIssueSchema),
  }),
]);
export interface MonitorTestQuoteSchema extends Named<typeof monitorTestQuoteSchemaDefinition> {}
export const monitorTestQuoteSchema: MonitorTestQuoteSchema = monitorTestQuoteSchemaDefinition;
export type MonitorTestQuote = z.infer<typeof monitorTestQuoteSchema>;

/** What the server sends the page once the member said yes. */
const monitorConfirmedTestPayloadSchemaDefinition = z.strictObject({ quoteKey: z.string().min(1) });
export interface MonitorConfirmedTestPayloadSchema extends Named<
  typeof monitorConfirmedTestPayloadSchemaDefinition
> {}
export const monitorConfirmedTestPayloadSchema: MonitorConfirmedTestPayloadSchema =
  monitorConfirmedTestPayloadSchemaDefinition;

const monitorTestResultSchemaDefinition = z.discriminatedUnion("status", [
  z.object({ status: z.literal("started"), traces: z.number().int().nonnegative() }),
  /** The draft, its traces or its price are no longer what the member said yes to. */
  z.object({ status: z.literal("draft_changed"), revision: z.string() }),
  z.object({ status: z.literal("refused"), issues: z.array(draftIssueSchema) }),
]);
export interface MonitorTestResultSchema extends Named<typeof monitorTestResultSchemaDefinition> {}
export const monitorTestResultSchema: MonitorTestResultSchema = monitorTestResultSchemaDefinition;
export type MonitorTestResult = z.infer<typeof monitorTestResultSchema>;

/** Asks the open page for what a test would cost. */
export const MONITOR_TEST_QUOTE_KIND = "monitor.quoteTest";
/** Starts the test the member said yes to. */
export const MONITOR_TEST_START_KIND = "monitor.startTest";

type MonitorActionDefinition = Readonly<{
  payloadSchema: z.ZodTypeAny;
  resultSchema: z.ZodTypeAny;
  requiredPermission: AuthzPermission;
  /** Permissions asked for beside the first. */
  alsoRequires?: readonly AuthzPermission[];
  /** Wall-clock budget for one execution, claim window included. */
  executeBudgetMs: number;
  /** Set where a run spends: the page quotes it, and the member says yes to the quote. */
  confirms?: Readonly<{ quoteKind: string; startKind: string; resource: string; action: string }>;
  backend: "transform" | "read" | "run";
}>;

/** The page waits on the query check and the match count for most of this before it answers. */
export const MONITOR_ACTION_BUDGET_MS = 14_000;
/** A test takes two steps in one command, which has 30 s in all. */
const MONITOR_TEST_STEP_BUDGET_MS = 10_000;

export const MONITOR_ACTIONS = {
  "monitor.getState": {
    payloadSchema: monitorGetStatePayloadSchema,
    resultSchema: monitorEditorStateSchema,
    requiredPermission: "evaluations:view",
    alsoRequires: ["traces:view"],
    executeBudgetMs: MONITOR_ACTION_BUDGET_MS,
    backend: "read",
  },
  "monitor.update": {
    payloadSchema: monitorUpdatePayloadSchema,
    resultSchema: monitorUpdateResultSchema,
    requiredPermission: "evaluations:manage",
    alsoRequires: ["traces:view"],
    executeBudgetMs: MONITOR_ACTION_BUDGET_MS,
    backend: "transform",
  },
  "monitor.preview": {
    payloadSchema: monitorPreviewPayloadSchema,
    resultSchema: monitorPreviewResultSchema,
    requiredPermission: "evaluations:manage",
    alsoRequires: ["traces:view"],
    executeBudgetMs: MONITOR_ACTION_BUDGET_MS,
    backend: "read",
  },
  "monitor.test": {
    payloadSchema: monitorTestPayloadSchema,
    resultSchema: monitorTestResultSchema,
    requiredPermission: "evaluations:manage",
    alsoRequires: ["traces:view"],
    executeBudgetMs: MONITOR_TEST_STEP_BUDGET_MS,
    confirms: {
      quoteKind: MONITOR_TEST_QUOTE_KIND,
      startKind: MONITOR_TEST_START_KIND,
      resource: "online evaluation",
      action: "test",
    },
    backend: "run",
  },
} as const satisfies Record<string, MonitorActionDefinition>;

/** The two steps of a test, which the server sends the page itself: a caller cannot name them. */
export const MONITOR_TEST_STEPS = {
  [MONITOR_TEST_QUOTE_KIND]: {
    ...MONITOR_ACTIONS["monitor.test"],
    resultSchema: monitorTestQuoteSchema,
  },
  [MONITOR_TEST_START_KIND]: {
    ...MONITOR_ACTIONS["monitor.test"],
    payloadSchema: monitorConfirmedTestPayloadSchema,
  },
} as const satisfies Record<string, MonitorActionDefinition>;

export type MonitorActionKind = keyof typeof MONITOR_ACTIONS;

/** Own properties only: a kind arrives from the wire, and `in` would accept `toString`. */
export const isMonitorActionKind = (kind: string): kind is MonitorActionKind =>
  Object.hasOwn(MONITOR_ACTIONS, kind);
