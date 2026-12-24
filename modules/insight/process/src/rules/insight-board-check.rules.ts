/**
 * What a daily run says of a board before Langy is asked: what makes a widget broken or empty,
 * the cards that say so, and the keys that keep one open card per problem. No model call, so
 * every word a person reads here is written here.
 * @see modules/insight/adrs/004-daily-run.md
 */

import {
  findLangWatchQLMissingGates,
  type LangWatchQLQueryResult,
  type LangWatchQLViolationCode,
} from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  DEFAULT_INSIGHT_VALID_DAYS,
  type InsightEntry,
  insightFolder,
  type InsightRunBoard,
  type InsightTone,
} from "@langwatch/insight-contract";
import { format } from "@langwatch/time";

/** The longest a board check may read: a run's longest wait and this still fit in its lease. */
export const INSIGHT_BOARD_CHECK_MAX_MS = 60_000;

/** With more newly broken widgets than this, one card names them all. */
const MAX_BROKEN_WIDGET_CARDS = 3;

/** How many broken widgets the one card names before it only counts the rest. */
const MAX_WIDGETS_NAMED = 10;

/** How far back an attribute must be missing from every trace before a card says so. */
export const UNSEEN_ATTRIBUTE_DAYS = 30;

/** How many missing attributes a card names before it only counts the rest. */
const MAX_ATTRIBUTES_NAMED = 3;

const MAX_WIDGET_NAME_IN_TITLE = 120;
const MAX_FIELD_NAME_LENGTH = 80;

/** Langy's own keys hold only letters, digits and dashes, so none starts like this. */
const BOARD_CHECK_KEY_PREFIX = "board-check:";
const NO_TRAFFIC_KEY = `${BOARD_CHECK_KEY_PREFIX}no-traffic`;
const BROKEN_WIDGETS_KEY = `${BOARD_CHECK_KEY_PREFIX}widgets`;

const MISSING_ATTRIBUTE_REASON = "missing-attribute";

/** Why a widget shows nothing: a slug for its key, and a sentence for its person. */
export type WidgetFault = Readonly<{ reason: string; words: string }>;

export type BrokenWidget = Readonly<{ id: string; name: string; fault: WidgetFault }>;

/** A card the check files, before the run puts its own ids and dates on it. */
export type BoardCheckCard = Readonly<{
  key: string;
  title: string;
  body: string;
  tone: InsightTone;
  validDays: number;
  widget: Readonly<{ id: string; name: string }> | null;
}>;

/**
 * `isFromStatementAlone`: no stored value and no project's settings can raise it, so it is as
 * true of the project a board reads as of the one the check ran the query in.
 * `mayBeFromValue`: a parameter's value can raise it, so another value may not.
 */
type QueryFault = WidgetFault &
  Readonly<{ isFromStatementAlone: boolean; mayBeFromValue?: boolean }>;

/**
 * The failures that are the query's own, so it fails for everyone until someone changes it.
 * An allowlist: a limit, a timeout, an outage or a missing permission is no broken widget.
 */
const FAULTS: Readonly<Record<string, QueryFault>> = {
  lwql_unparseable: {
    reason: "unreadable",
    isFromStatementAlone: true,
    words: "Its query has a mistake in how it is written, so it cannot run.",
  },
  lwql_unknown_identifier: {
    reason: "unknown-field",
    isFromStatementAlone: true,
    words: "Its query asks for a field that does not exist.",
  },
  lwql_invalid_query: {
    reason: "rejected",
    isFromStatementAlone: false,
    mayBeFromValue: true,
    words: "Its query fails when it runs.",
  },
  lwql_not_permitted: {
    reason: "not-allowed",
    isFromStatementAlone: false,
    words: "Its query uses something that widgets are not allowed to use.",
  },
  lwql_reserved_parameter_type: {
    reason: "board-setting-type",
    isFromStatementAlone: true,
    words:
      "Its query reads one of the board's own settings, such as the period, in the wrong format.",
  },
  lwql_reserved_parameter_supplied: {
    reason: "board-setting-set",
    isFromStatementAlone: true,
    words: "Its query sets a value that only the board can set, such as the period.",
  },
  lwql_granularity_parameter_type: {
    reason: "time-step-type",
    isFromStatementAlone: true,
    words: "Its query reads the board's time step in the wrong format.",
  },
  lwql_table_modifier_unsupported: {
    reason: "table-modifier",
    isFromStatementAlone: true,
    words: "Its query uses FINAL or SAMPLE, which do not work in a widget.",
  },
  lwql_view_shadowed: {
    reason: "name-taken",
    isFromStatementAlone: false,
    words: "Its query gives one of its own steps a name that LangWatch already uses for a table.",
  },
};

/** A name out of a query or a widget: one line, cut to `max`. */
function oneLine({ text, max }: { text: string; max: number }): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** A failure read: the query's own, with what is wrong, or something else's. */
type QueryFailure =
  | Readonly<{
      isBroken: true;
      isFromStatementAlone: boolean;
      mayBeFromValue: boolean;
      fault: WidgetFault;
    }>
  | Readonly<{ isBroken: false }>;

const NOT_THE_QUERY: QueryFailure = { isBroken: false };

/** Refusals that turn on who asks and name no gate: a view withheld, or a `*` over such fields. */
const PERSONAL_VIOLATIONS: ReadonlySet<string> = new Set<LangWatchQLViolationCode>([
  "TABLE_NOT_ALLOWED",
  "WILDCARD_NOT_ALLOWED",
]);

/** The violations known to refuse the query for anyone, by code; one that cannot be read is not. */
function codesRefusingAnyone(violations: unknown): string[] {
  if (!Array.isArray(violations)) return [];
  return violations.flatMap((violation: unknown) => {
    if (typeof violation !== "object" || violation === null) return [];
    const { code } = violation as { code?: unknown };
    if (typeof code !== "string" || PERSONAL_VIOLATIONS.has(code)) return [];
    return findLangWatchQLMissingGates([violation]).length === 0 ? [code] : [];
  });
}

/**
 * What a refused query lacks, by violation: something to add, and nothing to take out. The fault
 * keeps its reason, which names its card, so a card already open is not filed twice.
 */
const MISSING_PART_WORDS: ReadonlyMap<string, string> = new Map<LangWatchQLViolationCode, string>([
  ["TIME_RANGE_REQUIRED", "Its query needs a time range."],
  ["LIMIT_REQUIRED_PER_BRANCH", "Each part of its query needs its own row limit."],
]);

/** What the query lacks, when that is all that is wrong; undefined beside any other refusal. */
function describeMissingParts(codes: readonly string[]): string | undefined {
  if (!codes.every((code) => MISSING_PART_WORDS.has(code))) return undefined;
  return [...new Set(codes.map((code) => MISSING_PART_WORDS.get(code)))].join(" ");
}

/** What this failure tells beyond its code; undefined when the code's own words say it all. */
function describeFailureDetail({
  code,
  meta,
}: Pick<HandledError, "code" | "meta">): string | undefined {
  if (code === "lwql_not_permitted") {
    return describeMissingParts(codesRefusingAnyone(meta?.violations));
  }
  const field = code === "lwql_unknown_identifier" ? meta?.identifier : undefined;
  if (typeof field !== "string" || field.trim() === "") return undefined;
  const name = oneLine({ text: field, max: MAX_FIELD_NAME_LENGTH });
  return `Its query asks for a field named "${name}", which does not exist.`;
}

/** Whether a query failed because it is broken itself, and what is broken about it. */
export function readQueryFailure(error: unknown): QueryFailure {
  if (!HandledError.isHandled(error)) return NOT_THE_QUERY;
  const { code, meta } = error;
  // Refused only for what this person may not see, the query may run for someone who may.
  if (code === "lwql_not_permitted" && codesRefusingAnyone(meta?.violations).length === 0) {
    return NOT_THE_QUERY;
  }
  const known = Object.hasOwn(FAULTS, code) ? FAULTS[code] : undefined;
  if (!known) return NOT_THE_QUERY;
  const { isFromStatementAlone, mayBeFromValue = false, reason } = known;
  const words = describeFailureDetail({ code, meta }) ?? known.words;
  return { isBroken: true, isFromStatementAlone, mayBeFromValue, fault: { reason, words } };
}

/** The fault of an empty widget that reads attributes no trace has had; `keys` is never empty. */
export function missingAttributeFault({ keys }: { keys: readonly string[] }): WidgetFault {
  const named = keys
    .slice(0, MAX_ATTRIBUTES_NAMED)
    .map((key) => `"${oneLine({ text: key, max: MAX_FIELD_NAME_LENGTH })}"`);
  const rest = keys.length - named.length;
  const last = rest > 0 ? `${rest} more` : named.pop();
  const list = named.length > 0 ? `${named.join(", ")} and ${last}` : last;
  const attributes = keys.length === 1 ? "the attribute" : "the attributes";
  return {
    reason: MISSING_ATTRIBUTE_REASON,
    words: `Its query reads ${attributes} ${list}, which no trace has had in the last ${UNSEEN_ATTRIBUTE_DAYS} days.`,
  };
}

const TIME_TYPE = /^(?:(?:Nullable|LowCardinality)\()*Date(?:32|Time|Time64)?\b/;
const NUMBER_TYPE = /^(?:(?:Nullable|LowCardinality)\()*(?:U?Int|Float|Decimal)\d*\b/;

/** Wide numbers arrive as text, so a number column's text is read as the number it holds. */
function isEmptyCell({ value, type }: { value: unknown; type: string }): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value === "number") return value === 0 || Number.isNaN(value);
  if (typeof value !== "string" || !NUMBER_TYPE.test(type)) return false;
  return Number(value) === 0 || /^-?nan$/i.test(value);
}

/** Whether a result shows nothing: no rows, or rows that hold only times, zeros and blanks. */
export function isEmptyResult({
  columns,
  rows,
}: Pick<LangWatchQLQueryResult, "columns" | "rows">): boolean {
  const types = new Map(columns.map(({ name, type }) => [name, type]));
  return rows.every((row) =>
    Object.entries(row).every(([name, value]) => {
      const type = types.get(name) ?? "";
      return TIME_TYPE.test(type) || isEmptyCell({ value, type });
    }),
  );
}

/** Whether the board check filed this card; Langy is never shown one, so it renews none. */
export function isBoardCheckCard({ findingKey }: Pick<InsightEntry, "findingKey">): boolean {
  return findingKey?.startsWith(BOARD_CHECK_KEY_PREFIX) ?? false;
}

/**
 * The problems a run files no card for: each with a card open on this board, whenever it was
 * filed, and each the run's earlier attempt filed, done or not. An attempt's own cards carry the
 * run's slot, and a late run's slot may be older than another run's card.
 */
export function openBoardCheckKeys({
  entries,
  filedBefore,
  boardId,
  slot,
  actionsEnabled,
}: {
  entries: readonly InsightEntry[];
  /** The cards an earlier attempt of the same run filed. */
  filedBefore: readonly InsightEntry[];
  boardId: string;
  slot: number;
  /** `release_insight_actions` for the project: off, a stored postponement holds nothing open. */
  actionsEnabled: boolean;
}): Set<string> {
  const open = entries.filter((entry) => {
    if (entry.board?.id !== boardId || !isBoardCheckCard(entry)) return false;
    const folder = insightFolder({ entry, now: slot, actionsOn: actionsEnabled });
    return folder !== "archived" && folder !== "stale";
  });
  return new Set([...open, ...filedBefore].flatMap(({ findingKey }) => findingKey ?? []));
}

/** A missing attribute may be the application's to send again, and not the query's to change. */
const SEND_ATTRIBUTE_WORDS =
  "If your application should send a missing attribute, check that it still does, under exactly that name. If it should not, the query needs to change.";

/** What to do about it: a From LangWatch board is changed in a copy of one's own. */
function fixWords({
  kind,
  widgets,
}: {
  kind: InsightRunBoard["kind"];
  widgets: readonly BrokenWidget[];
}): string {
  const widget = widgets.length === 1 ? "the widget" : "each widget";
  const fix =
    kind === "template"
      ? `This board comes from LangWatch. Choose "Duplicate to edit" on it, then open ${widget} in your copy and fix its query.`
      : `Open ${widget} and fix its query, or ask Langy to fix it for you.`;
  const isAttributeMissing = widgets.some(({ fault }) => fault.reason === MISSING_ATTRIBUTE_REASON);
  return isAttributeMissing ? `${SEND_ATTRIBUTE_WORDS}\n\n${fix}` : fix;
}

function widgetKey({ id, fault }: BrokenWidget): string {
  return `${BOARD_CHECK_KEY_PREFIX}widget:${id}:${fault.reason}`;
}

function brokenWidgetCard({
  widget,
  kind,
}: {
  widget: BrokenWidget;
  kind: InsightRunBoard["kind"];
}): BoardCheckCard {
  const { id, name, fault } = widget;
  return {
    key: widgetKey(widget),
    title: `"${oneLine({ text: name, max: MAX_WIDGET_NAME_IN_TITLE })}" cannot show its data`,
    body: `${fault.words}\n\n${fixWords({ kind, widgets: [widget] })}`,
    tone: "bad",
    validDays: DEFAULT_INSIGHT_VALID_DAYS,
    widget: { id, name },
  };
}

function brokenWidgetsCard({
  widgets,
  kind,
}: {
  widgets: readonly BrokenWidget[];
  kind: InsightRunBoard["kind"];
}): BoardCheckCard {
  const named = widgets
    .slice(0, MAX_WIDGETS_NAMED)
    .map(({ name, fault }) => `"${name}": ${fault.words}`);
  const rest = widgets.length - named.length;
  const list = rest > 0 ? [...named, `And ${rest} more.`] : named;
  return {
    key: BROKEN_WIDGETS_KEY,
    title: `${widgets.length} widgets on this board cannot show their data`,
    body: `${list.join("\n")}\n\n${fixWords({ kind, widgets })}`,
    tone: "bad",
    validDays: DEFAULT_INSIGHT_VALID_DAYS,
    widget: null,
  };
}

function noTrafficCard({ since }: { since: number }): BoardCheckCard {
  const day = format(since, "d MMMM yyyy", { timeZone: "UTC" });
  return {
    key: NO_TRAFFIC_KEY,
    title: "This project has no new traces",
    body: `No trace in this project started on or after ${day} (UTC), so this board may have nothing new to show.\n\nIf you expected some, check that your application is running and still sends its traces to LangWatch.`,
    tone: "watch",
    validDays: DEFAULT_INSIGHT_VALID_DAYS,
    widget: null,
  };
}

/** Each widget problem with no open card; none while the one card for many is still open. */
function widgetCards({
  broken,
  openKeys,
  kind,
}: {
  broken: readonly BrokenWidget[];
  openKeys: ReadonlySet<string>;
  kind: InsightRunBoard["kind"];
}): BoardCheckCard[] {
  if (openKeys.has(BROKEN_WIDGETS_KEY)) return [];
  const widgets = broken.filter((widget) => !openKeys.has(widgetKey(widget)));
  if (widgets.length > MAX_BROKEN_WIDGET_CARDS) return [brokenWidgetsCard({ widgets, kind })];
  return widgets.map((widget) => brokenWidgetCard({ widget, kind }));
}

/**
 * The cards to file for what the check found. A problem whose card is still open files nothing;
 * once that card is done or expired, the problem is filed again.
 */
export function boardCheckCards({
  broken,
  quietSince,
  openKeys,
  kind,
}: {
  broken: readonly BrokenWidget[];
  /** The start of the window no trace arrived in, in epoch milliseconds; null when some did. */
  quietSince: number | null;
  /** What {@link openBoardCheckKeys} answers. */
  openKeys: ReadonlySet<string>;
  kind: InsightRunBoard["kind"];
}): BoardCheckCard[] {
  const quiet =
    quietSince === null || openKeys.has(NO_TRAFFIC_KEY)
      ? []
      : [noTrafficCard({ since: quietSince })];
  return [...quiet, ...widgetCards({ broken, openKeys, kind })];
}
