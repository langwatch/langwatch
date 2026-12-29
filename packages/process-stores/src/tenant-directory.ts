/**
 * Which organization a tenant belongs to, read off this process's own
 * Postgres directly, never `ProjectApi` (cycles back via its ClickHouse
 * tier). A wrong route is a data-leak bug, not a slow query, so refuse.
 */
import {
  isPlacementId,
  PLATFORM_TENANT,
  type RecordedPrivateDataplane,
  type TenantDirectory,
} from "@langwatch/clickhouse-client";
import { SCHEDULED_SINGLETON_PROJECT_ID } from "@langwatch/eventing";

export type { TenantDirectory };

/** The tenant platform-tier grants are written under: authz's `PLATFORM_TENANT_ID`. */
const PLATFORM_GRANT_TENANT = "platform";

type RowById<Select, Row> = {
  findUnique(args: { where: { id: string }; select: Select }): PromiseLike<Row | null>;
};

/** The three reads the directory makes, which a `PrismaClient` answers as it is. */
export type TenantDirectoryRows = {
  project: RowById<
    { team: { select: { organizationId: true } } },
    { team: { organizationId: string } | null }
  >;
  organization: RowById<{ id: true }, { id: string }> &
    RowById<
      { privateClickHouseLabel: true; privateS3Label: true },
      { privateClickHouseLabel: string | null; privateS3Label: string | null }
    >;
  user: RowById<{ id: true }, { id: string }>;
};

/** What an organization answers before its row exists; never cached, as it may name a placement. */
const NO_ROW_YET: RecordedPrivateDataplane = { clickhouseLabel: null, s3Label: null };

/**
 * The three reads that place a tenant: a project by its team's organization,
 * an organization by itself, and a user nowhere in particular - they can be
 * in several organizations. A scheduled singleton belongs to none: shared.
 */
export function prismaTenantDirectory(prisma: TenantDirectoryRows): TenantDirectory {
  return {
    async organizationForTenant(tenantId: string): Promise<string | null> {
      if (tenantId === "") return null;
      if (tenantId === SCHEDULED_SINGLETON_PROJECT_ID || tenantId === PLATFORM_GRANT_TENANT) {
        return PLATFORM_TENANT;
      }

      const project = await prisma.project.findUnique({
        where: { id: tenantId },
        select: { team: { select: { organizationId: true } } },
      });
      const projectOrganizationId = project?.team?.organizationId;
      if (projectOrganizationId) return projectOrganizationId;

      const organization = await prisma.organization.findUnique({
        where: { id: tenantId },
        select: { id: true },
      });
      if (organization !== null) return tenantId;

      const user = await prisma.user.findUnique({
        where: { id: tenantId },
        select: { id: true },
      });
      if (user !== null) return PLATFORM_TENANT;

      return null;
    },
    /** The organization module's record of a private route once seen (it owns the row). */
    async recordedPrivateDataplaneOf(organizationId: string): Promise<RecordedPrivateDataplane> {
      const row = await prisma.organization.findUnique({
        where: { id: organizationId },
        select: { privateClickHouseLabel: true, privateS3Label: true },
      });
      if (row === null) return NO_ROW_YET;
      return { clickhouseLabel: row.privateClickHouseLabel, s3Label: row.privateS3Label };
    },
  };
}

/** The one read the private tenant listing makes, which a `PrismaClient` answers as it is. */
export type PrivateTenantRows = {
  project: {
    findMany(args: {
      where: { team: { organizationId: { in: string[] } }; id?: { gt: string } };
      select: { id: true };
      orderBy: { id: "asc" };
      take: number;
    }): PromiseLike<{ id: string }[]>;
  };
};

const DEFAULT_TENANT_PAGE_SIZE = 500;

/**
 * The tenants of privately routed organisations, each organisation then its projects a page at a
 * time after the last id, so a replay lists tenants the shared server does not hold. Undefined
 * without a private route. A placement is no tenant: its own event log lists those on it.
 */
export function privateTenantListing({
  prisma,
  canBePrivate,
  organizationIds,
  pageSize = DEFAULT_TENANT_PAGE_SIZE,
}: {
  prisma: PrivateTenantRows;
  canBePrivate: boolean;
  /** The organisations routed privately when a listing starts. */
  organizationIds: () => readonly string[];
  pageSize?: number;
}): (() => AsyncIterable<string>) | undefined {
  if (!canBePrivate) return undefined;
  return async function* listPrivateTenants() {
    const organizations = organizationIds().filter((id) => !isPlacementId(id));
    if (organizations.length === 0) return;
    yield* organizations;
    let after: string | undefined;
    for (;;) {
      const page = await prisma.project.findMany({
        where: {
          team: { organizationId: { in: organizations } },
          ...(after === undefined ? {} : { id: { gt: after } }),
        },
        select: { id: true },
        orderBy: { id: "asc" },
        take: pageSize,
      });
      for (const project of page) yield project.id;
      if (page.length < pageSize) return;
      after = page.at(-1)?.id;
    }
  };
}

const DEFAULT_MAX_CACHE_ENTRIES = 10_000;

/** How long a recorded label is kept before Postgres is asked again. */
const RECORDED_LABEL_TTL_MS = 60_000;

/**
 * How long "no label" is kept before it is read again. A process that follows no placement hears
 * of no move, and one stops to look for late rows on the server a group left after 11 minutes.
 */
const NO_LABEL_TTL_MS = 5 * 60_000;

/** How long after Postgres last gave a label it still counts while Postgres does not answer. */
const LABEL_WITHOUT_POSTGRES_MS = 5 * 60_000;

/** How long that label is used before Postgres is asked again, so not each statement waits. */
const LABEL_RETRY_MS = 5_000;

/** How long an organization that was not used for a while may wait for "no label" to be read. */
const UNUSED_WAIT_MS = 1_000;

/** How long one read of an organization may run before a statement begins another. */
const READ_LIMIT_MS = 30_000;

interface RecordedAnswer {
  readonly answer: RecordedPrivateDataplane;
  /** Until then it is not asked for again. */
  until: number;
  /** Until then it stands in for Postgres while that does not answer. */
  readonly usableUntil: number;
  /** When a statement last went by it. */
  usedAt: number;
}

/** What was last read, for a while. One never read stays an error: its data may be elsewhere. */
function answerWithoutPostgres({
  kept,
  at,
  error,
}: {
  kept: RecordedAnswer | undefined;
  at: number;
  error: unknown;
}): RecordedPrivateDataplane {
  if (kept === undefined || kept.usableUntil <= at) throw error;
  kept.until = Math.min(at + LABEL_RETRY_MS, kept.usableUntil);
  return kept.answer;
}

const hasLabel = ({ clickhouseLabel, s3Label }: RecordedPrivateDataplane): boolean =>
  clickhouseLabel !== null || s3Label !== null;

/** An answer of Postgres, and for how long it holds with and without Postgres. */
function recordedNow({
  answer,
  askedAt,
  at,
}: {
  answer: RecordedPrivateDataplane;
  askedAt: number;
  at: number;
}): RecordedAnswer {
  if (!hasLabel(answer)) {
    const usableUntil = Number.POSITIVE_INFINITY;
    return { answer, until: at + NO_LABEL_TTL_MS, usableUntil, usedAt: at };
  }
  return {
    answer,
    until: at + RECORDED_LABEL_TTL_MS,
    usableUntil: askedAt + LABEL_WITHOUT_POSTGRES_MS,
    usedAt: at,
  };
}

function dropOldest(kept: Map<string, unknown>): void {
  const oldest = kept.keys().next();
  if (!oldest.done) kept.delete(oldest.value);
}

/** A read of Postgres that runs, which every statement for its organization shares until then. */
interface RecordRead {
  readonly until: number;
  /** Until then a statement waits for the answer although an old one is kept. */
  readonly awaitedUntil: number;
  readonly answer: Promise<RecordedPrivateDataplane>;
}

/** What `answer` gives within `ms`, and `otherwise` after that. */
async function within<Answer>({
  answer,
  ms,
  otherwise,
}: {
  answer: Promise<Answer>;
  ms: number;
  otherwise: Answer;
}): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Answer>((resolve) => {
    timer = setTimeout(() => resolve(otherwise), ms);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * An organization's recorded private labels, bounded like the tenant cache. A label is kept for a
 * minute and "no label" for five, then read again beside the statements. Only an organization that
 * was not used for five minutes waits, so that its first write does not miss a move.
 */
class RecordedLabels {
  private readonly recorded = new Map<string, RecordedAnswer>();
  private readonly reads = new Map<string, RecordRead>();

  constructor(
    private readonly options: {
      read: (organizationId: string) => Promise<RecordedPrivateDataplane>;
      maxCacheEntries: number;
      now: () => number;
    },
  ) {}

  async of(organizationId: string): Promise<RecordedPrivateDataplane> {
    const kept = this.recorded.get(organizationId);
    const now = this.options.now();
    if (kept === undefined) return this.ask({ organizationId }).answer;
    const isUnused = now - kept.usedAt > NO_LABEL_TTL_MS;
    kept.usedAt = now;
    if (kept.until > now) return kept.answer;
    if (hasLabel(kept.answer)) return this.ask({ organizationId }).answer;
    const read = this.ask({ organizationId, awaitedForMs: isUnused ? UNUSED_WAIT_MS : 0 });
    const answer = read.answer.catch(() => kept.answer);
    if (read.awaitedUntil <= now) return kept.answer;
    return within({ answer, ms: read.awaitedUntil - now, otherwise: kept.answer });
  }

  /** Drops them all. What a read that already runs answers is not kept either. */
  forget(): void {
    this.recorded.clear();
    this.reads.clear();
  }

  /** One read at a time, which every statement that needs the answer shares. */
  private ask({
    organizationId,
    awaitedForMs = 0,
  }: {
    organizationId: string;
    awaitedForMs?: number;
  }): RecordRead {
    const askedAt = this.options.now();
    const running = this.reads.get(organizationId);
    if (running !== undefined && running.until > askedAt) return running;
    const isLatest = () => this.reads.get(organizationId) === read;
    const read: RecordRead = {
      until: askedAt + READ_LIMIT_MS,
      awaitedUntil: askedAt + awaitedForMs,
      answer: this.answered({ organizationId, askedAt, isLatest }),
    };
    this.reads.set(organizationId, read);
    return read;
  }

  private async answered({
    organizationId,
    askedAt,
    isLatest,
  }: {
    organizationId: string;
    askedAt: number;
    isLatest: () => boolean;
  }): Promise<RecordedPrivateDataplane> {
    const { read, now } = this.options;
    try {
      const answer = await Promise.resolve(organizationId).then(read);
      if (answer !== NO_ROW_YET && isLatest()) {
        this.keep({ organizationId, answer: recordedNow({ answer, askedAt, at: now() }) });
      }
      return answer;
    } catch (error) {
      const kept = isLatest() ? this.recorded.get(organizationId) : undefined;
      return answerWithoutPostgres({ kept, at: now(), error });
    } finally {
      if (isLatest()) this.reads.delete(organizationId);
    }
  }

  private keep({
    organizationId,
    answer,
  }: {
    organizationId: string;
    answer: RecordedAnswer;
  }): void {
    if (this.recorded.size >= this.options.maxCacheEntries) dropOldest(this.recorded);
    this.recorded.set(organizationId, answer);
  }
}

/**
 * The same answers, remembered, so the two routed members share one lookup
 * instead of asking Postgres per statement. A NULL is deliberately not
 * cached, or a newly created tenant would stay unroutable until eviction.
 */
export function cachedTenantDirectory(
  directory: TenantDirectory,
  maxCacheEntries: number = DEFAULT_MAX_CACHE_ENTRIES,
  { now = () => globalThis.performance.now() }: { now?: () => number } = {},
): TenantDirectory {
  if (!Number.isInteger(maxCacheEntries) || maxCacheEntries < 1) {
    throw new RangeError("maxCacheEntries must be a positive integer");
  }

  const cache = new Map<string, string>();
  const read = directory.recordedPrivateDataplaneOf?.bind(directory);
  const records = read && new RecordedLabels({ read, maxCacheEntries, now });

  return {
    ...(records === undefined
      ? {}
      : {
          recordedPrivateDataplaneOf: (organizationId) => records.of(organizationId),
          forgetRecorded: () => records.forget(),
        }),
    async organizationForTenant(tenantId: string): Promise<string | null> {
      const remembered = cache.get(tenantId);
      if (remembered !== undefined) return remembered;

      const resolved = await directory.organizationForTenant(tenantId);
      if (resolved === null || resolved === "") return null;

      // Map preserves insertion order, so the first key is the oldest write.
      if (cache.size >= maxCacheEntries) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(tenantId, resolved);
      return resolved;
    },
  };
}
