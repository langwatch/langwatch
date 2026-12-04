import { randomBytes } from "node:crypto";

import {
  cliAccessTokenKey,
  cliRefreshTokenKey,
  cliUserTokensIndexKey,
  type CliTokenRecordEntry,
} from "@langwatch/auth-contract";
import { nowInstant } from "@langwatch/time";

import type { CliDeviceSessionRepository } from "../../../repositories/cli-device-session.repository.ts";
import {
  decodeCliSession,
  familyIndexKey,
  isRecordNotFound,
  toTokenRecordEntry,
  type CliAccessTokenRecord,
  type CliRefreshTokenRecord,
} from "../rules/cli-device-session.rules.ts";

/** One stored token of a session's family, under the key it is stored at. */
export type CliFamilyToken = Readonly<{
  tokenKey: string;
  record: CliRefreshTokenRecord | CliAccessTokenRecord;
}>;

/** A person's CLI tokens: what they still hold, and ending them with the forks beneath. */
export class CliDeviceTokenRecordsService {
  static create({ store }: { store: CliDeviceSessionRepository }): CliDeviceTokenRecordsService {
    return new CliDeviceTokenRecordsService(store);
  }

  private constructor(private readonly store: CliDeviceSessionRepository) {}

  /**
   * Ends every child forked from these sessions' families, answering how many records were held.
   */
  async endChildren(records: readonly Pick<CliRefreshTokenRecord, "family_id">[]): Promise<number> {
    let ended = 0;
    for (const familyId of new Set(records.flatMap(({ family_id }) => family_id ?? []))) {
      const indexKey = familyIndexKey(familyId);
      const memberKeys = await this.store.findIndexedTokens(indexKey);
      ended += await this.store.deleteIndexedTokens({ indexKey, memberKeys });
    }

    return ended;
  }

  /** Every CLI token a person still holds, read through their own index. */
  async findTokenRecordsForUser({ userId }: { userId: string }): Promise<CliTokenRecordEntry[]> {
    const entries: CliTokenRecordEntry[] = [];
    for (const tokenKey of await this.store.findIndexedTokens(cliUserTokensIndexKey(userId))) {
      const raw = await this.store.get(tokenKey).catch((error: unknown) => {
        if (isRecordNotFound(error)) return undefined;
        throw error;
      });
      const record =
        raw === undefined
          ? null
          : decodeCliSession<CliAccessTokenRecord | CliRefreshTokenRecord>(raw);
      if (!record || record.user_id !== userId) continue;

      entries.push(toTokenRecordEntry({ tokenKey, record }));
    }
    return entries;
  }

  /** The family a session heads, given one now and written back when it predates families. */
  async familyOf(input: { refreshToken: string; record: CliRefreshTokenRecord }): Promise<string> {
    if (input.record.family_id) return input.record.family_id;

    const familyId = randomBytes(16).toString("base64url");
    const remainingMs = input.record.expires_at - nowInstant().epochMilliseconds;
    await this.store.set({
      key: cliRefreshTokenKey(input.refreshToken),
      value: JSON.stringify({ ...input.record, family_id: familyId }),
      ttlSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    });

    return familyId;
  }

  /** Every token a person holds in these sessions' families, read through their own index. */
  async findFamilyTokens({
    userId,
    familyIds,
  }: {
    userId: string;
    familyIds: ReadonlySet<string>;
  }): Promise<CliFamilyToken[]> {
    const tokens: CliFamilyToken[] = [];
    for (const tokenKey of await this.store.findIndexedTokens(cliUserTokensIndexKey(userId))) {
      const raw = await this.store.get(tokenKey).catch((error: unknown) => {
        if (isRecordNotFound(error)) return undefined;
        throw error;
      });
      const record = raw === undefined ? null : decodeCliSession<CliRefreshTokenRecord>(raw);
      if (record?.user_id !== userId || !record.family_id) continue;
      if (familyIds.has(record.family_id)) tokens.push({ tokenKey, record });
    }
    return tokens;
  }

  /** Revokes a person's CLI tokens: the named ones inside their index, or all of it. */
  async revokeTokens({
    userId,
    tokenKeys,
  }: {
    userId: string;
    tokenKeys?: readonly string[] | undefined;
  }): Promise<{ revokedCount: number }> {
    const indexKey = cliUserTokensIndexKey(userId);
    const indexed = await this.store.findIndexedTokens(indexKey);
    const memberKeys =
      tokenKeys === undefined ? indexed : indexed.filter((key) => tokenKeys.includes(key));
    const parents: Pick<CliRefreshTokenRecord, "family_id">[] = [];
    for (const memberKey of memberKeys) {
      const raw = await this.store.get(memberKey).catch((error: unknown) => {
        if (isRecordNotFound(error)) return undefined;
        throw error;
      });
      const record = raw === undefined ? null : decodeCliSession<CliRefreshTokenRecord>(raw);
      if (record) parents.push(record);
    }
    // A revoked session's forks go with it.
    const children = await this.endChildren(parents);
    return {
      revokedCount: children + (await this.store.deleteIndexedTokens({ indexKey, memberKeys })),
    };
  }

  /**
   * Reads then drops whichever halves of a session a logout named, returning the records so
   * the caller can revoke the CLI key they carry.
   */
  async endSession(input: {
    refreshToken?: string | undefined;
    accessToken?: string | undefined;
  }): Promise<(CliRefreshTokenRecord | CliAccessTokenRecord)[]> {
    const records: (CliRefreshTokenRecord | CliAccessTokenRecord)[] = [];
    for (const [token, keyFor] of [
      [input.refreshToken, cliRefreshTokenKey],
      [input.accessToken, cliAccessTokenKey],
    ] as const) {
      if (!token) {
        continue;
      }

      const raw = await this.store.get(keyFor(token)).catch((error: unknown) => {
        if (isRecordNotFound(error)) return undefined;
        throw error;
      });
      if (raw !== undefined) {
        try {
          records.push(JSON.parse(raw) as CliRefreshTokenRecord);
        } catch (error) {
          // A record we cannot read is one we cannot revoke a key from; the
          // delete below still happens, which is what logout promises.
          void error;
        }
      }

      await this.store.delete(keyFor(token));
    }
    // Ending a session ends the children forked from it.
    await this.endChildren(records);

    return records;
  }
}
