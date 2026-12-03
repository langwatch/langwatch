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
    const sessions = await this.listForUser({ userId: parsed.userId });
    const target = sessions.find(
      ({ sessionStartedAtMs }) => sessionStartedAtMs === parsed.sessionStartedAtMs,
    );
    if (!target) return { revokedTokens: 0, revokedKeys: 0 };

    const revokedKeys = await this.revokeLoginKey({ userId: parsed.userId, session: target });
    const { revokedCount } = await this.auth.revokeCliTokens({
      userId: parsed.userId,
      tokenKeys: target.tokenKeys,
    });
    const late = await this.revokeLateRefresh({ userId: parsed.userId, revoked: target });
    return {
      revokedTokens: revokedCount + late.revokedTokens,
      revokedKeys: revokedKeys + late.revokedKeys,
    };
  }

  /**
   * A refresh that landed while the session was being revoked minted tokens, and maybe a key,
   * the first listing did not hold: a second pass over the same session retires those too.
   */
  private async revokeLateRefresh({
    userId,
    revoked,
  }: {
    userId: string;
    revoked: CliSession;
  }): Promise<SessionRevocation> {
    const again = (await this.listForUser({ userId })).find(
      ({ sessionStartedAtMs }) => sessionStartedAtMs === revoked.sessionStartedAtMs,
    );
    const tokenKeys = (again?.tokenKeys ?? []).filter((key) => !revoked.tokenKeys.includes(key));
    const keyIds = new Set((revoked.loginKeys ?? []).map(({ apiKeyId }) => apiKeyId));
    keyIds.add(revoked.cliApiKeyId ?? "");
    const loginKeys = (again?.loginKeys ?? []).filter(({ apiKeyId }) => !keyIds.has(apiKeyId));
    if (!again || (tokenKeys.length === 0 && loginKeys.length === 0)) {
      return { revokedTokens: 0, revokedKeys: 0 };
    }
    const revokedKeys = await this.revokeLoginKey({
      userId,
      session: { ...again, loginKeys, cliApiKeyId: null },
    });
    const { revokedCount } =
      tokenKeys.length > 0
        ? await this.auth.revokeCliTokens({ userId, tokenKeys })
        : { revokedCount: 0 };
    return { revokedTokens: revokedCount, revokedKeys };
  }

  /** Every CLI session the person holds: each login key, then every token. */
  async revokeAllSessions(input: CliUserInput): Promise<SessionRevocation> {
    const parsed = cliUserInputSchema.parse(input);
    let revokedKeys = 0;
    const failedOrganizationIds: string[] = [];
    for (const session of await this.listForUser({ userId: parsed.userId })) {
      try {
        revokedKeys += await this.revokeLoginKey({ userId: parsed.userId, session });
      } catch (error) {
        if (!(error instanceof CliSessionRevokeIncompleteError)) throw error;
        failedOrganizationIds.push(...error.meta.failedOrganizationIds);
      }
    }
    if (failedOrganizationIds.length > 0) {
      throw new CliSessionRevokeIncompleteError({ failedOrganizationIds });
    }
    const { revokedCount } = await this.auth.revokeCliTokens({ userId: parsed.userId });
    return { revokedTokens: revokedCount, revokedKeys };
  }

  /** Every key of the login, one per organization it reaches (ADR-210), or its one key. */
  private async revokeLoginKey({
    userId,
    session,
  }: {
    userId: string;
    session: CliSession;
  }): Promise<number> {
    const keys =
      session.loginKeys ??
      (session.cliApiKeyId
        ? [{ organizationId: session.organizationId, apiKeyId: session.cliApiKeyId }]
        : []);
    let revoked = 0;
    const failedOrganizationIds: string[] = [];
    for (const key of keys) {
      const count = await this.revokeOneKey({ userId, ...key });
      if (count === null) failedOrganizationIds.push(key.organizationId);
      else if (count > 0) {
        await this.auditRevoke({ userId, deviceLabel: session.deviceLabel, ...key });
      }
      revoked += count ?? 0;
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
