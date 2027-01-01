/**
 * What the agent judge's tools answer, pure: a span as text, a list of spans, a query's rows and
 * the views there are, each cut to a size a model call can hold (ADR-293).
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import type { LangWatchQLQueryResult, LangWatchQLSchema } from "@langwatch/analytics-contract";
import type { Protections, Span } from "@langwatch/trace-contract";

/** The most characters one tool answer holds. */
export const AGENT_JUDGE_ANSWER_CHARACTERS = 20_000;
/** The most characters of one input, output or error in it. */
const FIELD_CHARACTERS = 8_000;
const PREVIEW_CHARACTERS = 200;
/** The most spans one search lists. */
export const AGENT_JUDGE_SEARCH_SPANS = 50;
/** The most rows one query answers. */
export const AGENT_JUDGE_QUERY_ROWS = 200;

const HIDDEN = "(hidden by the project's privacy settings)";

/** The text whole, or both its ends and how much is left out between them. */
export function cutToEnds({ text, max }: { text: string; max: number }): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  const left = text.length - 2 * half;
  return `${text.slice(0, half)}\n[... ${left} characters left out ...]\n${text.slice(-half)}`;
}

/** A span's input or output as text; empty when it holds none. */
function contentTextOf(content: Span["input"]): string {
  if (!content) return "";
  const { value } = content;
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}

type ShownContent = { input: string; output: string };

function shownContentOf({
  span,
  protections,
}: {
  span: Span;
  protections: Protections;
}): ShownContent {
  const input = contentTextOf(span.input);
  const output = contentTextOf(span.output);
  return {
    input: input || (protections.canSeeCapturedInput ? "" : HIDDEN),
    output: output || (protections.canSeeCapturedOutput ? "" : HIDDEN),
  };
}

const durationOf = ({ timestamps }: Span): string =>
  `${Math.round(timestamps.finished_at - timestamps.started_at)} ms`;

/** One span with its content, for a judge that named it. */
export function spanAnswerOf(input: { span: Span; protections: Protections }): string {
  const { span } = input;
  const { input: asked, output } = shownContentOf(input);
  const field = (name: string, text: string) =>
    text ? [`${name}:\n${cutToEnds({ text, max: FIELD_CHARACTERS })}`] : [];
  return [
    `Span ${span.span_id} of trace ${span.trace_id}`,
    `Name: ${span.name ?? "(none)"}`,
    `Type: ${span.type}`,
    ...("model" in span && span.model ? [`Model: ${span.model}`] : []),
    `Parent: ${span.parent_id ?? "(none, it is a root span)"}`,
    `Took: ${durationOf(span)}`,
    ...field("Error", span.error?.message ?? ""),
    ...field("Input", asked),
    ...field("Output", output),
    ...("contexts" in span ? field("Contexts", JSON.stringify(span.contexts)) : []),
  ].join("\n");
}

/** What a search asks for: text in the name, input, output or error, a type, or only errors. */
export type SpanSearch = Readonly<{
  text?: string | undefined;
  type?: string | undefined;
  only_errors?: boolean | undefined;
}>;

/** The spans a search finds, in the order they ran. */
export function searchedSpansOf({
  spans,
  search: { text, type, only_errors: onlyErrors },
}: {
  spans: readonly Span[];
  search: SpanSearch;
}): Span[] {
  const wanted = text?.trim().toLowerCase() ?? "";
  const holds = (span: Span) =>
    [
      span.name ?? "",
      contentTextOf(span.input),
      contentTextOf(span.output),
      span.error?.message ?? "",
    ].some((part) => part.toLowerCase().includes(wanted));
  return spans
    .filter((span) => !type || span.type === type)
    .filter((span) => !onlyErrors || span.error)
    .filter((span) => !wanted || holds(span))
    .toSorted((a, b) => a.timestamps.started_at - b.timestamps.started_at);
}

const previewOf = (text: string): string =>
  text.length > PREVIEW_CHARACTERS
    ? `${text.slice(0, PREVIEW_CHARACTERS)}...`.replaceAll(/\s+/g, " ")
    : text.replaceAll(/\s+/g, " ");

/** One line a span, with the start of its content, and how many more there were. */
export function spanListAnswerOf({
  spans,
  judgedTraceId,
  protections,
}: {
  spans: readonly Span[];
  judgedTraceId: string;
  protections: Protections;
}): string {
  if (spans.length === 0) return "No span matches. Try another word, or no filter.";
  const listed = spans.slice(0, AGENT_JUDGE_SEARCH_SPANS).map((span) => {
    const { input, output } = shownContentOf({ span, protections });
    const where =
      span.trace_id === judgedTraceId ? "judged trace" : `earlier trace ${span.trace_id}`;
    return [
      `- ${span.span_id} (${where}) ${span.type} "${span.name ?? ""}", ${durationOf(span)}`,
      ...(span.error ? [`  error: ${previewOf(span.error.message)}`] : []),
      ...(input ? [`  input: ${previewOf(input)}`] : []),
      ...(output ? [`  output: ${previewOf(output)}`] : []),
    ].join("\n");
  });
  const more = spans.length - listed.length;
  return [
    ...listed,
    ...(more > 0 ? [`${more} more spans match. Search for a word to see fewer.`] : []),
  ].join("\n");
}

/** A query's rows as JSON, one a line, and whether there were more. */
export function rowsAnswerOf({ rows, columns }: LangWatchQLQueryResult): string {
  if (rows.length === 0) return "The query answered no rows.";
  const listed = rows.slice(0, AGENT_JUDGE_QUERY_ROWS);
  const count =
    rows.length > listed.length
      ? `The first ${listed.length} of ${rows.length} rows; the rest is left out.`
      : `${rows.length} rows.`;
  return [
    `Columns: ${columns.map(({ name, type }) => `${name} ${type}`).join(", ")}`,
    count,
    ...listed.map((row) => JSON.stringify(row)),
  ].join("\n");
}

/** The views a query may read, one a line, for a tool's description. */
export function viewsTextOf({ views, database }: LangWatchQLSchema): string {
  return views
    .map(
      ({ name, grain, timeColumn }) =>
        `- ${database}.${name}: ${grain}${timeColumn ? `; filter on ${timeColumn}` : ""}`,
    )
    .join("\n");
}

/** One view's columns and an example, or the names there are. */
export function viewAnswerOf({
  schema: { views, database },
  name,
}: {
  schema: LangWatchQLSchema;
  name: string;
}): string {
  const bare = name.trim().split(".").at(-1);
  const view = views.find((candidate) => candidate.name === bare);
  if (!view) return `There is no such view. The views: ${views.map((it) => it.name).join(", ")}.`;
  return [
    `${database}.${view.name}: ${view.description}`,
    ...view.columns
      .filter((column) => column.available)
      .map((column) => `- ${column.name} ${column.type}: ${column.description}`),
    `Example: ${view.exampleSql}`,
  ].join("\n");
}

type Visibility = Readonly<{ canSee: boolean }> | null | undefined;

/** What hides captured content: a trace read's protections, or a query's. */
type ContentProtections = Readonly<{
  canSeeCapturedInput?: boolean | null | undefined;
  canSeeCapturedOutput?: boolean | null | undefined;
  contentCategories?: Readonly<{ system?: Visibility; tools?: Visibility }> | null | undefined;
  hiddenAttributes?: readonly unknown[] | undefined;
}>;

/** The parts of the captured content these protections hide, as a member reads them. */
export function hiddenPartsOf(protections: ContentProtections): string[] {
  const { contentCategories: categories } = protections;
  return [
    ...(protections.canSeeCapturedInput ? [] : ["input"]),
    ...(protections.canSeeCapturedOutput ? [] : ["output"]),
    ...(categories?.system && !categories.system.canSee ? ["system instructions"] : []),
    ...(categories?.tools && !categories.tools.canSee ? ["tool calls"] : []),
    ...(protections.hiddenAttributes?.length ? ["some attributes"] : []),
  ];
}
