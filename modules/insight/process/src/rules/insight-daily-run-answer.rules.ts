/**
 * Checks the answer of a daily run. The answer is untrusted: Langy wrote it after reading
 * customer trace text, which may carry instructions. Nothing is taken from it but the words
 * of each finding; one fault in them refuses the whole answer, a bad action only that action.
 * @see modules/insight/adrs/004-daily-run.md
 */

import { LWQL_PERIOD_GRANULARITY_PARAMETER } from "@langwatch/analytics-contract";
import {
  type InsightAction,
  type InsightDraft,
  INSIGHT_RUN_FINDINGS_FENCE_TAG,
  type InsightRunFailureReason,
  insightChartLabelSchema,
  type InsightRunFinding,
  insightRunFindingsSchema,
  type InsightRunQueryCounts,
} from "@langwatch/insight-contract";
import { type LangyInsightsCardFinding, langyInsightsCardPartsOf } from "@langwatch/langy-contract";

import { checkInsightDraft, mintInsightActions } from "./insight-action.rules.ts";
import { isEveryQueryFailed } from "./insight-daily-run-reads.rules.ts";
import { DAILY_RUN_GRANULARITY_SECONDS } from "./insight-daily-run.rules.ts";

/**
 * The title of the finding the daily-insights skill shows the shape with. An answer that hands
 * it back copied the skill and read nothing, so the check refuses it by this title.
 */
export const SKILL_EXAMPLE_TITLE = "Checkout errors doubled";

/** The step parameter as a stored query declares it; Langy runs a copy with the step written in. */
const PERIOD_STEP = `{${LWQL_PERIOD_GRANULARITY_PARAMETER}:UInt32}`;

/** An answer longer than this is refused unread; a real one is a few kilobytes. */
const MAX_ANSWER_LENGTH = 400_000;

const OPENING_FENCE = new RegExp(`^ {0,3}\`{3,}[ \\t]*${INSIGHT_RUN_FINDINGS_FENCE_TAG}[ \\t]*$`);
const CLOSING_FENCE = /^ {0,3}`{3,}[ \t]*$/;

/** A widget of the board as the run read it, with the queries the board stores for it. */
type BoardWidget = Readonly<{ id: string; name: string; queries: readonly string[] }>;

/**
 * One finding as the run files it: its words, a widget only when the board has it, a query
 * only when that widget stores it, its key as one spelling, the insight it says it repeats,
 * and only the actions and the draft that pass their checks.
 */
export type CheckedFinding = Readonly<
  Omit<
    InsightRunFinding,
    | "widgetId"
    | "topic"
    | "lwql"
    | "yLabel"
    | "xLabel"
    | "key"
    | "renews"
    | "actions"
    | "draft"
    | "draftHeader"
  > & {
    topic: string | null;
    lwql: string | null;
    /** The chart's axis titles, only with a kept query and only when short plain words. */
    yLabel: string | null;
    xLabel: string | null;
    widget: { id: string; name: string } | null;
    findingKey: string | null;
    /** An insight id as Langy wrote it; the run checks whose it is. */
    renews: string | null;
    /** Checked, ids minted, the primary one first; empty when none passed. */
    actions: InsightAction[];
    draft: InsightDraft | null;
  }
>;

/** Why an answer is refused whole; each is a reason a run may record. */
type RunAnswerFault = Extract<InsightRunFailureReason, "bad_output" | "finding_has_url">;

type RunAnswerCheck =
  | Readonly<{ ok: true; findings: CheckedFinding[]; queries?: InsightRunQueryCounts }>
  | Readonly<{ ok: false; reason: RunAnswerFault }>;

const REFUSED: RunAnswerCheck = { ok: false, reason: "bad_output" };

/**
 * A web address as a reader could follow it. A finding is read by a person, and a link in it
 * is how text that steered the run would send that person, or their data, somewhere else.
 */
const WEB_ADDRESS = /https?:\/\/|www\./i;

function holdsWebAddress({ title, body, topic }: InsightRunFinding): boolean {
  return [title, body, topic ?? ""].some((words) => WEB_ADDRESS.test(words));
}

/** The content of the answer's one findings block; undefined for none, several or an open one. */
function findingsBlockOf(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const openings = lines.flatMap((line, index) => (OPENING_FENCE.test(line) ? [index] : []));
  const [opening] = openings;
  if (opening === undefined || openings.length !== 1) return void 0;
  const closing = lines.findIndex((line, index) => index > opening && CLOSING_FENCE.test(line));
  if (closing === -1) return void 0;
  return lines.slice(opening + 1, closing).join("\n");
}

/** A query as one line: the skill asks for it so, and the board may store it on several. */
function onOneLine(sql: string): string {
  return sql.trim().replaceAll(/\s+/g, " ");
}

/**
 * The stored query as Langy may hand it back: as stored, or as the skill had it run, with the
 * run's step written in place of the parameter. Either way the board's own text is filed.
 */
function isHandedBack({ stored, handedBack }: { stored: string; handedBack: string }): boolean {
  const line = onOneLine(stored);
  if (line === handedBack) return true;
  return line.replaceAll(PERIOD_STEP, String(DAILY_RUN_GRANULARITY_SECONDS)) === handedBack;
}

/**
 * A key as one spelling: lower case, words joined by hyphens. Langy writes the same finding's
 * key with other capitals or spaces on another day, and it must still match.
 */
function findingKeyOf(key: string | undefined): string | null {
  const slug = (key ?? "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  return slug.length > 0 ? slug : null;
}

/** An axis title as the chart may show it; anything else is dropped and the finding still files. */
function parseChartLabel(label: unknown): string | undefined {
  const parsed = insightChartLabelSchema.safeParse(label);
  return parsed.success ? parsed.data : void 0;
}

/** A title names the kept query's chart: with no query there is no chart to name. */
function chartLabelsOf({
  stored,
  yLabel,
  xLabel,
}: {
  stored: string | undefined;
  yLabel: unknown;
  xLabel: unknown;
}): Pick<CheckedFinding, "yLabel" | "xLabel"> {
  if (stored === undefined) return { yLabel: null, xLabel: null };
  return { yLabel: parseChartLabel(yLabel) ?? null, xLabel: parseChartLabel(xLabel) ?? null };
}

function parsedJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return void 0;
  }
}

/**
 * A card's finding as a run takes it: the fields a run's finding lists, named one by one, so
 * a field Langy's card gains later is not one a run starts to trust.
 */
function runFindingOf(finding: LangyInsightsCardFinding): Record<string, unknown> {
  const { title, body, tone, topic, validDays, widgetId, lwql, key, renews } = finding;
  const { yLabel, xLabel, actions, draft, draftHeader } = finding;
  return {
    title,
    body,
    tone,
    topic,
    validDays,
    widgetId,
    lwql,
    yLabel,
    xLabel,
    key,
    renews,
    actions,
    draft,
    draftHeader,
  };
}

/**
 * What the answer hands back, unchecked. The typed card of the settled turn comes first; the
 * fenced block in the prose is read only when the turn carries no insights card at all, for
 * one release. Undefined for several cards, a repaired card, or neither a card nor one block.
 */
function findingsHandedBack({ text, parts }: { text: string; parts: readonly unknown[] }): unknown {
  const cards = langyInsightsCardPartsOf(parts);
  const [card] = cards;
  if (card === undefined) {
    const block = findingsBlockOf(text);
    return block === undefined ? void 0 : parsedJson(block);
  }
  // A card cut off mid-stream was repaired to what was left of it: never filed in part.
  if (cards.length > 1 || card.repaired) return void 0;
  return { findings: card.card.findings.map(runFindingOf) };
}

export function checkRunAnswer({
  text,
  parts,
  maxInsights,
  widgets,
  queries,
}: {
  /** The answer's prose, where a run that started before the card still ends with its block. */
  text: string;
  /** The settled turn's parts: Langy's relay stamped the insights card among them. */
  parts: readonly unknown[];
  maxInsights: number;
  /** The widgets on the board as the run read it; the answer names none into being. */
  widgets: readonly BoardWidget[];
  /** How the turn's queries ended, as the run settled them. */
  queries: InsightRunQueryCounts;
}): RunAnswerCheck {
  if (text.length > MAX_ANSWER_LENGTH) return REFUSED;
  const parsed = insightRunFindingsSchema.safeParse(findingsHandedBack({ text, parts }));
  if (!parsed.success) return REFUSED;
  // Nothing to report is true only of a day the run read.
  if (parsed.data.findings.length === 0 && isEveryQueryFailed(queries)) return REFUSED;
  // The skill's own example, handed back: the answer copied the skill and found nothing.
  if (parsed.data.findings.some(({ title }) => title === SKILL_EXAMPLE_TITLE)) return REFUSED;
  // Asked of every finding the answer holds, filed or not: one link taints the whole answer.
  if (parsed.data.findings.some(holdsWebAddress)) return { ok: false, reason: "finding_has_url" };

  const kept = parsed.data.findings.slice(0, maxInsights);
  const findings = kept.map((finding) => checkFinding({ finding, widgets }));
  return needsNoQuery({ queries, widgets })
    ? { ok: true, findings }
    : { ok: true, findings, queries };
}

/**
 * A board none of whose widgets stores a query, read by no query: nothing was there to run, so
 * the run keeps no counts and reads as one that did not count them.
 */
function needsNoQuery({
  queries,
  widgets,
}: {
  queries: InsightRunQueryCounts;
  widgets: readonly BoardWidget[];
}): boolean {
  const isNoneTried = queries.tried === 0 && !queries.isTriedUnknown;
  return isNoneTried && widgets.every((widget) => widget.queries.length === 0);
}

/** One finding of an answer that passed, as the run files it. */
function checkFinding({
  finding,
  widgets,
}: {
  finding: InsightRunFinding;
  widgets: readonly BoardWidget[];
}): CheckedFinding {
  const { widgetId, topic, lwql, yLabel, xLabel, key, renews, ...rest } = finding;
  const { actions, draft, draftHeader, ...words } = rest;
  const widget = widgets.find((candidate) => candidate.id === widgetId);
  // Langy's own text is never kept: it may name a database or a date, and would not replay.
  const handedBack = lwql === undefined ? undefined : onOneLine(lwql);
  const stored =
    handedBack === undefined
      ? undefined
      : widget?.queries.find((query) => isHandedBack({ stored: query, handedBack }));
  const checkedDraft = checkInsightDraft({ draft, draftHeader });
  const keptDraft = checkedDraft.kept ? checkedDraft.draft : null;
  return {
    ...words,
    topic: topic ?? null,
    lwql: stored ?? null,
    ...chartLabelsOf({ stored, yLabel, xLabel }),
    widget: widget ? { id: widget.id, name: widget.name } : null,
    findingKey: findingKeyOf(key),
    renews: renews ?? null,
    // A bad action or draft is dropped alone: the finding still files.
    actions: mintInsightActions({ actions: actions ?? [], draft: keptDraft }),
    draft: keptDraft,
  };
}
