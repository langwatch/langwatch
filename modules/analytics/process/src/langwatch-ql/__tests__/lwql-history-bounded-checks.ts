/**
 * The history-bound measurement's pass criteria, each a list of the views that fail it.
 * @see specs/lwql/dedup-floor.feature
 */
import { TENANT_COLUMN } from "../../rules/lwql-view-catalog.rules.ts";
import { LWQL_DEFAULT_DEDUP_STRATEGY } from "../../rules/lwql-view-dedup-shape.rules.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { HISTORY_TENANTS, instantAs, type SeededSource } from "./lwql-history-bounded-seed.ts";
import { median, mib, type Run } from "./stock-widgets-measurement.ts";

/** The share of the extra history a bounded read may read again; an unbounded one reads ~1. */
const MAX_SLOPE = 0.2;
/** Below this the seed does not make a floored view's plain read grow, so proves nothing. */
const MIN_CONTROL_SLOPE = 0.5;
/** A debt whose waived metric grows less than this no longer owes anything. */
const STALE_DEBT_SLOPE = 0.05;
/** Ten times the history may raise a peak this far: the same read peaked up to 1.63x. */
const MAX_MEMORY_RATIO = 2;
/** The bytes a twin may read over its plain view's: the most measured is 1.305 (logs' usage). */
const MAX_BYTES_OVER_PLAIN = 1.5;
/** Below this a peak is the query's fixed cost, too small for a ratio to mean growth. */
const MEMORY_FLOOR_BYTES = 16 * 2 ** 20;
/** A twin may peak this far over its plain view: coding_sessions peaked up to 1.19x. */
const WIDE_NOISE_OVER_PLAIN = 1.3;
/** A memory debt's twin may peak this far over plain: coding_session_events peaked 1.06x. */
const MAX_WAIVED_MEMORY_OVER_PLAIN = 1.5;

/** Per joined view, a count only its join fills: a row's own columns cannot fake it. */
export const JOIN_PROBES: Readonly<Record<string, string>> = {
  coding_tool_results: "countIf(SessionId != '')",
  coding_session_events: "countIf(EventKind = 'model_call' AND notEmpty(Attributes))",
};

export type Answer = { rows: number; hash: string; joined: number };
export type Read = Run & { answer?: Answer };
type ByTenant<T> = { short: T; long: T };
export type Report = Record<string, Record<string, unknown>>;

/** One view's reads over the hour as the caller: as sent, and as written for the reference. */
export interface Measured {
  readonly view: LangWatchQLViewDefinition;
  readonly isFloored: boolean;
  /** Whether a floored view's statement was sent to its twin. */
  readonly isRewritten: boolean;
  readonly served: ByTenant<Read>;
  readonly reference: ByTenant<Read>;
  readonly source: SeededSource;
}

/** A rows-read debt's reads over the hour, three per tenant, and whether it waives memory. */
export type HistoryPeaks = { name: string; waivesMemory: boolean; short: Read[]; long: Read[] };
/** A keyed or joined view's reads over 90 days, three each way, and whether it waives memory. */
export type WidePeaks = { name: string; waivesMemory: boolean; twin: Read[]; plain: Read[] };
/** A floored view's twin set against its plain view, for the longer history. */
export type RowComparison = {
  name: string;
  isRewritten: boolean;
  twinRows: number;
  onlyTwin: number;
  onlyPlain: number;
};

const instant = (ms: number) =>
  `toDateTime64('${new Date(ms).toISOString().slice(0, 23).replace("T", " ")}', 3, 'UTC')`;

export const debtOf = (view: LangWatchQLViewDefinition) => {
  const exemption = view.dedup.historyExemption;
  return exemption?.kind === "debt" ? exemption : undefined;
};

/** Whether `view`'s debt waives rows read, its memory waived too or not. */
export const waivesRowsRead = (view: LangWatchQLViewDefinition) => {
  const waives = debtOf(view)?.waives;
  return waives === "rowsRead" || waives === "rowsReadAndMemory";
};

/** The exposed column holding the view's tenant, for a read made without a row policy. */
function tenantColumnOf(view: LangWatchQLViewDefinition): string {
  const physical = view.tenantColumn ?? TENANT_COLUMN;
  const column = view.columns.find(
    ({ sourceColumns }) => sourceColumns.length === 1 && sourceColumns[0] === physical,
  );
  return column?.name ?? TENANT_COLUMN;
}

/** `SELECT *` of `view` from `from` on its time column, and only `tenantId`'s rows if given. */
export function windowed({
  view,
  from,
  database,
  tenantId,
}: {
  view: LangWatchQLViewDefinition;
  from: number;
  database?: string;
  tenantId?: string;
}): string {
  const time = view.columns.find((column) => column.name === view.timeColumn);
  if (time === undefined) throw new Error(`${view.name} has no time column to bound a read on`);
  const relation = database === undefined ? view.name : `${database}.${view.name}`;
  const tenant = tenantId === undefined ? "" : `${tenantColumnOf(view)} = '${tenantId}' AND `;
  const bound = instantAs({ type: time.type, instant: instant(from) });
  return `SELECT * FROM ${relation} WHERE ${tenant}${time.name} >= ${bound}`;
}

/** Every column read, so bytes read and memory follow the payload, and the join's own count. */
export const answered = ({ view, sql }: { view: LangWatchQLViewDefinition; sql: string }) =>
  `SELECT count() AS n, sum(cityHash64(*)) AS h, ${JOIN_PROBES[view.name] ?? "0"} AS joined\n` +
  `FROM (\n${sql}\n)`;

export const answerOf = (row: Record<string, unknown> | undefined): Answer => ({
  rows: Number(row?.n),
  hash: String(row?.h),
  joined: Number(row?.joined),
});

const slopeOf = ({ short, long, extra }: { short: number; long: number; extra: number }) =>
  (long - short) / extra;

/** Rows and bytes read past the shorter history's, as shares of the rows the longer one adds. */
function slopes({ served, reference, source }: Measured) {
  const extra = source.long - source.short;
  const bytesPerRow = reference.long.bytesRead / Math.max(reference.long.rowsRead, 1);
  return {
    rows: slopeOf({ short: served.short.rowsRead, long: served.long.rowsRead, extra }),
    bytes: slopeOf({
      short: served.short.bytesRead,
      long: served.long.bytesRead,
      extra: extra * bytesPerRow,
    }),
    control: slopeOf({ short: reference.short.rowsRead, long: reference.long.rowsRead, extra }),
  };
}

function slopeFailure(entry: Measured): string[] {
  const waives = debtOf(entry.view)?.waives;
  const isRowsDebt = waivesRowsRead(entry.view);
  const { rows, bytes } = slopes(entry);
  const refusal = entry.served.long.refusal ?? entry.served.short.refusal;
  // A rows-read debt waives bytes too, which follow the rows its twin keeps; a twin
  // reading far more bytes than its plain view for either tenant is worse than no twin.
  const aboveView = HISTORY_TENANTS.filter(
    ({ name }) =>
      entry.served[name].bytesRead > MAX_BYTES_OVER_PLAIN * entry.reference[name].bytesRead,
  );
  const broken = [
    entry.isFloored && !entry.isRewritten ? "not sent to its twin" : "",
    refusal !== undefined && waives !== "all" ? `refused (${refusal})` : "",
    waives === undefined && rows > MAX_SLOPE ? `rows ${rows.toFixed(3)}` : "",
    waives === undefined && bytes > MAX_SLOPE ? `bytes ${bytes.toFixed(3)}` : "",
    isRowsDebt && aboveView.length > 0
      ? `bytes over ${MAX_BYTES_OVER_PLAIN}x the plain view's for ` +
        aboveView.map(({ name }) => name).join(", ")
      : "",
  ].filter((reason) => reason !== "");
  return broken.length === 0 ? [] : [`${entry.view.name}: ${broken.join(", ")}`];
}

/** Each view whose rows or bytes grow with history past what its debt waives. */
export const slopeFailures = (entries: readonly Measured[]) => entries.flatMap(slopeFailure);

/** A plain read refused for memory on the longer history alone: it reads that history. */
const isRefusedForHistory = ({ reference }: Measured) =>
  reference.short.refusal === undefined && reference.long.refusal === "query_memory_exceeded";

function controlFailure(entry: Measured): string[] {
  // FINAL keeps the caller's bound at the partitions, and a settled GROUP BY keeps the time
  // column, so the bound reaches the scan below it: neither plain read can grow.
  const strategy = entry.view.dedup.strategy ?? LWQL_DEFAULT_DEDUP_STRATEGY;
  if (strategy === "final" && entry.view.join === undefined) return [];
  if (strategy === "settled") return [];
  if (isRefusedForHistory(entry)) return [];
  const refusal = entry.reference.long.refusal ?? entry.reference.short.refusal;
  if (refusal !== undefined) return [`${entry.view.name}: plain read refused (${refusal})`];
  const { control } = slopes(entry);
  return control < MIN_CONTROL_SLOPE ? [`${entry.view.name}: ${control.toFixed(3)}`] : [];
}

/** Each floored view whose plain read is refused or does not grow with the seed's history. */
export const controlFailures = (floored: readonly Measured[]) => floored.flatMap(controlFailure);

/** Each twin that was not sent, returned nothing, or differs from its plain view. */
export const equalityFailures = (compared: readonly RowComparison[]) =>
  compared.flatMap((result) =>
    result.isRewritten && result.twinRows > 0 && result.onlyTwin + result.onlyPlain === 0
      ? []
      : [JSON.stringify(result)],
  );

/** Each joined view whose join filled nothing for a tenant. */
export const joinFailures = (joined: readonly Measured[]) =>
  joined.flatMap(({ view, served }) =>
    [served.short, served.long].some((read) => !((read.answer?.joined ?? 0) > 0))
      ? [`${view.name}: ${served.short.answer?.joined} / ${served.long.answer?.joined}`]
      : [],
  );

const medianOf = (values: readonly number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

function memoryFailure({ peaks, report }: { peaks: HistoryPeaks; report: Report }): string[] {
  const { name, waivesMemory, short, long } = peaks;
  const [shortPeak, longPeak] = [median(short), median(long)];
  report[name] = {
    ...report[name],
    shortMiB: mib(shortPeak),
    longMiB: mib(longPeak),
    shortParts: medianOf(short.map((run) => run.selectedParts)),
    longParts: medianOf(long.map((run) => run.selectedParts)),
    shortMarks: medianOf(short.map((run) => run.selectedMarks)),
    longMarks: medianOf(long.map((run) => run.selectedMarks)),
  };
  const refused = [...short, ...long].some((run) => run.refusal !== undefined);
  const grows = longPeak > MEMORY_FLOOR_BYTES && longPeak > MAX_MEMORY_RATIO * shortPeak;
  const peaked = `${mib(shortPeak)} → ${mib(longPeak)} MiB`;
  // Only the floor proves a memory waiver stale. The ratio cannot: the same read of
  // coding_session_events, same parts and marks, peaked 1.06x to 1.65x over 24 CI runs.
  if (!refused && waivesMemory) {
    const isFixedCost = longPeak <= MEMORY_FLOOR_BYTES;
    return isFixedCost ? [`${name}: waives memory but peaks ${peaked}; waive rows read only`] : [];
  }
  return refused || grows ? [`${name}: ${peaked}`] : [];
}

/**
 * Each rows-read debt refused, or whose median peak grows with history unless it waives memory,
 * or that waives memory and peaks under the floor; peaks go in `report`.
 */
export const memoryFailures = ({
  measured,
  report,
}: {
  measured: readonly HistoryPeaks[];
  report: Report;
}) => measured.flatMap((peaks) => memoryFailure({ peaks, report }));

const isRefused = (runs: readonly Read[]) => runs.some((run) => run.refusal !== undefined);

/** One reading this far inside its bound is outside its noise: more of them change no verdict. */
const SETTLED_MARGIN = 0.85;

/** Whether one read a tenant already shows `long` clearly inside the history's memory bound. */
export function isHistorySettled({
  short,
  long,
  waivesMemory,
}: {
  short: Read;
  long: Read;
  waivesMemory: boolean;
}): boolean {
  if (isRefused([short, long])) return false;
  if (waivesMemory) return SETTLED_MARGIN * long.peakBytes > MEMORY_FLOOR_BYTES;
  return (
    long.peakBytes <= SETTLED_MARGIN * MEMORY_FLOOR_BYTES ||
    long.peakBytes <= SETTLED_MARGIN * MAX_MEMORY_RATIO * short.peakBytes
  );
}

/** Whether one read each way already shows `twin` clearly inside its bound over `plain`. */
export function isWideSettled({
  twin,
  plain,
  waivesMemory,
}: {
  twin: Read;
  plain: Read;
  waivesMemory: boolean;
}): boolean {
  if (isRefused([twin])) return isRefused([plain]);
  const bound = waivesMemory ? MAX_WAIVED_MEMORY_OVER_PLAIN : WIDE_NOISE_OVER_PLAIN;
  return (
    twin.peakBytes <= SETTLED_MARGIN * MEMORY_FLOOR_BYTES ||
    twin.peakBytes <= SETTLED_MARGIN * bound * plain.peakBytes
  );
}

function wideFailure({ peaks, report }: { peaks: WidePeaks; report: Report }): string[] {
  const { name, waivesMemory, twin, plain } = peaks;
  const [twinPeak, plainPeak] = [median(twin), median(plain)];
  report[name] = { ...report[name], wideTwinMiB: mib(twinPeak), wideMiB: mib(plainPeak) };
  if (isRefused(twin) && !isRefused(plain)) return [`${name}: refused only through its twin`];
  // Below the floor a peak is the query's fixed cost, as for the memory check.
  if (twinPeak <= MEMORY_FLOOR_BYTES) return [];
  if (isRefused(twin) || isRefused(plain)) return [];
  // A memory debt's twin peaks about as its plain view does, so a strict bound flips on noise.
  if (waivesMemory) {
    if (twinPeak <= MAX_WAIVED_MEMORY_OVER_PLAIN * plainPeak) return [];
    const over = `over ${MAX_WAIVED_MEMORY_OVER_PLAIN}x plain ${mib(plainPeak)} MiB`;
    return [`${name}: twin ${mib(twinPeak)} MiB ${over}`];
  }
  if (twinPeak <= WIDE_NOISE_OVER_PLAIN * plainPeak) return [];
  const over = `over ${WIDE_NOISE_OVER_PLAIN}x plain ${mib(plainPeak)} MiB`;
  return [`${name}: twin ${mib(twinPeak)} MiB ${over}`];
}

/** Each twin refused where its view is not, or peaking over 1.3x it; peaks go in `report`. */
export const wideFailures = ({
  measured,
  report,
}: {
  measured: readonly WidePeaks[];
  report: Report;
}) => measured.flatMap((peaks) => wideFailure({ peaks, report }));

function staleDebtFailure(entry: Measured): string[] {
  const debt = debtOf(entry.view);
  if (debt === undefined || entry.served.long.refusal !== undefined) return [];
  const { rows, bytes } = slopes(entry);
  const waived = debt.waives === "all" ? [rows, bytes] : [rows];
  return waived.every((slope) => slope <= STALE_DEBT_SLOPE)
    ? [`${entry.view.name}: waives ${debt.waives} but reads ${rows.toFixed(3)}; delete it`]
    : [];
}

/** Each debt whose every waived metric stays flat: its entry owes nothing any more. */
export const staleDebtFailures = (entries: readonly Measured[]) =>
  entries.flatMap(staleDebtFailure);

/** Each view's slopes, rows read and refusal over the hour, added to `report`. */
export function recordSlopes({
  entries,
  report,
}: {
  entries: readonly Measured[];
  report: Report;
}): void {
  for (const entry of entries) {
    const { rows, bytes, control } = slopes(entry);
    const overPlain = (name: "short" | "long") => {
      const ratio = entry.served[name].bytesRead / Math.max(entry.reference[name].bytesRead, 1);
      return Number(ratio.toFixed(3));
    };
    report[entry.view.name] = {
      ...report[entry.view.name],
      floored: entry.isFloored,
      exemption: entry.view.dedup.historyExemption?.kind ?? "",
      rowsSlope: Number(rows.toFixed(3)),
      bytesSlope: Number(bytes.toFixed(3)),
      controlSlope: isRefusedForHistory(entry)
        ? "refused for memory on the long history"
        : Number(control.toFixed(3)),
      shortBytesOverPlain: overPlain("short"),
      longBytesOverPlain: overPlain("long"),
      longRowsRead: entry.served.long.rowsRead,
      refusal: entry.served.long.refusal ?? "",
    };
  }
}
