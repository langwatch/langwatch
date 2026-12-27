import { isUnroutableTenant } from "./stored-error-redaction.ts";
import type { StoredErrorRow, StoredErrorRows } from "./stored-error-redaction.ts";

/** One stored version of a row, in the week (the table's partition) that holds it. */
export interface StoredErrorVersion {
  key: string;
  week: number;
  /** A 64-bit integer as text. */
  version: string;
  /** Whether the version is past its retention, so ClickHouse may delete it. */
  isPastRetention: boolean;
  /** Whether a copy 1 ms newer would land in the next week, where it replaces nothing. */
  isWeekEdge: boolean;
}

/** The reads and the one delete a survey of the rows still holding a key needs. */
export interface StoredErrorLeftoverRows<Row extends StoredErrorRow> extends Pick<
  StoredErrorRows<Row>,
  "findTenantsWithSecretShapedErrors" | "findWeeks" | "findRowsWithSecretShapedErrors"
> {
  /** Every stored version of the rows named, in every week. */
  findVersions(params: {
    tenantId: string;
    keys: readonly string[];
  }): Promise<StoredErrorVersion[]>;
  /** The newest version in the week of each row named. */
  findNewestRows(params: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<Row[]>;
  /** Deletes the versions past their retention of the rows named, in one week, and no other. */
  deleteExpiredRows(params: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<void>;
}

/** Why the cleanup keeps a row that holds a key: no copy can replace it in place. */
export const STORED_ERROR_KEPT_REASONS = ["past_retention", "week_edge", "tied_version"] as const;
export type StoredErrorKeptReason = (typeof STORED_ERROR_KEPT_REASONS)[number];

/** Counts of a project's rows whose newest version in a week still holds a key; never a text. */
export interface StoredErrorLeftovers {
  keyLikeRows: number;
  /** Rows `--apply` rewrites; the rest it keeps, each for one of the three reasons. */
  rewritable: number;
  pastRetention: number;
  weekEdge: number;
  tiedVersion: number;
  /** Rows `--delete-expired` may delete: past retention, and with a clean copy where one is due. */
  deletable: number;
  /** The kept rows per week (as `toYearWeek`) and reason. */
  keptByWeek: { week: number; reason: StoredErrorKeptReason; rows: number }[];
  oldestWeek: number | null;
  /** False when the survey stopped at its page limit, so more rows may be left. */
  isComplete: boolean;
}

interface LeftoverRow {
  key: string;
  reason: StoredErrorKeptReason | null;
  isDeletable: boolean;
}

interface LeftoverReads<Row extends StoredErrorRow> {
  rows: StoredErrorLeftoverRows<Row>;
  /** The row with its error texts redacted; equal to it when none held a key. */
  redact: (row: Row) => Row;
}

const ROW_PAGE = 200;

const holdsKey = <Row>(row: Row, redact: (row: Row) => Row): boolean =>
  JSON.stringify(redact(row)) !== JSON.stringify(row);

function groupedBy<Item, Key>(
  items: readonly Item[],
  keyOf: (item: Item) => Key,
): Map<Key, Item[]> {
  const groups = new Map<Key, Item[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

const isNewer = (left: StoredErrorVersion, right: StoredErrorVersion): boolean =>
  BigInt(left.version) > BigInt(right.version);

const newestFirst = (versions: readonly StoredErrorVersion[]): StoredErrorVersion[] =>
  versions.toSorted((left, right) => Number(BigInt(right.version) - BigInt(left.version)));

/** What stands in the way of replacing one row in its week, from its stored versions. */
function standingOf({ versions, week }: { versions: StoredErrorVersion[]; week: number }): {
  reason: StoredErrorKeptReason | null;
  isExpired: boolean;
  /** The newest version of another week, when it is newer than this week's own. */
  successor: StoredErrorVersion | undefined;
} {
  const [own] = newestFirst(versions.filter((version) => version.week === week));
  if (own === undefined) return { reason: null, isExpired: false, successor: undefined };
  const next = String(BigInt(own.version) + 1n);
  const isTied = versions.some((version) => version.week !== week && version.version === next);
  // Deleting the newest version shows the one before it, so that one must have expired as well.
  const isExpired = versions
    .filter((version) => !isNewer(version, own))
    .every((version) => version.isPastRetention);
  const [newest] = newestFirst(versions.filter((version) => version.week !== week));
  let reason: StoredErrorKeptReason | null = isExpired ? "past_retention" : null;
  if (isTied) reason = "tied_version";
  if (own.isWeekEdge) reason = "week_edge";
  return {
    reason,
    isExpired,
    successor: newest && isNewer(newest, own) ? newest : undefined,
  };
}

/** Each of one week's rows holding a key, with why it is kept and whether it may be deleted. */
async function classify<Row extends StoredErrorRow>({
  rows,
  redact,
  tenantId,
  week,
  keys,
}: LeftoverReads<Row> & {
  tenantId: string;
  week: number;
  keys: readonly string[];
}): Promise<LeftoverRow[]> {
  const versions = groupedBy(await rows.findVersions({ tenantId, keys }), ({ key }) => key);
  const standings = keys.map((key) => ({
    key,
    ...standingOf({ versions: versions.get(key) ?? [], week }),
  }));
  const isEdge = (reason: StoredErrorKeptReason | null) =>
    reason === "week_edge" || reason === "tied_version";
  const successors = standings.flatMap(({ key, reason, isExpired, successor }) =>
    isEdge(reason) && isExpired && successor ? [{ key, week: successor.week }] : [],
  );
  const cleanKeys = new Set<string>();
  for (const [copyWeek, copies] of groupedBy(successors, (copy) => copy.week)) {
    const copyKeys = copies.map(({ key }) => key);
    const copyRows = await rows.findNewestRows({ tenantId, week: copyWeek, keys: copyKeys });
    for (const row of copyRows) if (!holdsKey(row, redact)) cleanKeys.add(row.key);
  }
  return standings.map(({ key, reason, isExpired }) => ({
    key,
    reason,
    isDeletable: isExpired && (!isEdge(reason) || cleanKeys.has(key)),
  }));
}

/** A project's rows holding a key, a page of one week at a time. */
async function* leftoverPages<Row extends StoredErrorRow>({
  rows,
  redact,
  tenantId,
  signal,
}: LeftoverReads<Row> & {
  tenantId: string;
  signal: AbortSignal;
}): AsyncGenerator<{ week: number; found: LeftoverRow[] }> {
  for (const week of await rows.findWeeks({ tenantId, afterWeek: 0 })) {
    let afterKey: string | null = "";
    while (afterKey !== null) {
      signal.throwIfAborted();
      const page = await rows.findRowsWithSecretShapedErrors({
        tenantId,
        week,
        afterKey,
        limit: ROW_PAGE,
      });
      const keys = page.rows.filter((row) => holdsKey(row, redact)).map((row) => row.key);
      const found = keys.length === 0 ? [] : await classify({ rows, redact, tenantId, week, keys });
      yield { week, found };
      afterKey = page.nextKey;
    }
  }
}

/** Counts a project's rows that still hold a key, and why each is kept. It writes nothing. */
export async function surveyStoredErrors<Row extends StoredErrorRow>({
  maxPages = Infinity,
  ...reads
}: LeftoverReads<Row> & {
  tenantId: string;
  signal: AbortSignal;
  /** Pages of rows read at most; a survey stopped by it is not complete. */
  maxPages?: number;
}): Promise<StoredErrorLeftovers> {
  const counts = { past_retention: 0, week_edge: 0, tied_version: 0 };
  const kept = new Map<string, StoredErrorLeftovers["keptByWeek"][number]>();
  let keyLikeRows = 0;
  let deletable = 0;
  let oldestWeek: number | null = null;
  let isComplete = true;
  let pages = 0;
  for await (const { week, found } of leftoverPages(reads)) {
    if (pages === maxPages) {
      isComplete = false;
      break;
    }
    pages += 1;
    if (found.length > 0) oldestWeek ??= week;
    keyLikeRows += found.length;
    for (const { reason, isDeletable } of found) {
      if (isDeletable) deletable += 1;
      if (reason === null) continue;
      counts[reason] += 1;
      const at = `${week}/${reason}`;
      kept.set(at, { week, reason, rows: (kept.get(at)?.rows ?? 0) + 1 });
    }
  }
  const { past_retention: pastRetention, week_edge: weekEdge, tied_version: tiedVersion } = counts;
  return {
    keyLikeRows,
    rewritable: keyLikeRows - pastRetention - weekEdge - tiedVersion,
    pastRetention,
    weekEdge,
    tiedVersion,
    deletable,
    keptByWeek: [...kept.values()],
    oldestWeek,
    isComplete,
  };
}

/**
 * Deletes a project's rows that hold a key and are past their retention. A row no copy could
 * replace goes only when a newer version without a key exists. Returns how many it deleted.
 */
export async function deleteExpiredStoredErrors<Row extends StoredErrorRow>(
  reads: LeftoverReads<Row> & { tenantId: string; signal: AbortSignal },
): Promise<number> {
  let deleted = 0;
  for await (const { week, found } of leftoverPages(reads)) {
    const keys = found.filter(({ isDeletable }) => isDeletable).map(({ key }) => key);
    if (keys.length === 0) continue;
    reads.signal.throwIfAborted();
    await reads.rows.deleteExpiredRows({ tenantId: reads.tenantId, week, keys });
    deleted += keys.length;
  }
  return deleted;
}

export interface StoredErrorLeftoversQuery {
  /** One project; else the projects after `afterProjectId` that may hold a key, by id. */
  projectId?: string;
  afterProjectId?: string;
  limit: number;
}

/** A page of projects whose stored error texts still hold a key. */
export interface StoredErrorLeftoversPage {
  projects: ({
    projectId: string;
    /** False for a project no ClickHouse route reaches: its rows could not be counted. */
    isReachable: boolean;
  } & StoredErrorLeftovers)[];
  /** The last project looked at while more may follow; null at the end. */
  nextProjectId: string | null;
}

/** Pages of rows a listing reads of one project, so one answer stays bounded. */
const LISTED_PROJECT_PAGES = 25;

const NOTHING_COUNTED: StoredErrorLeftovers = {
  keyLikeRows: 0,
  rewritable: 0,
  pastRetention: 0,
  weekEdge: 0,
  tiedVersion: 0,
  deletable: 0,
  keptByWeek: [],
  oldestWeek: null,
  isComplete: false,
};

/** Surveys up to `limit` projects; one without a key in its texts is left out of the answer. */
export async function listStoredErrorLeftovers<Row extends StoredErrorRow>({
  projectId,
  afterProjectId = "",
  limit,
  ...reads
}: LeftoverReads<Row> & StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage> {
  const looked =
    projectId === undefined
      ? await reads.rows.findTenantsWithSecretShapedErrors({ afterTenantId: afterProjectId, limit })
      : [projectId];
  const projects: StoredErrorLeftoversPage["projects"] = [];
  for (const tenantId of looked) {
    const { signal } = new AbortController();
    try {
      const survey = { ...reads, tenantId, signal, maxPages: LISTED_PROJECT_PAGES };
      const leftovers = await surveyStoredErrors(survey);
      if (leftovers.keyLikeRows === 0 && leftovers.isComplete) continue;
      projects.push({ projectId: tenantId, isReachable: true, ...leftovers });
    } catch (error) {
      if (!isUnroutableTenant({ error, tenantId })) throw error;
      projects.push({ projectId: tenantId, isReachable: false, ...NOTHING_COUNTED });
    }
  }
  const isLast = projectId !== undefined || looked.length < limit;
  return { projects, nextProjectId: isLast ? null : looked.at(-1)! };
}
