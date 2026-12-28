/**
 * What Test it and Backtest read: the range the member picked, how many examples of it, the line
 * that says what a run will do, and how its examples are split over requests. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import {
  ONLINE_EVALUATION_TEST_MAX_DAYS,
  type OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import {
  format,
  type Instant,
  nowInstant,
  Temporal,
  toDate,
  toZonedDateTime,
} from "@langwatch/time";

/** How many examples one run may take. */
export const TEST_COUNTS = [5, 10, 20, 50] as const;
export type TestCount = (typeof TEST_COUNTS)[number];

/** A count picked by its value, or `fallback` for anything else. */
export function testCountOf({
  value,
  fallback,
}: {
  value: string;
  fallback: TestCount;
}): TestCount {
  return TEST_COUNTS.find((count) => String(count) === value) ?? fallback;
}

const DAY_RANGES = [
  { key: "1", days: 1, label: "Last 24 hours" },
  { key: "7", days: 7, label: "Last 7 days" },
  { key: "30", days: 30, label: "Last 30 days" },
  { key: "90", days: 90, label: "Last 90 days" },
] as const;
const LATEST_BATCH = { key: "batch", label: "Latest batch" } as const;

export type TestRangeKey = (typeof DAY_RANGES)[number]["key"] | typeof LATEST_BATCH.key;

/** A picked range: a preset, or a custom one as the text its two date fields hold. */
export type TestRange =
  | Readonly<{ kind: "preset"; key: TestRangeKey }>
  | Readonly<{ kind: "custom"; start: string; end: string }>;

export const LAST_SEVEN_DAYS: TestRange = { kind: "preset", key: "7" };
export const LAST_NINETY_DAYS: TestRange = { kind: "preset", key: "90" };
/** What the longest preset reads. */
export const LONGEST_WINDOW = { days: 90 } as const;
export const LATEST_BATCH_RANGE: TestRange = { kind: "preset", key: LATEST_BATCH.key };

/** The ranges the menu lists, the latest batch first where there is one. */
export function testRangePresetsOf({
  hasLatestBatch,
}: {
  hasLatestBatch: boolean;
}): readonly Readonly<{ key: TestRangeKey; label: string }>[] {
  return hasLatestBatch ? [LATEST_BATCH, ...DAY_RANGES] : DAY_RANGES;
}

/** The range in effect: the default until one is picked, and off batch level no latest batch. */
export function testRangeInEffect({
  picked,
  isBatch,
}: {
  picked: TestRange | undefined;
  isBatch: boolean;
}): TestRange {
  const isLatestBatch = picked?.kind === "preset" && picked.key === LATEST_BATCH.key;
  if (picked !== undefined && (isBatch || !isLatestBatch)) return picked;
  return isBatch ? LATEST_BATCH_RANGE : LAST_SEVEN_DAYS;
}

/** Whether no preset reads further back than the range. */
export function isLongestRange(range: TestRange): boolean {
  return range.kind === "preset" && range.key === "90";
}

function daysOf(range: TestRange): number | undefined {
  if (range.kind === "custom") return undefined;
  return DAY_RANGES.find((one) => one.key === range.key)?.days;
}

/** A date field's text as an instant in the member's time zone; undefined while incomplete. */
function instantOf(text: string): Instant | undefined {
  try {
    return toZonedDateTime(text).toInstant();
  } catch {
    return undefined;
  }
}

/** Why a custom range cannot be read, in the words under the menu; undefined when it can. */
export function testRangeIssueOf(range: TestRange): string | undefined {
  if (range.kind === "preset") return undefined;
  const from = instantOf(range.start);
  const to = instantOf(range.end);
  if (from === undefined || to === undefined) return "Pick a start and an end date.";
  if (Temporal.Instant.compare(from, to) >= 0) return "The start date must be before the end date.";
  const days = to.since(from).total({ unit: "hours" }) / 24;
  return days > ONLINE_EVALUATION_TEST_MAX_DAYS
    ? `Pick a range of ${ONLINE_EVALUATION_TEST_MAX_DAYS} days or shorter.`
    : undefined;
}

/** The range as a request sends it; undefined for the latest batch, or one that cannot be read. */
export function testWindowOf(range: TestRange): OnlineEvaluationTestWindow | undefined {
  if (range.kind === "preset") {
    const days = daysOf(range);
    return days === undefined ? undefined : { days };
  }
  if (testRangeIssueOf(range) !== undefined) return undefined;
  const from = instantOf(range.start);
  const to = instantOf(range.end);
  return from && to ? { from: from.toString(), to: to.toString() } : undefined;
}

const FIELD_FORMAT = "yyyy-MM-dd'T'HH:mm";

/** What the custom fields hold: the custom range, else the dates the picked preset covers now. */
export function testRangeFieldsOf(range: TestRange): Readonly<{ start: string; end: string }> {
  if (range.kind === "custom") return { start: range.start, end: range.end };
  const now = nowInstant();
  const start = now.subtract({ hours: 24 * (daysOf(range) ?? 1) });
  return { start: format(toDate(start), FIELD_FORMAT), end: format(toDate(now), FIELD_FORMAT) };
}

/** The range's name on the menu: the preset's, or the custom one's two dates. */
export function testRangeLabelOf(range: TestRange): string {
  if (range.kind === "preset") {
    if (range.key === LATEST_BATCH.key) return LATEST_BATCH.label;
    return DAY_RANGES.find((one) => one.key === range.key)?.label ?? "";
  }
  const [from, to] = [instantOf(range.start), instantOf(range.end)];
  if (from === undefined || to === undefined) return "Custom";
  return `${format(toDate(from), "d MMM")} to ${format(toDate(to), "d MMM")}`;
}

const COUNT = new Intl.NumberFormat("en-US");
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const ESTIMATED_DAYS = 7;

/** What the cost strip already counted, which the line below the menus reuses. */
export type TestEstimate = Readonly<{
  /** Matches a day over the last 7 days; absent when they were not all counted. */
  matchedPerDay?: number | undefined;
  /** What one judge call costs; absent when it is not priced. */
  costPerCallUsd?: number | undefined;
  /** The judge calls a model whose price is not known. */
  isUnpriced?: boolean | undefined;
}>;

/** "Latest 5 of about 1,240", or that more matched where no count is at hand. */
function matchedWordsOf({
  listed,
  hasMore,
  range,
  estimate,
}: {
  listed: number;
  hasMore: boolean;
  range: TestRange;
  estimate: TestEstimate;
}): string {
  if (!hasMore) return "";
  const total = Math.round((estimate.matchedPerDay ?? 0) * ESTIMATED_DAYS);
  if (daysOf(range) === ESTIMATED_DAYS && total > listed) {
    return `Latest ${COUNT.format(listed)} of about ${COUNT.format(total)}`;
  }
  // A batch is read in no order, so its first examples are not its latest.
  const isNewestFirst = !(range.kind === "preset" && range.key === LATEST_BATCH.key);
  return `${isNewestFirst ? "Latest " : ""}${COUNT.format(listed)} listed, more matched`;
}

/** What judging this many examples is expected to cost; "" when a call has no price. */
export function testCostWordsOf({
  count,
  costPerCallUsd,
}: {
  count: number;
  costPerCallUsd: number | undefined;
}): string {
  if (costPerCallUsd === undefined || costPerCallUsd <= 0) return "";
  const cost = costPerCallUsd * count;
  return cost < 0.01 ? "under $0.01" : `about ${USD.format(cost)}`;
}

/** How many of the matches the conditions were checked on met them, when others went unchecked. */
export function testCheckedWordsOf({
  listed,
  checkedMatches,
}: {
  listed: number;
  checkedMatches: number | undefined;
}): string | undefined {
  if (checkedMatches === undefined) return undefined;
  return `${COUNT.format(listed)} of the first ${COUNT.format(checkedMatches)} match`;
}

/** The line under the menus before a run; "" when there is nothing to say. */
export function testPlanLineOf(input: {
  listed: number;
  hasMore: boolean;
  checkedMatches?: number | undefined;
  range: TestRange;
  estimate: TestEstimate;
}): string {
  if (input.listed === 0) return "";
  const { listed, checkedMatches, estimate } = input;
  const cost = testCostWordsOf({ count: listed, costPerCallUsd: estimate.costPerCallUsd });
  const billed = estimate.isUnpriced ? "Each call is billed as a test" : "";
  const matched = testCheckedWordsOf({ listed, checkedMatches }) ?? matchedWordsOf(input);
  return [matched, cost && `${cost} to run`, billed].filter((words) => words !== "").join(" · ");
}

/** Said when the project no longer keeps the start of the picked range. */
export function testCutNoteOf(cutToDays: number | null | undefined): string | undefined {
  if (cutToDays === null || cutToDays === undefined) return undefined;
  return `This project keeps traces for ${cutToDays} days, so older ones are not read.`;
}

/** How many examples are judged at once over every request of a run. */
const JUDGED_AT_ONCE = 10;
const REQUESTS_AT_ONCE = 5;
/** How many requests a run is split over before they grow. */
const MOST_REQUESTS = 10;

/**
 * A run's examples split over requests: one each while there are few, so a verdict shows as soon
 * as it is there. More share a request, as each one reads the query again, up to what is judged
 * at once.
 */
export function testRequestsOf<Row>(rows: readonly Row[]): {
  requests: Row[][];
  atOnce: number;
} {
  const size = Math.min(JUDGED_AT_ONCE, Math.max(1, Math.ceil(rows.length / MOST_REQUESTS)));
  const requests: Row[][] = [];
  for (let start = 0; start < rows.length; start += size) {
    requests.push(rows.slice(start, start + size));
  }
  return { requests, atOnce: Math.min(REQUESTS_AT_ONCE, Math.floor(JUDGED_AT_ONCE / size)) };
}
