/**
 * The trace columns online evaluations filter on: the tools a trace called (`ToolNames`), whether
 * its conversation ended (`ConversationEnded`) and each online evaluation's latest result under
 * its slug (`Evaluations`). Both trace folds derive them with these rules.
 * @see modules/trace/specs/online-evaluation-trace-columns.feature
 */
import type { EvaluationOrigin } from "@langwatch/evaluation-contract";
import { ATTR_KEYS } from "@langwatch/span-normalisation";
import {
  EVALUATION_OUTCOME_TEXT_MAX_LENGTH,
  type EvaluationOutcomeRecordedEventData,
  type NormalizedSpan,
} from "@langwatch/trace-contract";

/** The most tool names a trace keeps; a trace calling more keeps the first ones it saw. */
export const TOOL_NAMES_MAX = 100;

/** The longest tool name kept; a longer one is cut to this many characters. */
export const TOOL_NAME_MAX_LENGTH = 200;

/** The origins whose results the trace columns show: an audit re-judges, it never answers. */
const MAPPED_ORIGINS: ReadonlySet<EvaluationOrigin> = new Set(["online", "backfill"]);

/** What a span reads as a tool call: a tool span, by LangWatch's type or the GenAI operation. */
function isToolSpan(span: Pick<NormalizedSpan, "spanAttributes">): boolean {
  return (
    span.spanAttributes[ATTR_KEYS.SPAN_TYPE] === "tool" ||
    span.spanAttributes[ATTR_KEYS.GEN_AI_OPERATION_NAME] === "execute_tool"
  );
}

/** The tool a span called, `gen_ai.tool.name` else the span's name; none for any other span. */
export function deriveToolName(
  span: Pick<NormalizedSpan, "name" | "spanAttributes">,
): string | undefined {
  if (!isToolSpan(span)) return undefined;
  const declared = span.spanAttributes[ATTR_KEYS.GEN_AI_TOOL_NAME];
  const name = (
    typeof declared === "string" && declared.trim() !== "" ? declared : span.name
  ).trim();
  if (name === "") return undefined;
  return name.slice(0, TOOL_NAME_MAX_LENGTH);
}

/**
 * The trace's tool names with this span's added: each once, sorted, at most
 * {@link TOOL_NAMES_MAX}. A span adding nothing returns the same array.
 */
export function withToolName({
  toolNames,
  span,
}: {
  toolNames: string[];
  span: Pick<NormalizedSpan, "name" | "spanAttributes">;
}): string[] {
  const name = deriveToolName(span);
  if (name === undefined || toolNames.includes(name) || toolNames.length >= TOOL_NAMES_MAX) {
    return toolNames;
  }
  return [...toolNames, name].toSorted();
}

/** Whether a span sets the reserved `langwatch.conversation.ended` field to true. */
export function endsConversation(span: Pick<NormalizedSpan, "spanAttributes">): boolean {
  const value = span.spanAttributes[ATTR_KEYS.LANGWATCH_CONVERSATION_ENDED];
  if (value === true) return true;
  return typeof value === "string" && value.trim().toLowerCase() === "true";
}

/**
 * The slug a result is shown under: an online evaluation's, judged online or in a backfill. A
 * slug longer than the outcome text bound is never cut, it stays out.
 */
export function deriveOnlineEvaluationSlug({
  evaluatorSlug,
  origin,
}: {
  evaluatorSlug: string | null | undefined;
  origin: EvaluationOrigin | null | undefined;
}): string | undefined {
  if (!evaluatorSlug || !origin || !MAPPED_ORIGINS.has(origin)) return undefined;
  if (evaluatorSlug.length > EVALUATION_OUTCOME_TEXT_MAX_LENGTH) return undefined;
  return evaluatorSlug;
}

type MappedOutcome = Pick<
  EvaluationOutcomeRecordedEventData,
  "status" | "passed" | "label" | "onlineEvaluationSlug"
>;

/** What `Evaluations` holds for a result: its label, else pass or fail; none unless judged. */
export function deriveEvaluationsValue(outcome: MappedOutcome): string | undefined {
  if (!outcome.onlineEvaluationSlug || outcome.status !== "processed") return undefined;
  if (outcome.label) return outcome.label;
  if (outcome.passed === true) return "pass";
  if (outcome.passed === false) return "fail";
  return undefined;
}

/** One slug's latest result and when it was judged. */
export type TraceEvaluationsEntry = Readonly<{ value: string; occurredAt: number }>;

/**
 * The map after one result: it replaces its slug's value unless that slug holds a result judged
 * later, or at the same time with a greater value, so arrival order never changes the answer. An
 * outcome that holds no value leaves the map as it was (the same object).
 */
export function withEvaluationResult({
  evaluations,
  outcome,
}: {
  evaluations: Readonly<Record<string, TraceEvaluationsEntry>>;
  outcome: MappedOutcome & Pick<EvaluationOutcomeRecordedEventData, "evaluationOccurredAt">;
}): Readonly<Record<string, TraceEvaluationsEntry>> {
  const value = deriveEvaluationsValue(outcome);
  const slug = outcome.onlineEvaluationSlug;
  if (value === undefined || !slug) return evaluations;
  const held = Object.hasOwn(evaluations, slug) ? evaluations[slug] : undefined;
  if (held && !judgedAfter({ value, occurredAt: outcome.evaluationOccurredAt }, held)) {
    return evaluations;
  }
  return { ...evaluations, [slug]: { value, occurredAt: outcome.evaluationOccurredAt } };
}

/** Whether `candidate` replaces `held`: judged later, or at the same time with a greater value. */
function judgedAfter(candidate: TraceEvaluationsEntry, held: TraceEvaluationsEntry): boolean {
  if (candidate.occurredAt !== held.occurredAt) return candidate.occurredAt > held.occurredAt;
  return candidate.value > held.value;
}

/** `Evaluations` from every outcome a trace keeps, the latest judged one per slug winning. */
export function evaluationsMapOf(
  outcomes: Readonly<Record<string, MappedOutcome & { evaluationOccurredAt: number }>>,
): Record<string, string> {
  let entries: Readonly<Record<string, TraceEvaluationsEntry>> = {};
  for (const outcome of Object.values(outcomes)) {
    entries = withEvaluationResult({ evaluations: entries, outcome });
  }
  return valuesOf(entries);
}

/** The slug-to-value map a column stores. */
export function valuesOf(
  entries: Readonly<Record<string, TraceEvaluationsEntry>>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).map(([slug, entry]) => [slug, entry.value]));
}

/** A fold state's span columns, absent while empty: a decoded state equals a folded one. */
export type SpanColumns = Readonly<{ toolNames?: string[]; conversationEnded?: true }>;

/** The span columns as stored back into a state: empty and false leave the keys absent. */
export function presentSpanColumns({
  toolNames,
  conversationEnded,
}: {
  toolNames: readonly string[];
  conversationEnded: boolean;
}): SpanColumns {
  return {
    ...(toolNames.length > 0 ? { toolNames: [...toolNames] } : {}),
    ...(conversationEnded ? { conversationEnded: true as const } : {}),
  };
}

/** A fold's tool names and conversation end after one span. */
export function spanColumnsAfter({
  state,
  span,
}: {
  state: Readonly<{ toolNames?: string[]; conversationEnded?: boolean }>;
  span: Pick<NormalizedSpan, "name" | "spanAttributes">;
}): SpanColumns {
  return presentSpanColumns({
    toolNames: withToolName({ toolNames: state.toolNames ?? [], span }),
    conversationEnded: state.conversationEnded === true || endsConversation(span),
  });
}
