import {
  ApiKeyAlreadyRevokedError,
  CLI_LOGIN_KEY_NAME_PREFIX,
  HIDDEN_SYSTEM_KEY_NAMES,
  isSystemApiKey,
  type ApiKeyRevocationCause,
} from "@langwatch/api-key-contract";
import { generate } from "@langwatch/ksuid";
import { fromDate, nowEpochMs, nowInstant, toDate, type Instant } from "@langwatch/time";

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
import type { MemoryApiKeyDatabase } from "./memory.api-key.database.ts";

const API_KEY_KSUID_RESOURCE = "apikey";

/** The same observable behaviour as the Prisma repository, over arrays. */
export class MemoryApiKeyRepository implements ApiKeyRepository {
  #database: MemoryApiKeyDatabase;

  private constructor(database: MemoryApiKeyDatabase) {
    this.#database = database;
  }

  static create(input: Readonly<{ memory: MemoryApiKeyDatabase }>): MemoryApiKeyRepository {
    return new MemoryApiKeyRepository(input.memory);
  }

  async create(input: ApiKeyCreateRecord): Promise<ApiKeyRow> {
    const now = toDate(nowInstant());
    const { grants: _grants, startsDisabled, expiresAt, ...data } = input;
    const key: ApiKeyRow = {
      ...data,
      createdByDeviceLabel: data.createdByDeviceLabel ?? null,
      parentApiKeyId: data.parentApiKeyId ?? null,
      isSystemManaged: data.isSystemManaged ?? false,
      createdByBrowserSessionId: data.createdByBrowserSessionId ?? null,
      id: generate(API_KEY_KSUID_RESOURCE).toString(),
      expiresAt: expiresAt ? toDate(expiresAt) : null,
      revokedAt: startsDisabled ? now : null,
      revocationCause: null,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.#database.replaceKey(key);

    return structuredClone(key);
  }

  async activate(input: { id: string }): Promise<ApiKeyRow> {
    return this.#write(input.id, (key) => {
      const expired =
        key.revokedAt !== null &&
        key.revokedAt.getTime() <= nowEpochMs() - API_KEY_PENDING_WINDOW_MS;
      if (key.revocationCause != null || expired) throw new ApiKeyAlreadyRevokedError(input.id);
      return { ...key, revokedAt: null };
    });
  }

  async findByLookupId(input: { lookupId: string }): Promise<ApiKeyRow | null> {
    return this.#find(
      (key) => key.lookupId === input.lookupId && !this.#database.isUserDeactivated(key.userId),
    );
  }

  async findById(input: { id: string }): Promise<ApiKeyRow | null> {
    return this.#find((key) => key.id === input.id);
  }

  async findByIdInOrganization(input: {
    id: string;
    organizationId: string;
  }): Promise<ApiKeyRow | null> {
    return this.#find((key) => key.id === input.id && key.organizationId === input.organizationId);
  }

  async findForUser(input: { organizationId: string; userId: string }): Promise<ApiKeyRow[]> {
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.revokedAt === null &&
        !isSystemApiKey(key) &&
        (key.userId === input.userId || (key.userId === null && key.ingestSourceType === null)),
    );
  }

  async findForOrganization(input: { organizationId: string }): Promise<ApiKeyRow[]> {
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.revokedAt === null &&
        !isSystemApiKey(key),
    );
  }

  async findEveryKeyInOrganization(input: {
    organizationId: string;
    limit: number;
  }): Promise<ApiKeyRow[]> {
    const keys = this.#list((key) => key.organizationId === input.organizationId);
    return [
      ...keys.filter((key) => key.revokedAt === null),
      ...keys
        .filter((key) => key.revokedAt !== null)
        .toSorted(
          (left, right) => (right.revokedAt?.getTime() ?? 0) - (left.revokedAt?.getTime() ?? 0),
        ),
    ].slice(0, input.limit);
  }

  async update(input: ApiKeyUpdateRecord): Promise<ApiKeyRow> {
    const { id, grants: _grants, revokedAt, lastUsedAt, ...data } = input;

    return this.#write(id, (key) => ({
      ...key,
      ...data,
      ...(revokedAt === void 0 ? {} : { revokedAt: revokedAt && toDate(revokedAt) }),
      ...(lastUsedAt === void 0 ? {} : { lastUsedAt: toDate(lastUsedAt) }),
      updatedAt: toDate(nowInstant()),
    }));
  }

  /** The cause of the FIRST revocation stands, as the fenced `updateMany` keeps it. */
  async revoke(input: {
    id: string;
    organizationId: string;
    cause: ApiKeyRevocationCause;
  }): Promise<ApiKeyRow> {
    return this.#write(input.id, (key) =>
      key.revokedAt === null && key.organizationId === input.organizationId
        ? { ...key, revokedAt: toDate(nowInstant()), revocationCause: input.cause }
        : key,
    );
  }

  async revokeForSuspension(input: {
    userId: string;
    organizationIds: readonly string[];
    cause: ApiKeyRevocationCause;
  }): Promise<SuspensionRevokedKey[]> {
    const now = toDate(nowInstant());
    const live = this.#database
      .keys()
      .filter(
        (key) =>
          key.revokedAt === null &&
          (key.userId === input.userId ||
            key.lineageUserId === input.userId ||
            input.organizationIds.includes(key.organizationId)),
      );
    for (const key of live) {
      this.#database.replaceKey({ ...key, revokedAt: now, revocationCause: input.cause });
    }
    const pending = this.#database
      .keys()
      .filter(
        (key) =>
          key.revokedAt !== null &&
          key.revokedAt.getTime() > now.getTime() - API_KEY_SUSPENSION_PENDING_WINDOW_MS &&
          key.revocationCause == null &&
          (key.userId === input.userId ||
            key.lineageUserId === input.userId ||
            input.organizationIds.includes(key.organizationId)),
      );
    for (const key of pending) this.#database.replaceKey({ ...key, revocationCause: input.cause });

    return live.map(({ id, organizationId, lookupId }) => ({ id, organizationId, lookupId }));
  }

  async rotateSecret(input: {
    id: string;
    organizationId: string;
    lookupId: string;
    hashedSecret: string;
  }): Promise<ApiKeyRow> {
    const live = this.#find(
      (key) => key.id === input.id && key.organizationId === input.organizationId && !key.revokedAt,
    );
    if (!live) throw new ApiKeyAlreadyRevokedError(input.id);
    return this.update({
      id: input.id,
      hashedSecret: input.hashedSecret,
      lookupId: input.lookupId,
    });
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
    const [newest] = this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.ingestSourceType === input.sourceType &&
        key.revokedAt === null &&
        input.apiKeyIds.includes(key.id),
    );

    return newest ?? null;
  }

  async findIngestKeys(input: {
    organizationId: string;
    apiKeyIds: readonly string[];
  }): Promise<ApiKeyRow[]> {
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.ingestSourceType !== null &&
        key.revokedAt === null &&
        input.apiKeyIds.includes(key.id),
    );
  }

  async findLiveBySessions(input: {
    userId: string;
    name: string;
    browserSessionIds: readonly string[];
  }): Promise<{ id: string; organizationId: string }[]> {
    const rows = this.#list(
      (key) =>
        key.userId === input.userId &&
        key.name === input.name &&
        key.isSystemManaged === true &&
        key.revokedAt === null &&
        input.browserSessionIds.includes(key.createdByBrowserSessionId ?? ""),
    );
    return rows.map(({ id, organizationId }) => ({ id, organizationId }));
  }

  async findLiveSystemManagedByName(input: {
    organizationId: string;
    name: string;
    createdAtOrBefore: Instant;
  }): Promise<{ id: string }[]> {
    const createdAtOrBefore = input.createdAtOrBefore.epochMilliseconds;
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.name === input.name &&
        key.isSystemManaged === true &&
        key.revokedAt === null &&
        key.createdAt.getTime() <= createdAtOrBefore,
    ).map(({ id }) => ({ id }));
  }

  async findIngestKeysForUser(input: {
    organizationId: string;
    userId: string;
  }): Promise<ApiKeyRow[]> {
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.userId === input.userId &&
        key.ingestSourceType !== null &&
        key.revokedAt === null,
    );
  }

  async revokeExpiredByName(input: ExpiredKeySweepInput): Promise<SuspensionRevokedKey[]> {
    const now = toDate(input.now);
    const elapsed = this.#database
      .keys()
      .filter(
        (key) =>
          key.name === input.name &&
          (!input.systemManagedOnly || key.isSystemManaged === true) &&
          key.revokedAt === null &&
          key.expiresAt !== null &&
          key.expiresAt.getTime() <= now.getTime(),
      );

    for (const key of elapsed) {
      this.#database.replaceKey({ ...key, revokedAt: now, revocationCause: "expired" });
    }

    return elapsed.map(({ id, organizationId, lookupId }) => ({ id, organizationId, lookupId }));
  }

  async findRevokedSystemKeysAfter(input: RevokedSystemKeyPage): Promise<SuspensionRevokedKey[]> {
    const afterId = input.afterId;
    const now = toDate(input.now).getTime();
    const since = input.revokedSince ? toDate(input.revokedSince).getTime() : 0;
    const stillPending = (key: ApiKeyRow) =>
      key.revocationCause === null &&
      key.revokedAt !== null &&
      key.revokedAt.getTime() > now - API_KEY_PENDING_WINDOW_MS &&
      (key.expiresAt === null || key.expiresAt.getTime() > now);
    return this.#database
      .keys()
      .filter(
        (key) =>
          input.names.includes(key.name) &&
          key.revokedAt !== null &&
          key.revokedAt.getTime() >= since &&
          (key.isSystemManaged === true || HIDDEN_SYSTEM_KEY_NAMES.includes(key.name)) &&
          (afterId === null || key.id > afterId) &&
          !stillPending(key),
      )
      .toSorted((left, right) => Number(left.id > right.id) - Number(left.id < right.id))
      .slice(0, input.limit)
      .map(({ id, organizationId, lookupId }) => ({ id, organizationId, lookupId }));
  }

  async findLiveChildren(input: {
    parentApiKeyId: string;
    organizationId: string;
  }): Promise<{ id: string }[]> {
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.parentApiKeyId === input.parentApiKeyId &&
        key.revokedAt === null,
    ).map((key) => ({ id: key.id }));
  }

  async findLivenessById(input: { id: string }): Promise<KeyLiveness | null> {
    const key = this.#database.keys().find((row) => row.id === input.id);
    if (!key) return null;
    return {
      revokedAt: key.revokedAt ? fromDate(key.revokedAt) : null,
      expiresAt: key.expiresAt ? fromDate(key.expiresAt) : null,
      createdAt: fromDate(key.createdAt),
      name: key.name,
      isSystemManaged: key.isSystemManaged === true,
      parentApiKeyId: key.parentApiKeyId ?? null,
    };
  }

  async findElapsedLoginKeys(input: {
    organizationId: string;
    now: Instant;
  }): Promise<{ id: string; userId: string | null; organizationId: string }[]> {
    return (await this.sweepElapsedLoginKeys({ before: input.now })).filter(
      (key) => key.organizationId === input.organizationId,
    );
  }

  async sweepElapsedLoginKeys(input: {
    before: Instant;
  }): Promise<{ id: string; userId: string | null; organizationId: string }[]> {
    const before = toDate(input.before);
    return this.#list(
      (key) =>
        key.name.startsWith(CLI_LOGIN_KEY_NAME_PREFIX) &&
        key.revokedAt === null &&
        key.expiresAt !== null &&
        key.expiresAt.getTime() <= before.getTime(),
    ).map((key) => ({ id: key.id, userId: key.userId, organizationId: key.organizationId }));
  }

  async extendLoginKeyExpiry(input: {
    id: string;
    organizationId: string;
    userId: string;
    expiresAt: Instant;
  }): Promise<void> {
    const key = this.#database.keys().find((row) => row.id === input.id);
    if (!key) return;
    const ownedByCaller =
      key.organizationId === input.organizationId && key.userId === input.userId;
    if (!ownedByCaller) return;
    if (!key.name.startsWith(CLI_LOGIN_KEY_NAME_PREFIX) || key.revokedAt !== null) return;
    this.#database.replaceKey({ ...key, expiresAt: toDate(input.expiresAt) });
  }

  async findLiveLoginKeys(input: {
    organizationId: string;
  }): Promise<{ id: string; createdAt: Instant; expiresAt: Instant }[]> {
    return this.#list(
      (key) =>
        key.organizationId === input.organizationId &&
        key.name.startsWith(CLI_LOGIN_KEY_NAME_PREFIX) &&
        key.revokedAt === null,
    ).flatMap(({ id, createdAt, expiresAt }) =>
      expiresAt ? [{ id, createdAt: fromDate(createdAt), expiresAt: fromDate(expiresAt) }] : [],
    );
  }

  async lowerLoginKeyExpiry(input: {
    id: string;
    organizationId: string;
    expiresAt: Instant;
  }): Promise<void> {
    const key = this.#database.keys().find((row) => row.id === input.id);
    if (!key || key.organizationId !== input.organizationId || key.revokedAt !== null) return;
    this.#database.replaceKey({ ...key, expiresAt: toDate(input.expiresAt) });
  }

  #find(matches: (key: ApiKeyRow) => boolean): ApiKeyRow | null {
    const key = this.#database.keys().find(matches);

    return key ? structuredClone(key) : null;
  }

  /** Newest first, as every Prisma list here orders by `createdAt desc`. */
  #list(matches: (key: ApiKeyRow) => boolean): ApiKeyRow[] {
    return this.#database
      .keys()
      .filter(matches)
      .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .map((key) => structuredClone(key));
  }

  #write(id: string, change: (key: ApiKeyRow) => ApiKeyRow): ApiKeyRow {
    const key = this.#database.keys().find((row) => row.id === id);
    if (!key) throw new Error(`No API key ${id}`);

    const written = change(key);
    this.#database.replaceKey(written);

    return structuredClone(written);
  }
}
