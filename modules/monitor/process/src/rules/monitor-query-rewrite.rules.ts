/**
 * What Langy reads to change an online evaluation's statement, and how its answer is read: the
 * rules a statement keeps at its level, the views and names it may use, and the request.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import type { LangWatchQLSchema } from "@langwatch/analytics-contract";
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import {
  MONITOR_CONDITION_EXAMPLES,
  monitorPeriodConditionsOf,
  readsConversationsView,
  type MonitorQueryIssue,
  type MonitorQueryItem,
  type MonitorQueryLevel,
} from "@langwatch/monitor-contract";
import { z } from "zod";

/** What the model writes: whether it changed the statement, and the statement. */
export const queryRewriteDraftSchema = z
  .object({
    change: z.enum(["edited", "already_asked", "not_possible"]),
    query: z.string().trim().max(20_000),
  })
  .refine((draft) => draft.change !== "edited" || draft.query.length > 0, {
    message: "An edited statement is never empty.",
    path: ["query"],
  });
export type QueryRewriteDraft = z.infer<typeof queryRewriteDraftSchema>;

/** The views a condition or a variable reads; the others say nothing about one judged item. */
const READ_VIEWS: ReadonlySet<string> = new Set([
  "traces",
  "conversations",
  "spans",
  "evaluations",
]);

/** The project's own names, so a rewrite spells them as its traces do. */
type QueryRewriteNames = Readonly<{
  spanNames: readonly string[];
  metadataKeys: readonly string[];
  evaluations: readonly Readonly<{ id: string; name: string }>[];
}>;

/** The item a statement judges: at batch level, the view it reads says which. */
export function rewrittenItemOf({
  level,
  query,
}: {
  level: MonitorQueryLevel;
  query: string;
}): MonitorQueryItem {
  if (level !== "batch") return level;
  return readsConversationsView(query) ? "conversation" : "trace";
}

function viewLines(schema: LangWatchQLSchema): string[] {
  return schema.views
    .filter((view) => READ_VIEWS.has(view.name))
    .flatMap((view) => [
      `${view.name}, ${view.grain}: ${view.description}`,
      ...view.columns
        .filter((column) => column.available)
        .map((column) => `  ${column.name} ${column.type}: ${column.description}`),
    ]);
}

/** The functions that read text; the ones a model answers cost per row, so they stay out. */
function functionLines(schema: LangWatchQLSchema): string[] {
  return schema.appFunctions
    .filter((fn) => fn.available && fn.kind === "extraction")
    .map((fn) => `  ${fn.signature}: ${fn.description}`);
}

function namesLine({ title, names }: { title: string; names: readonly string[] }): string[] {
  return names.length === 0
    ? []
    : [`${title}: ${names.map((name) => JSON.stringify(name)).join(", ")}`];
}

/** The rules the statement keeps at its level, whatever was asked. */
function levelRules({ level, item }: { level: MonitorQueryLevel; item: MonitorQueryItem }) {
  const isConversation = item === "conversation";
  return [
    isConversation
      ? "The statement reads FROM conversations and selects TraceId and ConversationId as their own columns."
      : "The statement reads FROM traces and selects TraceId as its own column.",
    ...(level === "batch"
      ? [`Keep the bounds of its window: ${monitorPeriodConditionsOf(item).join(" AND ")}.`]
      : ["Never bound it by time: it runs on each one as it arrives."]),
    `Keep ${applicationTrafficConditionOf(item)} when it is there, unless the request is about tests or simulations.`,
  ];
}

/**
 * The instructions the model reads. They name the answer's fields, since OpenAI is asked for
 * JSON and never sent the schema (ADR-236).
 */
export function queryRewriteSystemPrompt({
  level,
  item,
  schema,
  names,
}: {
  level: MonitorQueryLevel;
  item: MonitorQueryItem;
  schema: LangWatchQLSchema;
  names: QueryRewriteNames;
}): string {
  const items = item === "conversation" ? "conversations" : "traces";
  return [
    "You are Langy, LangWatch's assistant. An online evaluation judges what one LangWatchQL statement",
    `matches: its WHERE says which ${items}, and each column with an alias is a variable the judge reads.`,
    "LangWatchQL is ClickHouse SQL over read-only views. You get the statement and a request; change the",
    "statement so it does what the request asks.",
    "",
    "Answer with only a JSON object with two text fields, both required: change and query.",
    "change is edited when you changed the statement, already_asked when it already does what is asked,",
    "not_possible when no statement over these views can do it.",
    "query is the whole statement: the new one, or the one you were given when change is not edited.",
    "",
    "Rules:",
    "Change only what is asked. Keep every other line as it is, with its line break, order and alias.",
    "Write each condition on its own line, joined with AND.",
    "One SELECT, without LIMIT, ORDER BY, comments or a semicolon.",
    ...levelRules({ level, item }),
    "Use only the views, columns and functions below. Never invent a metadata key, a span name or an id.",
    "",
    "Write a condition in one of these forms when one fits, with the request's own values:",
    ...MONITOR_CONDITION_EXAMPLES[item].map(({ asks, text }) => `  ${asks}: ${text}`),
    "",
    "Views:",
    ...viewLines(schema),
    "",
    "Functions that read text:",
    ...functionLines(schema),
    "",
    ...namesLine({ title: "Metadata keys in this project", names: names.metadataKeys }),
    ...namesLine({ title: "Span names in this project", names: names.spanNames }),
    ...(names.evaluations.length === 0
      ? []
      : [
          "Online evaluations in this project, as EvaluatorId and name:",
          ...names.evaluations.map(({ id, name }) => `  ${id} ${JSON.stringify(name)}`),
        ]),
  ].join("\n");
}

/** A statement the check refused, and why, for the model's second try. */
export type RefusedRewrite = Readonly<{ query: string; issues: readonly MonitorQueryIssue[] }>;

function issueLine({ message, at }: MonitorQueryIssue): string {
  return at ? `  Line ${at.line}, column ${at.column}: ${message}` : `  ${message}`;
}

/** The statement and the request, and what was refused when this is the second try. */
export function queryRewritePrompt({
  query,
  request,
  refused,
}: {
  query: string;
  request: string;
  refused: RefusedRewrite | undefined;
}): string {
  return [
    "Statement:",
    query,
    "",
    `Request: ${request}`,
    ...(refused
      ? [
          "",
          "Your last answer cannot be saved:",
          refused.query,
          "Because:",
          ...refused.issues.map(issueLine),
          "Answer again with a statement that can.",
        ]
      : []),
  ].join("\n");
}

/** The drafted statement without the semicolon a model may close it with. */
export function draftedStatementOf(draft: QueryRewriteDraft): string {
  return draft.query.replace(/;\s*$/, "").trimEnd();
}

/** Spacing, or what holds its own: quoted text and comments, a line comment to its line's end. */
const SPACING_AND_KEPT =
  /'(?:[^'\\]|\\.|'')*'|`(?:[^`]|``)*`|"(?:[^"]|"")*"|(?:--|#)[^\n]*\n?|\/\*[\s\S]*?\*\/|\s+/g;

/** Whether two statements say the same: a closing semicolon and spacing outside quotes aside. */
export function isSameStatement(left: string, right: string): boolean {
  const comparable = (statement: string) =>
    statement
      .replace(/;\s*$/, "")
      .replace(SPACING_AND_KEPT, (part) => (part.trim() === "" ? " " : part))
      .trim();
  return comparable(left) === comparable(right);
}
