/**
 * Automatic prompt caching for online evaluation judges (ADR-249): which mapped variables repeat
 * across traces, and how long the cached prefix should last for a monitor's recent match rate.
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type { JudgePromptCacheTtl } from "@langwatch/model-provider-contract";
import type { MonitorMatchPlan } from "@langwatch/monitor-contract";
import { extractSystemInstructions, type Span } from "@langwatch/trace-contract";

/** Matches in the last hour at or above which a five-minute cache stays warm: one per 5 min. */
export const FIVE_MINUTE_CACHE_MIN_RUNS_PER_HOUR = 12;
/** Matches in the last hour above which an hour-long cache pays back its dearer write. */
export const HOUR_CACHE_MIN_RUNS_PER_HOUR = 4;

/** An attribute read, `Attributes['k']` or `SpanAttributes['k']`, capturing the key. */
const ATTRIBUTE_READ = /\b(?:Span)?Attributes\s*\[\s*'([^']*)'\s*\]/g;
/** Attribute keys that hold an agent's system instructions, the same on every trace. */
const SYSTEM_KEY = /(?:^|[._])(?:system_instructions|system_prompt|system_message|system)$/i;
const STRING_LITERAL = /'(?:[^'\\]|\\.)*'/g;
/** A column the language names in PascalCase, such as CapturedInput or TraceId. */
const COLUMN = /\b[A-Z][A-Za-z0-9]*\b/;
/** The selection's alias, `AS name` in any case, which names the variable and reads nothing. */
const ALIAS = /\s+AS\s+[A-Za-z_][A-Za-z0-9_]*\s*$/i;

/** Whether a selection reads only system-category attributes, so it repeats across traces. */
export function isStableSelection(text: string): boolean {
  const keys = [...text.matchAll(ATTRIBUTE_READ)].map((match) => match[1] ?? "");
  if (keys.length === 0 || !keys.every((key) => SYSTEM_KEY.test(key))) return false;
  const rest = text.replace(ALIAS, "").replace(ATTRIBUTE_READ, "").replace(STRING_LITERAL, "");
  return !COLUMN.test(rest);
}

/** The plan's variables whose value repeats across traces, in the order the query selects them. */
export function stableVariablesOf(
  plan: Pick<MonitorMatchPlan, "variables"> | null | undefined,
): string[] {
  return (plan?.variables ?? [])
    .filter((variable) => variable.appFunction === null && isStableSelection(variable.text))
    .map((variable) => variable.name);
}

/** A cache lifetime, or `none` when a marker would cost more in writes than it saves. */
export type PromptCacheLifetime = JudgePromptCacheTtl | "none";

/**
 * How long the cached prefix should last for the monitor's matches in the last hour: five
 * minutes when the next match comes within them, an hour when a few come an hour, else none.
 */
export function promptCacheTtlOf({ runsLastHour }: { runsLastHour: number }): PromptCacheLifetime {
  if (runsLastHour >= FIVE_MINUTE_CACHE_MIN_RUNS_PER_HOUR) return "5m";
  if (runsLastHour >= HOUR_CACHE_MIN_RUNS_PER_HOUR) return "1h";
  return "none";
}

/** How long a marker of this lifetime keeps its cache, so a repeat counts only inside it. */
export function promptCacheLifetimeMsOf(ttl: JudgePromptCacheTtl): number {
  return ttl === "5m" ? 5 * 60 * 1000 : 60 * 60 * 1000;
}

/**
 * The stable variables' values from the statement's selection. A built-in evaluator's data keeps
 * only its own fields, so the judge takes these from the variables themselves.
 */
export function stableValuesOf({
  variables,
  stableVariables = [],
}: {
  variables?: Readonly<Record<string, unknown>> | undefined;
  stableVariables?: readonly string[] | undefined;
}): Record<string, unknown> {
  if (!variables) return {};
  return Object.fromEntries(
    stableVariables
      .filter((name) => Object.hasOwn(variables, name))
      .map((name) => [name, variables[name]]),
  );
}

/** The stable variable the trace's own system instructions are sent under. */
export const TRACE_SYSTEM_INSTRUCTIONS_VARIABLE = "system_instructions";

/**
 * The agent's system instructions the matched trace carries: those of its earliest span that has
 * any (`gen_ai.system_instructions`). Empty when no span has them.
 */
export function traceSystemInstructionsOf(spans: readonly Span[] | undefined): string {
  const carrying = (spans ?? []).flatMap((span) => {
    const text = extractSystemInstructions(span.params ?? null);
    return text?.trim() ? [{ text, startedAt: span.timestamps.started_at, id: span.span_id }] : [];
  });
  const [first] = carrying.toSorted(
    (a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id),
  );
  return first?.text ?? "";
}

/**
 * What the judge sends as stable context (ADR-249): the selected stable variables, then the
 * trace's own system instructions unless a selected value already carries the same text. Those
 * added from the trace are `contextOnly`: on their own they are nothing to evaluate.
 */
export function judgeStableContextOf({
  variables,
  stableVariables = [],
  instructions,
}: {
  variables?: Readonly<Record<string, unknown>> | undefined;
  stableVariables?: readonly string[] | undefined;
  /** The trace's own system instructions; empty when it has none. */
  instructions: string;
}): { values: Record<string, unknown>; names: string[]; contextOnly: string[] } {
  const values = stableValuesOf({ variables, stableVariables });
  const names = [...stableVariables];
  const name = TRACE_SYSTEM_INSTRUCTIONS_VARIABLE;
  const repeated = Object.values(values).some((value) => value === instructions);
  if (!instructions || repeated) return { values, names, contextOnly: [] };
  // A selected variable of the same name that carries no text gives way to the trace's own.
  const selected = values[name];
  const carriesText = typeof selected === "string" ? selected.trim() !== "" : selected != null;
  if (carriesText) return { values, names, contextOnly: [] };
  const withName = names.includes(name) ? names : [...names, name];
  return { values: { ...values, [name]: instructions }, names: withName, contextOnly: [name] };
}
