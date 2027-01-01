import { nowInstant } from "@langwatch/time";

import { pause } from "./stored-error-pause.ts";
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

/** A row with the version its texts were read at. */
export type VersionedStoredErrorRow = StoredErrorRow & { version: string };

/** The reads and the one delete a survey of the rows still holding a key needs. */
export interface StoredErrorLeftoverRows<Row extends VersionedStoredErrorRow> extends Pick<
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
  /**
   * Deletes the versions named, in one week, that are past their retention at `nowSeconds`. May
   * throw an error with `waiting` and `retryAfterMs`: the same is asked again then.
   */
  deleteExpiredRows(params: {
    tenantId: string;
    week: number;
    versions: readonly { key: string; version: string }[];
    nowSeconds: number;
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
  /** The row's stored versions in the week: a delete names them, so a later one stays. */
  versions: { key: string; version: string }[];
}

interface LeftoverReads<Row extends VersionedStoredErrorRow> {
  rows: StoredErrorLeftoverRows<Row>;
  /** The row with its error texts redacted; equal to it when none held a key. */
  redact: (row: Row) => Row;
}

const ROW_PAGE = 200;
/** Versions one delete names: ClickHouse rewrites the week's parts once for each delete. */
const VERSIONS_PER_DELETE = 500;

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

/**
 * What stands in the way of replacing one row in its week, from its stored versions. A copy keeps
 * the newest version's retention, so that one alone says whether the copy would be past it too.
 */
function standingOf({ versions, week }: { versions: StoredErrorVersion[]; week: number }): {
  reason: StoredErrorKeptReason | null;
  /** Whether every version a delete would show in its place has expired as well. */
  isExpired: boolean;
  /** The newest version of this week. */
  own: StoredErrorVersion | undefined;
  /** The newest version of another week, when it is newer than this week's own. */
  successor: StoredErrorVersion | undefined;
} {
  const [own] = newestFirst(versions.filter((version) => version.week === week));
  if (own === undefined) {
    return { reason: null, isExpired: false, own, successor: undefined };
  }
  const next = String(BigInt(own.version) + 1n);
  const isTied = versions.some((version) => version.week !== week && version.version === next);
  const isExpired = versions
    .filter((version) => !isNewer(version, own))
    .every((version) => version.isPastRetention);
  const [newest] = newestFirst(versions.filter((version) => version.week !== week));
  let reason: StoredErrorKeptReason | null = own.isPastRetention ? "past_retention" : null;
  if (isTied) reason = "tied_version";
  if (own.isWeekEdge) reason = "week_edge";
  return {
    reason,
    isExpired,
    own,
    successor: newest && isNewer(newest, own) ? newest : undefined,
  };
}

/** Each of one week's rows holding a key, with why it is kept and whether it may be deleted. */
async function classify<Row extends VersionedStoredErrorRow>({
  rows,
  redact,
  tenantId,
  week,
  leaked,
}: LeftoverReads<Row> & {
  tenantId: string;
  week: number;
  leaked: readonly Row[];
}): Promise<LeftoverRow[]> {
  const keys = leaked.map(({ key }) => key);
  const stored = groupedBy(await rows.findVersions({ tenantId, keys }), ({ key }) => key);
  const standings = leaked.map(({ key, version }) => {
    const { own, isExpired, ...standing } = standingOf({ versions: stored.get(key) ?? [], week });
    // A version stored since the texts were read may hold no key: the next run reads that one.
    return { key, ...standing, isExpired: isExpired && own?.version === version };
  });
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
    versions: (stored.get(key) ?? [])
      .filter((version) => version.week === week)
      .map(({ version }) => ({ key, version })),
  }));
}

/** A project's rows holding a key, a page of one week at a time; a page without rows is passed. */
async function* leftoverPages<Row extends VersionedStoredErrorRow>({
  rows,
  redact,
  tenantId,
  signal,
}: LeftoverReads<Row> & {
  tenantId: string;
  signal: AbortSignal;
}): AsyncGenerator<{ week: number; found: LeftoverRow[]; hasMore: boolean }> {
  const weeks = await rows.findWeeks({ tenantId, afterWeek: 0 });
  for (const week of weeks) {
    let afterKey: string | null = "";
    while (afterKey !== null) {
      signal.throwIfAborted();
      const page = await rows.findRowsWithSecretShapedErrors({
        tenantId,
        week,
        afterKey,
        limit: ROW_PAGE,
      });
      afterKey = page.nextKey;
      if (page.rows.length === 0) continue;
      const leaked = page.rows.filter((row) => holdsKey(row, redact));
      const found =
        leaked.length === 0 ? [] : await classify({ rows, redact, tenantId, week, leaked });
      yield { week, found, hasMore: afterKey !== null || week !== weeks.at(-1) };
    }
  }
}

/** Counts a project's rows that still hold a key, and why each is kept. It writes nothing. */
export async function surveyStoredErrors<Row extends VersionedStoredErrorRow>({
  maxPages = Infinity,
  ...reads
}: LeftoverReads<Row> & {
  tenantId: string;
  signal: AbortSignal;
  /** Pages with rows read at most; a survey stopped by it is not complete. */
  maxPages?: number;
}): Promise<StoredErrorLeftovers> {
  const counts = { past_retention: 0, week_edge: 0, tied_version: 0 };
  const kept = new Map<string, StoredErrorLeftovers["keptByWeek"][number]>();
  let keyLikeRows = 0;
  let deletable = 0;
  let oldestWeek: number | null = null;
  let isComplete = true;
  let pages = 0;
  for await (const { week, found, hasMore } of leftoverPages(reads)) {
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
    if (pages >= maxPages && hasMore) {
      isComplete = false;
      break;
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

/** ClickHouse still works on the delete, which is no failure: the same is asked again later. */
const isStillRunning = (error: unknown): error is Error & { retryAfterMs: number } =>
  error instanceof Error &&
  "waiting" in error &&
  error.waiting === true &&
  "retryAfterMs" in error &&
  typeof error.retryAfterMs === "number";

/** Deletes the versions of the rows found, and resolves once ClickHouse has finished. */
async function deleteRows<Row extends VersionedStoredErrorRow>({
  rows,
  tenantId,
  week,
  found,
  signal,
  wait,
}: Pick<LeftoverReads<Row>, "rows"> & {
  tenantId: string;
  week: number;
  found: readonly LeftoverRow[];
  signal: AbortSignal;
  wait: typeof pause;
}): Promise<void> {
  // One time for every try: the delete asked for again is the one already sent.
  const nowSeconds = Math.floor(nowInstant().epochMilliseconds / 1_000);
  const versions = found.flatMap((row) => row.versions);
  for (;;) {
    signal.throwIfAborted();
    try {
      return await rows.deleteExpiredRows({ tenantId, week, versions, nowSeconds });
    } catch (error) {
      if (!isStillRunning(error)) throw error;
      await wait(error.retryAfterMs, signal);
    }
  }
}

/** What a run that deletes expired rows is asked for, and how it reports. */
export interface DeleteExpiredParams {
  tenantId: string;
  signal: AbortSignal;
  /** Told the rows of each delete once it has finished, so a later failure loses no count. */
  onDeleted: (rows: number) => void;
}

/**
 * Deletes a project's rows that hold a key and are past their retention. A row no copy could
 * replace goes only when a newer version without a key exists.
 */
export async function deleteExpiredStoredErrors<Row extends VersionedStoredErrorRow>({
  onDeleted,
  wait = pause,
  ...reads
}: LeftoverReads<Row> & DeleteExpiredParams & { wait?: typeof pause }): Promise<void> {
  const { rows, tenantId, signal } = reads;
  const deleteBatch = async (batch: { week: number; found: readonly LeftoverRow[] }) => {
    if (batch.found.length === 0) return;
    await deleteRows({ rows, tenantId, signal, wait, ...batch });
    onDeleted(batch.found.length);
  };
  const sizeOf = (found: readonly LeftoverRow[]): number =>
    found.reduce((size, { versions }) => size + versions.length, 0);
  let next: { week: number; found: LeftoverRow[] } = { week: 0, found: [] };
  for await (const page of leftoverPages(reads)) {
    const found = page.found.filter(({ isDeletable }) => isDeletable);
    const isFull = sizeOf(next.found) + sizeOf(found) > VERSIONS_PER_DELETE;
    if (page.week === next.week && !isFull) {
      next.found.push(...found);
      continue;
    }
    await deleteBatch(next);
    next = { week: page.week, found };
  }
  await deleteBatch(next);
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
/** Projects one listing asks for: finding them reads every project's rows, so it asks once. */
const LISTED_TENANTS = 10_000;
/** A listing starts no further project after this long, and says where to read on. */
const LISTING_MS = 20_000;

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

/** One project's counts, or that no ClickHouse route reaches it. */
async function surveyListedProject<Row extends VersionedStoredErrorRow>({
  tenantId,
  ...reads
}: LeftoverReads<Row> & { tenantId: string }): Promise<
  StoredErrorLeftoversPage["projects"][number]
> {
  const { signal } = new AbortController();
  try {
    const survey = { ...reads, tenantId, signal, maxPages: LISTED_PROJECT_PAGES };
    return { projectId: tenantId, isReachable: true, ...(await surveyStoredErrors(survey)) };
  } catch (error) {
    if (!isUnroutableTenant({ error, tenantId })) throw error;
    return { projectId: tenantId, isReachable: false, ...NOTHING_COUNTED };
  }
}

/**
 * Surveys projects until `limit` of them hold a key, the time is up or none is left. A project
 * without a key in its texts is left out of the answer.
 */
export async function listStoredErrorLeftovers<Row extends VersionedStoredErrorRow>({
  projectId,
  afterProjectId = "",
  limit,
  clock = () => performance.now(),
  ...reads
}: LeftoverReads<Row> &
  StoredErrorLeftoversQuery & { clock?: () => number }): Promise<StoredErrorLeftoversPage> {
  const stopAt = clock() + LISTING_MS;
  const page = { afterTenantId: afterProjectId, limit: LISTED_TENANTS };
  const candidates =
    projectId === undefined
      ? await reads.rows.findTenantsWithSecretShapedErrors(page)
      : [projectId];
  const projects: StoredErrorLeftoversPage["projects"] = [];
  let looked = 0;
  for (const tenantId of candidates) {
    if (projects.length === limit || (looked > 0 && clock() >= stopAt)) break;
    looked += 1;
    const project = await surveyListedProject({ ...reads, tenantId });
    if (project.keyLikeRows > 0 || !project.isComplete) projects.push(project);
  }
  const isLast =
    projectId !== undefined || (looked === candidates.length && candidates.length < LISTED_TENANTS);
  return { projects, nextProjectId: isLast ? null : candidates[looked - 1]! };
}
