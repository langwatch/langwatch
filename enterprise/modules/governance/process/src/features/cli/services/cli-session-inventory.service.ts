import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi, CliTokenRecordEntry } from "@langwatch/auth-contract";
import {
  CliSessionRevokeIncompleteError,
  type CliSession,
  type CliUserInput,
  type RevokeCliSessionInput,
  cliUserInputSchema,
  revokeCliSessionInputSchema,
} from "@langwatch/enterprise-governance-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:governance:cli-session-inventory");

type CliTokenAuth = Pick<AuthApi, "findCliTokenRecordsForUser" | "revokeCliTokens">;
type CliLoginKeys = Pick<ApiKeyApi, "revokeCliSessionKey">;
type CliLoginAudit = Pick<AuditLogApi, "record">;
type SessionRevocation = { revokedTokens: number; revokedKeys: number };
type LoginKey = { organizationId: string; apiKeyId: string };
type SessionToRetire = {
  session: CliSession;
  keys: readonly LoginKey[];
  tokenKeys: readonly string[];
};

/** Every key of the login, one per organization it reaches (ADR-212), or its one key. */
function keysOf(session: CliSession): readonly LoginKey[] {
  if (session.loginKeys) return session.loginKeys;
  return session.cliApiKeyId
    ? [{ organizationId: session.organizationId, apiKeyId: session.cliApiKeyId }]
    : [];
}

export class DefaultGovernanceCliSessionInventoryService {
  private constructor(
    private readonly auth: CliTokenAuth,
    private readonly loginKeys: CliLoginKeys,
    private readonly auditLog: CliLoginAudit,
  ) {}

  static create(options: {
    auth: CliTokenAuth;
    loginKeys: CliLoginKeys;
    auditLog: CliLoginAudit;
  }): DefaultGovernanceCliSessionInventoryService {
    return new DefaultGovernanceCliSessionInventoryService(
      options.auth,
      options.loginKeys,
      options.auditLog,
    );
  }

  async listForUser(input: CliUserInput): Promise<CliSession[]> {
    const parsed = cliUserInputSchema.parse(input);
    const records = await this.auth.findCliTokenRecordsForUser({ userId: parsed.userId });
    const buckets = new Map<number, { tokenKeys: string[]; records: CliTokenRecordEntry[] }>();
    for (const record of records) {
      const anchor = record.clientInfo?.sessionStartedAtMs ?? record.issuedAtMs;
      const bucket = buckets.get(anchor) ?? { tokenKeys: [], records: [] };
      bucket.tokenKeys.push(record.tokenKey);
      bucket.records.push(record);
      buckets.set(anchor, bucket);
    }

    return [...buckets.entries()]
      .map(([sessionStartedAtMs, bucket]) => {
        const fresh = bucket.records.reduce((left, right) =>
          left.issuedAtMs >= right.issuedAtMs ? left : right,
        );
        const login = bucket.records
          .toSorted((left, right) => right.issuedAtMs - left.issuedAtMs)
          .find((record) => record.login)?.login;

        return {
          sessionStartedAtMs,
          deviceLabel: this.deviceLabel(fresh.clientInfo),
          hostname: fresh.clientInfo?.hostname ?? null,
          uname: fresh.clientInfo?.uname ?? null,
          platform: fresh.clientInfo?.platform ?? null,
          organizationId: fresh.organizationId,
          cliApiKeyId: bucket.records.find((record) => record.cliApiKeyId)?.cliApiKeyId ?? null,
          lastSeenMs: Math.max(...bucket.records.map(({ issuedAtMs }) => issuedAtMs)),
          expiresAtMs: Math.max(...bucket.records.map(({ expiresAtMs }) => expiresAtMs)),
          tokenKeys: bucket.tokenKeys,
          reach: login?.reach ?? null,
          projectCount: login?.projectCount ?? null,
          ...(login
            ? {
                organizations: login.parts.map((part) => ({
                  id: part.organizationId,
                  name: part.organizationName,
                })),
                loginKeys: login.parts.map(({ organizationId, apiKeyId }) => ({
                  organizationId,
                  apiKeyId,
                })),
              }
            : {}),
        };
      })
      .toSorted((left, right) => right.lastSeenMs - left.lastSeenMs);
  }

  async revokeSession(input: RevokeCliSessionInput): Promise<SessionRevocation> {
    const parsed = revokeCliSessionInputSchema.parse(input);
    return this.retireSessions({
      userId: parsed.userId,
      includes: ({ sessionStartedAtMs }) => sessionStartedAtMs === parsed.sessionStartedAtMs,
    });
  }

  /** Every CLI session the person holds: each login key, then its tokens. */
  async revokeAllSessions(input: CliUserInput): Promise<SessionRevocation> {
    const parsed = cliUserInputSchema.parse(input);
    return this.retireSessions({ userId: parsed.userId, includes: () => true });
  }

  /**
   * Retires keys, then tokens, and lists again until nothing new is found: a refresh that filed
   * its pair meanwhile is caught by the next listing. One that files it later finds the token it
   * redeemed gone and undoes itself (auth's `refuseEndedRotation`).
   */
  private async retireSessions({
    userId,
    includes,
  }: {
    userId: string;
    includes: (session: CliSession) => boolean;
  }): Promise<SessionRevocation> {
    const done = new Set<string>();
    const total: SessionRevocation = { revokedTokens: 0, revokedKeys: 0 };
    let found = await this.findUnretired({ userId, includes, done });
    while (found.length > 0) {
      total.revokedKeys += await this.revokeLoginKeys({ userId, found });
      const tokenKeys = found.flatMap((entry) => entry.tokenKeys);
      if (tokenKeys.length > 0) {
        const { revokedCount } = await this.auth.revokeCliTokens({ userId, tokenKeys });
        total.revokedTokens += revokedCount;
      }
      for (const id of found.flatMap(({ keys }) => keys.map(({ apiKeyId }) => apiKeyId))) {
        done.add(id);
      }
      for (const tokenKey of tokenKeys) done.add(tokenKey);
      found = await this.findUnretired({ userId, includes, done });
    }
    return total;
  }

  /** The sessions still holding a key or token not in `done`, with only those left. */
  private async findUnretired({
    userId,
    includes,
    done,
  }: {
    userId: string;
    includes: (session: CliSession) => boolean;
    done: ReadonlySet<string>;
  }): Promise<SessionToRetire[]> {
    return (await this.listForUser({ userId }))
      .filter(includes)
      .map((session) => ({
        session,
        keys: keysOf(session).filter(({ apiKeyId }) => !done.has(apiKeyId)),
        tokenKeys: session.tokenKeys.filter((tokenKey) => !done.has(tokenKey)),
      }))
      .filter(({ keys, tokenKeys }) => keys.length + tokenKeys.length > 0);
  }

  /** Tries every key of every session; one left live is reported once all were tried. */
  private async revokeLoginKeys({
    userId,
    found,
  }: {
    userId: string;
    found: readonly SessionToRetire[];
  }): Promise<number> {
    let revoked = 0;
    const failedOrganizationIds: string[] = [];
    for (const { session, keys } of found) {
      for (const key of keys) {
        const count = await this.revokeOneKey({ userId, ...key });
        if (count === null) failedOrganizationIds.push(key.organizationId);
        else if (count > 0) {
          await this.auditRevoke({ userId, deviceLabel: session.deviceLabel, ...key });
        }
        revoked += count ?? 0;
      }
    }
    if (failedOrganizationIds.length > 0) {
      throw new CliSessionRevokeIncompleteError({ failedOrganizationIds });
    }
    return revoked;
  }

  /** The revoke, in the audit log of the organization whose key it ended. */
  private async auditRevoke({
    userId,
    organizationId,
    apiKeyId,
    deviceLabel,
  }: {
    userId: string;
    organizationId: string;
    apiKeyId: string;
    deviceLabel: string;
  }): Promise<void> {
    try {
      await this.auditLog.record({
        userId,
        organizationId,
        action: "auth.cli_login.revoked",
        targetKind: "api_key",
        targetId: apiKeyId,
        metadata: { deviceLabel, via: "devices_page" },
      });
    } catch (error) {
      logger.warn({ error, userId, organizationId }, "could not audit a revoked CLI login key");
    }
  }

  /** Keys retired for one organization, or null when the revoke failed and must be retried. */
  private async revokeOneKey({
    userId,
    organizationId,
    apiKeyId,
  }: {
    userId: string;
    organizationId: string;
    apiKeyId: string;
  }): Promise<number | null> {
    try {
      const result = await this.loginKeys.revokeCliSessionKey({ apiKeyId, userId, organizationId });
      return (result.loginKeyRevoked ? 1 : 0) + result.ingestKeysRevoked;
    } catch (error) {
      logger.warn(
        { error, userId, apiKeyId },
        "could not revoke the login key of a revoked CLI session",
      );
      return null;
    }
  }

  private deviceLabel(info: CliTokenRecordEntry["clientInfo"]): string {
    if (info?.deviceLabel?.trim()) {
      return info.deviceLabel.trim();
    }

    const platform = this.mapPlatformName(info?.platform);
    const host = info?.hostname?.trim();
    if (host && platform) {
      return `${platform} (${host})`;
    }

    return host || platform || "Unknown device";
  }

  private mapPlatformName(platform: string | undefined): string | undefined {
    if (!platform) {
      return undefined;
    }

    switch (platform.toLowerCase()) {
      case "darwin":
        return "Mac";
      case "linux":
        return "Linux";
      case "win32":
      case "windows":
        return "Windows";
      default:
        return platform;
    }
  }
}
