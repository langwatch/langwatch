/**
 * The ops function `platform.stored_retention` (ADR-202): data-retention counts, project lists.
 * Spec: modules/staff-access/specs/staff-access-functions-stored-retention.feature
 */
import type {
  DataRetentionApi,
  StoredRetentionCount,
  StoredRetentionUnread,
} from "@langwatch/data-retention-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_STORED_RETENTION_LIMITS,
  type STAFF_ACCESS_STORED_RETENTION_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { type Instant, nowInstant } from "@langwatch/time";

import {
  cursorOf,
  keyOfCursor,
  type StaffAccessCalledFunctionRuns,
} from "../rules/staff-access-function.rules.ts";

const NAME = "platform.stored_retention";
const EVERY_TABLE = "*";
type Input = StaffAccessFunctionInput<typeof NAME>;
type Output = StaffAccessFunctionOutput<typeof NAME>;
type StoredRetentionFunctionDeps = Readonly<{
  projects: Pick<ProjectApi, "listAllIds">;
  dataRetention: Pick<DataRetentionApi, "countStoredRetention">;
  now?: () => Instant;
}>;

export class StaffAccessStoredRetentionFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<
    keyof typeof STAFF_ACCESS_STORED_RETENTION_FUNCTIONS
  >;

  private constructor(private readonly deps: StoredRetentionFunctionDeps) {
    this.reads = { [NAME]: ({ input }) => this.count(input) };
  }

  static create(deps: StoredRetentionFunctionDeps): StaffAccessStoredRetentionFunctionService {
    return new StaffAccessStoredRetentionFunctionService(deps);
  }

  /** @throws {StaffFunctionBadCursorError} for a cursor another function handed out */
  private async count({
    show = "shorter",
    projectId,
    limit = STAFF_ACCESS_STORED_RETENTION_LIMITS.defaultProjects,
    cursor,
  }: Input): Promise<Output> {
    const now = this.deps.now ?? nowInstant;
    const deadlineAtMs = now().epochMilliseconds + STAFF_ACCESS_STORED_RETENTION_LIMITS.deadlineMs;
    const after = cursor === undefined ? undefined : keyOfCursor({ cursor, name: NAME });
    const { ids, next } =
      projectId === undefined
        ? await this.deps.projects.listAllIds({ limit, ...(after === undefined ? {} : { after }) })
        : { ids: [projectId], next: null };
    const { counts, unread } = await this.deps.dataRetention.countStoredRetention({
      projectIds: ids,
      deadlineAtMs,
    });
    const items = counts.filter((each) => isShown({ count: each, show })).map(itemOf);
    const nextCursor = next === null ? null : cursorOf({ key: next, name: NAME });
    return {
      items,
      total: items.length,
      truncated: nextCursor !== null,
      nextCursor,
      projectsCounted: ids.length,
      unread: unreadByTable(unread),
    };
  }
}

function isShown({
  count,
  show,
}: {
  count: StoredRetentionCount;
  show: NonNullable<Input["show"]>;
}): boolean {
  const isShorter =
    count.stamps.some((stamp) => stamp.keepsShorter) || (count.gone?.goneDays ?? 0) > 0;
  const isLonger = count.stamps.some((stamp) => stamp.keepsLonger);
  return {
    all: true,
    shorter: isShorter,
    longer: isLonger,
    different: isShorter || isLonger,
  }[show];
}

function itemOf({
  stamps,
  retentionClass,
  ...count
}: StoredRetentionCount): Output["items"][number] {
  const shorter = stamps.filter((stamp) => stamp.keepsShorter);
  return {
    ...count,
    category: retentionClass,
    rows: sumOf(stamps.map((stamp) => stamp.rows)),
    shorterRows: sumOf(shorter.map((stamp) => stamp.rows)),
    longerRows: sumOf(stamps.filter((stamp) => stamp.keepsLonger).map((stamp) => stamp.rows)),
    pastDateRows: sumOf(stamps.map((stamp) => stamp.pastDateRows)),
    shorterPastDateRows: sumOf(shorter.map((stamp) => stamp.pastDateRows)),
    stamps: Object.fromEntries(
      stamps.map(({ retentionDays, rows, pastDateRows }) => [
        String(retentionDays),
        { rows, pastDateRows },
      ]),
    ),
  };
}

/** One table can be unread on more than one server, so its projects are put together. */
function unreadByTable(unread: readonly StoredRetentionUnread[]): Output["unread"] {
  const byTable = new Map<string, string[]>();
  for (const { table, projectIds } of unread) {
    const key = table ?? EVERY_TABLE;
    byTable.set(key, [...(byTable.get(key) ?? []), ...projectIds]);
  }
  return Object.fromEntries(byTable);
}

const sumOf = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);
