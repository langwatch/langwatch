import {
  ApiKeyAlreadyRevokedError,
  CLI_LOGIN_KEY_NAME_PREFIX,
  HIDDEN_SYSTEM_KEY_NAMES,
  RESERVED_SYSTEM_KEY_NAMES,
  type ApiKeyRevocationCause,
} from "@langwatch/api-key-contract";
import { type PrismaModelClient, prismaTables, skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { type Instant, fromDate, nowInstant, toDate } from "@langwatch/time";

import {
  API_KEY_PENDING_WINDOW_MS,
  API_KEY_SUSPENSION_PENDING_WINDOW_MS,
} from "../../rules/api-key-record.rules.ts";
import type {
  ApiKeyCreateRecord,
  ApiKeyRepository,
  ApiKeyRow,
  ApiKeyUpdateRecord,
  ExpiredKeySweepInput,
  KeyLiveness,
  RevokedSystemKeyPage,
  SuspensionRevokedKey,
} from "../api-key.repository.ts";

/** The key rows, plus the raw SQL the fenced revoke and the fleet-wide sweeps need. */
type PrismaApiKeyDatabase = PrismaModelClient<"ApiKey"> &
  Pick<PrismaClient, "$executeRaw" | "$queryRaw">;

/** Prisma persistence is private to the API-key server package. */
export class PrismaApiKeyRepository implements ApiKeyRepository {
  /** Declared, not inherited: the model-scoped client carries no `$executeRaw`. */
  static readonly tables = prismaTables("ApiKey");

  static create({ prisma }: { prisma: PrismaApiKeyDatabase }): PrismaApiKeyRepository {
    return new PrismaApiKeyRepository(prisma);
  }

  private constructor(private readonly database: PrismaApiKeyDatabase) {}

  create(input: ApiKeyCreateRecord): Promise<ApiKeyRow> {
    const { grants: _grants, startsDisabled, expiresAt, ...data } = input;
    return this.database.apiKey.create({
      data: {
        ...data,
        expiresAt: expiresAt ? toDate(expiresAt) : null,
        ...(startsDisabled ? { revokedAt: toDate(nowInstant()) } : {}),
      },
    });
  }
  /** The waiting window is read on the database's clock, the one a suspension's stamp uses. */
  async activate(input: { id: string }): Promise<ApiKeyRow> {
    const windowSeconds = API_KEY_PENDING_WINDOW_MS / 1000;
    const count = await this.database.$executeRaw`
      ${skipTenantCheck({
        // Activates one key by its id, written moments ago by this module.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "ApiKey"
         SET "revokedAt" = NULL, "updatedAt" = now()
       WHERE "id" = ${input.id}
         AND "revocationCause" IS NULL
         AND ("revokedAt" IS NULL
              OR "revokedAt" > now() - make_interval(secs => ${windowSeconds}::float8))
    `;
    if (count === 0) throw new ApiKeyAlreadyRevokedError(input.id);
    return this.database.apiKey.findUniqueOrThrow({ where: { id: input.id } });
  }
  findByLookupId(input: { lookupId: string }): Promise<ApiKeyRow | null> {
    return this.database.apiKey.findFirst({
      where: {
        lookupId: input.lookupId,
        // An ownerless (project or service) key belongs to no person, so only revocation ends it.
        OR: [{ userId: null }, { user: { deactivatedAt: null } }],
      },
    });
  }
  findById(input: { id: string }): Promise<ApiKeyRow | null> {
    return this.database.apiKey.findFirst({
      where: { id: input.id },
    });
  }
  findByIdInOrganization(input: { id: string; organizationId: string }): Promise<ApiKeyRow | null> {
    return this.database.apiKey.findFirst({
      where: { id: input.id, organizationId: input.organizationId },
    });
  }
  findForUser(input: { organizationId: string; userId: string }): Promise<ApiKeyRow[]> {
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        revokedAt: null,
        isSystemManaged: false,
        name: { notIn: [...HIDDEN_SYSTEM_KEY_NAMES] },
        OR: [{ userId: input.userId }, { userId: null, ingestSourceType: null }],
      },
      orderBy: { createdAt: "desc" },
    });
  }
  findForOrganization(input: { organizationId: string }): Promise<ApiKeyRow[]> {
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        revokedAt: null,
        isSystemManaged: false,
        name: { notIn: [...HIDDEN_SYSTEM_KEY_NAMES] },
      },
      orderBy: { createdAt: "desc" },
    });
  }
  findEveryKeyInOrganization(input: {
    organizationId: string;
    limit: number;
  }): Promise<ApiKeyRow[]> {
    return this.database.apiKey.findMany({
      where: { organizationId: input.organizationId },
      orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
      take: input.limit,
    });
  }
  update(input: ApiKeyUpdateRecord): Promise<ApiKeyRow> {
    const { id, grants: _grants, revokedAt, lastUsedAt, ...data } = input;
    return this.database.apiKey.update({
      where: { id },
      data: {
        ...data,
        ...(revokedAt === void 0 ? {} : { revokedAt: revokedAt && toDate(revokedAt) }),
        ...(lastUsedAt === void 0 ? {} : { lastUsedAt: toDate(lastUsedAt) }),
      },
    });
  }
  /**
   * SQL, with the fence against the table: through `updateMany` it sits in a
   * subquery, and a revoke parked on the row lock re-checks only the id, so
   * the later cause would overwrite the first one.
   */
  async revoke(input: {
    id: string;
    organizationId: string;
    cause: ApiKeyRevocationCause;
  }): Promise<ApiKeyRow> {
    await this.database.$executeRaw`
      UPDATE "ApiKey"
         SET "revokedAt" = now(),
             "revocationCause" = ${input.cause},
             "updatedAt" = now()
       WHERE "id" = ${input.id}
         AND "organizationId" = ${input.organizationId}
         AND "revokedAt" IS NULL
    `;
    return this.database.apiKey.findUniqueOrThrow({
      where: { id: input.id },
    });
  }
  /**
   * One statement over live keys and keys waiting for activation, each locked first, so an
   * activation lands either before (and the key is revoked) or after (and is refused).
   */
  async revokeForSuspension(input: {
    userId: string;
    organizationIds: readonly string[];
    cause: ApiKeyRevocationCause;
  }): Promise<SuspensionRevokedKey[]> {
    const windowSeconds = API_KEY_SUSPENSION_PENDING_WINDOW_MS / 1000;
    const rows = await this.database.$queryRaw<(SuspensionRevokedKey & { live: boolean })[]>`
      ${skipTenantCheck({
        // One person's keys and those descending from them, plus the organisations named.
        SKIP_TENANT_CHECK: true,
      })}
      WITH hit AS (
        SELECT "id", "revokedAt" IS NULL AS "live"
          FROM "ApiKey"
         WHERE "revocationCause" IS NULL
           AND ("revokedAt" IS NULL
                OR "revokedAt" > now() - make_interval(secs => ${windowSeconds}::float8))
           AND ("userId" = ${input.userId}
                OR "lineageUserId" = ${input.userId}
                OR "organizationId" = ANY(${[...input.organizationIds]}::text[]))
         FOR UPDATE
      )
      UPDATE "ApiKey" AS k
         SET "revokedAt" = COALESCE(k."revokedAt", now()),
             "revocationCause" = ${input.cause},
             "updatedAt" = now()
        FROM hit
       WHERE k."id" = hit."id"
      RETURNING k."id", k."organizationId", k."lookupId", hit."live"
    `;
    return rows
      .filter((row) => row.live)
      .map(({ id, organizationId, lookupId }) => ({ id, organizationId, lookupId }));
  }
  /** SQL for the same reason as `revoke`: the fence must be re-checked under the row lock. */
  async rotateSecret(input: {
    id: string;
    organizationId: string;
    lookupId: string;
    hashedSecret: string;
  }): Promise<ApiKeyRow> {
    const rotated = await this.database.$executeRaw`
      UPDATE "ApiKey"
         SET "lookupId" = ${input.lookupId},
             "hashedSecret" = ${input.hashedSecret},
             "updatedAt" = now()
       WHERE "id" = ${input.id}
         AND "organizationId" = ${input.organizationId}
         AND "revokedAt" IS NULL
    `;
    if (rotated === 0) throw new ApiKeyAlreadyRevokedError(input.id);
    return this.database.apiKey.findUniqueOrThrow({ where: { id: input.id } });
  }
  async updateLastUsedAt(input: { id: string }): Promise<void> {
    await this.update({ id: input.id, lastUsedAt: nowInstant() });
  }
  async upgradeHash(input: { id: string; hashedSecret: string }): Promise<void> {
    await this.update({ id: input.id, hashedSecret: input.hashedSecret });
  }
  async findIngestKey(input: {
    organizationId: string;
    apiKeyIds: readonly string[];
    sourceType: string;
  }): Promise<ApiKeyRow | null> {
    if (input.apiKeyIds.length === 0) return null;
    return this.database.apiKey.findFirst({
      where: {
        organizationId: input.organizationId,
        id: { in: [...input.apiKeyIds] },
        ingestSourceType: input.sourceType,
        revokedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }
  async findIngestKeys(input: {
    organizationId: string;
    apiKeyIds: readonly string[];
  }): Promise<ApiKeyRow[]> {
    if (input.apiKeyIds.length === 0) return [];
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        id: { in: [...input.apiKeyIds] },
        ingestSourceType: { not: null },
        revokedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }
  async findIngestKeysForUser(input: {
    organizationId: string;
    userId: string;
  }): Promise<ApiKeyRow[]> {
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        userId: input.userId,
        ingestSourceType: { not: null },
        revokedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }
  /**
   * The fleet-wide sweep, declared here rather than hatched in the tenancy guard: only a
   * reserved name, and a name a customer key could also carry needs `isSystemManaged`.
   * `"expiresAt" IS NOT NULL` is explicit: a NULL "before now" would revoke every key of the name.
   */
  async revokeExpiredByName(input: ExpiredKeySweepInput): Promise<SuspensionRevokedKey[]> {
    if (!RESERVED_SYSTEM_KEY_NAMES.includes(input.name)) {
      throw new Error(`The key sweep refuses "${input.name}", which is not a reserved name`);
    }
    const markedOnly =
      input.systemManagedOnly === true || !HIDDEN_SYSTEM_KEY_NAMES.includes(input.name);
    const now = toDate(input.now);
    return this.database.$queryRaw<SuspensionRevokedKey[]>`
      ${skipTenantCheck({
        // Fleet-wide sweep of one reserved system key name, bounded to elapsed rows.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "ApiKey"
         SET "revokedAt" = ${now},
             "revocationCause" = 'expired',
             "updatedAt" = now()
       WHERE "name" = ${input.name}
         AND "revokedAt" IS NULL
         AND "expiresAt" IS NOT NULL
         AND "expiresAt" <= ${now}
         AND ("isSystemManaged" = true OR ${markedOnly} = false)
      RETURNING "id", "organizationId", "lookupId"
    `;
  }
  /**
   * A name a customer key may also carry counts only with the system mark, as in the sweep. A key
   * `activate` could still accept (no cause, written inside the window) is left out unless expired.
   */
  findRevokedSystemKeysAfter(input: RevokedSystemKeyPage): Promise<SuspensionRevokedKey[]> {
    const windowSeconds = API_KEY_PENDING_WINDOW_MS / 1000;
    const now = toDate(input.now);
    const revokedSince = input.revokedSince ? toDate(input.revokedSince) : null;
    return this.database.$queryRaw<SuspensionRevokedKey[]>`
      ${skipTenantCheck({
        // Fleet-wide page of revoked system keys, for the hourly release and its migration step.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "id", "organizationId", "lookupId"
        FROM "ApiKey"
       WHERE "name" = ANY(${[...input.names]}::text[])
         AND "revokedAt" IS NOT NULL
         AND (${revokedSince}::timestamptz IS NULL OR "revokedAt" >= ${revokedSince})
         AND ("isSystemManaged" = true OR "name" = ANY(${[...HIDDEN_SYSTEM_KEY_NAMES]}::text[]))
         AND (${input.afterId}::text IS NULL OR "id" > ${input.afterId})
         AND NOT ("revocationCause" IS NULL
                  AND "revokedAt" > ${now}::timestamptz - make_interval(secs => ${windowSeconds}::float8)
                  AND ("expiresAt" IS NULL OR "expiresAt" > ${now}))
       ORDER BY "id"
       LIMIT ${input.limit}
    `;
  }
  findLiveChildren(input: {
    parentApiKeyId: string;
    organizationId: string;
  }): Promise<{ id: string }[]> {
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        parentApiKeyId: input.parentApiKeyId,
        revokedAt: null,
      },
      select: { id: true },
    });
  }
  async findLivenessById(input: { id: string }): Promise<KeyLiveness | null> {
    const row = await this.database.apiKey.findUnique({
      where: { id: input.id },
      select: {
        revokedAt: true,
        expiresAt: true,
        createdAt: true,
        name: true,
        isSystemManaged: true,
        parentApiKeyId: true,
      },
    });
    if (!row) return null;
    return {
      revokedAt: row.revokedAt ? fromDate(row.revokedAt) : null,
      expiresAt: row.expiresAt ? fromDate(row.expiresAt) : null,
      createdAt: fromDate(row.createdAt),
      name: row.name,
      isSystemManaged: row.isSystemManaged === true,
      parentApiKeyId: row.parentApiKeyId ?? null,
    };
  }
  async findElapsedLoginKeys(input: {
    organizationId: string;
    now: Instant;
  }): Promise<{ id: string; userId: string | null; organizationId: string }[]> {
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        name: { startsWith: CLI_LOGIN_KEY_NAME_PREFIX },
        revokedAt: null,
        expiresAt: { not: null, lte: toDate(input.now) },
      },
      select: { id: true, userId: true, organizationId: true },
    });
  }
  async findLiveBySessions(input: {
    userId: string;
    name: string;
    browserSessionIds: readonly string[];
  }): Promise<{ id: string; organizationId: string }[]> {
    if (input.browserSessionIds.length === 0) return [];
    return this.database.$queryRaw<{ id: string; organizationId: string }[]>`
      ${skipTenantCheck({
        // One person's own keys across their organizations, bounded by the indexed userId.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "id", "organizationId"
        FROM "ApiKey"
       WHERE "userId" = ${input.userId}
         AND "name" = ${input.name}
         AND "isSystemManaged" = true
         AND "revokedAt" IS NULL
         AND "createdByBrowserSessionId" = ANY(${[...input.browserSessionIds]})
    `;
  }
  async sweepElapsedLoginKeys(input: {
    before: Instant;
  }): Promise<{ id: string; userId: string | null; organizationId: string }[]> {
    return this.database.$queryRaw<{ id: string; userId: string | null; organizationId: string }[]>`
      ${skipTenantCheck({
        // Fleet-wide sweep of CLI login keys; create refuses a customer key under the prefix.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "id", "userId", "organizationId"
        FROM "ApiKey"
       WHERE starts_with("name", ${CLI_LOGIN_KEY_NAME_PREFIX})
         AND "revokedAt" IS NULL
         AND "expiresAt" IS NOT NULL
         AND "expiresAt" <= ${toDate(input.before)}
    `;
  }
  async extendLoginKeyExpiry(input: {
    id: string;
    organizationId: string;
    userId: string;
    expiresAt: Instant;
  }): Promise<void> {
    await this.database.apiKey.updateMany({
      where: {
        id: input.id,
        organizationId: input.organizationId,
        userId: input.userId,
        name: { startsWith: CLI_LOGIN_KEY_NAME_PREFIX },
        revokedAt: null,
      },
      data: { expiresAt: toDate(input.expiresAt) },
    });
  }

  async findLiveSystemManagedByName(input: {
    organizationId: string;
    name: string;
    createdAtOrBefore: Instant;
  }): Promise<{ id: string }[]> {
    return this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        name: input.name,
        isSystemManaged: true,
        revokedAt: null,
        createdAt: { lte: toDate(input.createdAtOrBefore) },
      },
      select: { id: true },
    });
  }
  async findLiveLoginKeys(input: {
    organizationId: string;
  }): Promise<{ id: string; createdAt: Instant; expiresAt: Instant }[]> {
    const rows = await this.database.apiKey.findMany({
      where: {
        organizationId: input.organizationId,
        name: { startsWith: CLI_LOGIN_KEY_NAME_PREFIX },
        revokedAt: null,
        expiresAt: { not: null },
      },
      select: { id: true, createdAt: true, expiresAt: true },
    });
    return rows.flatMap(({ id, createdAt, expiresAt }) =>
      expiresAt ? [{ id, createdAt: fromDate(createdAt), expiresAt: fromDate(expiresAt) }] : [],
    );
  }
  async lowerLoginKeyExpiry(input: {
    id: string;
    organizationId: string;
    expiresAt: Instant;
  }): Promise<void> {
    await this.database.apiKey.updateMany({
      where: { id: input.id, organizationId: input.organizationId, revokedAt: null },
      data: { expiresAt: toDate(input.expiresAt) },
    });
  }
}
