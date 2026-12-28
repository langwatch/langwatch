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
 * An organization's recorded private labels, bounded like the tenant cache. No record is kept for
 * the process: one only appears while its route is present. A record is kept for a minute: the
 * copy back to shared releases it, and the organization is served from shared soon after. `forget`
 * drops them all, and what a read that already runs answers is not kept either.
 */
function cachedRecords({
  read,
  maxCacheEntries,
  now,
}: {
  read: (organizationId: string) => Promise<RecordedPrivateDataplane>;
  maxCacheEntries: number;
  now: () => number;
}): { of: (organizationId: string) => Promise<RecordedPrivateDataplane>; forget: () => void } {
  let recorded = new Map<string, { answer: RecordedPrivateDataplane; until: number }>();
  const forget = () => {
    recorded = new Map();
  };
  const of = async (organizationId: string) => {
    const kept = recorded.get(organizationId);
    if (kept !== undefined && kept.until > now()) return kept.answer;
    const before = recorded;
    const answer = await read(organizationId);
    if (answer === NO_ROW_YET || before !== recorded) return answer;
    if (recorded.size >= maxCacheEntries) {
      const oldest = recorded.keys().next();
      if (!oldest.done) recorded.delete(oldest.value);
    }
    const none = answer.clickhouseLabel === null && answer.s3Label === null;
    recorded.set(organizationId, {
      answer,
      until: none ? Number.POSITIVE_INFINITY : now() + RECORDED_LABEL_TTL_MS,
    });
    return answer;
  };
  return { of, forget };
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
  const records = read && cachedRecords({ read, maxCacheEntries, now });

  return {
    ...(records === undefined
      ? {}
      : { recordedPrivateDataplaneOf: records.of, forgetRecorded: records.forget }),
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
