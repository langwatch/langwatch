import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi, CliTokenRecordEntry } from "@langwatch/auth-contract";
import { CliSessionRevokeIncompleteError } from "@langwatch/enterprise-governance-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { DefaultGovernanceCliSessionInventoryService } from "../../features/cli/services/cli-session-inventory.service.ts";

const records: CliTokenRecordEntry[] = [
  {
    tokenKey: "lwcli:access:a",
    organizationId: "org",
    cliApiKeyId: "ak_login",
    issuedAtMs: 200,
    expiresAtMs: 300,
    clientInfo: { hostname: "host", platform: "darwin", sessionStartedAtMs: 100 },
  },
  {
    tokenKey: "lwcli:refresh:r",
    organizationId: "org",
    issuedAtMs: 100,
    expiresAtMs: 1_000,
    clientInfo: { sessionStartedAtMs: 100 },
  },
];

function inventory(
  revokeCliSessionKey: ApiKeyApi["revokeCliSessionKey"] = async () => ({
    loginKeyRevoked: true,
    ingestKeysRevoked: 2,
  }),
  tokenRecords: CliTokenRecordEntry[] = records,
) {
  const findCliTokenRecordsForUser = vi.fn<AuthApi["findCliTokenRecordsForUser"]>(
    async () => tokenRecords,
  );
  const revokeCliTokens = vi.fn<AuthApi["revokeCliTokens"]>(async ({ tokenKeys }) => ({
    revokedCount: tokenKeys?.length ?? 0,
  }));
  const loginKeyRevoke = vi.fn(revokeCliSessionKey);
  const auditRecord = vi.fn<AuditLogApi["record"]>(async () => ({ id: "audit", occurredAt: 0 }));
  const service = DefaultGovernanceCliSessionInventoryService.create({
    auth: createApiFixture<AuthApi>({ findCliTokenRecordsForUser, revokeCliTokens }),
    loginKeys: createApiFixture<ApiKeyApi>({ revokeCliSessionKey: loginKeyRevoke }),
    auditLog: createApiFixture<AuditLogApi>({ record: auditRecord }),
  });
  return { service, findCliTokenRecordsForUser, revokeCliTokens, loginKeyRevoke, auditRecord };
}

/** Sessions and keys on file, where a refresh files `late` as the first key is being retired. */
function refreshedWhileRevoking({
  held,
  late,
}: {
  held: CliTokenRecordEntry[];
  late: CliTokenRecordEntry;
}) {
  const onFile = new Map(held.map((record) => [record.tokenKey, record]));
  const liveKeys = new Set(held.flatMap(({ cliApiKeyId }) => cliApiKeyId ?? []));
  let refreshed = false;
  const service = DefaultGovernanceCliSessionInventoryService.create({
    auth: createApiFixture<AuthApi>({
      findCliTokenRecordsForUser: async () => [...onFile.values()],
      revokeCliTokens: async ({ tokenKeys = [...onFile.keys()] }) => ({
        revokedCount: tokenKeys.filter((key) => onFile.delete(key)).length,
      }),
    }),
    loginKeys: createApiFixture<ApiKeyApi>({
      revokeCliSessionKey: async ({ apiKeyId }) => {
        if (!refreshed) {
          refreshed = true;
          onFile.set(late.tokenKey, late);
          if (late.cliApiKeyId) liveKeys.add(late.cliApiKeyId);
        }
        return { loginKeyRevoked: liveKeys.delete(apiKeyId), ingestKeysRevoked: 0 };
      },
    }),
    auditLog: createApiFixture<AuditLogApi>({
      record: async () => ({ id: "audit", occurredAt: 0 }),
    }),
  });
  return { service, onFile, liveKeys };
}

describe("the governance CLI session inventory", () => {
  /** @scenario "User sees only their own credentials on the devices tab (never other users')" */
  it("lists only the sessions of the person asking, never another user's", async () => {
    const ben: CliTokenRecordEntry[] = [
      {
        tokenKey: "lwcli:access:ben",
        organizationId: "org",
        cliApiKeyId: "ak_ben_login",
        issuedAtMs: 500,
        expiresAtMs: 600,
        clientInfo: { hostname: "bens-laptop", platform: "linux", sessionStartedAtMs: 400 },
      },
    ];
    const byUser: Record<string, CliTokenRecordEntry[]> = { jane: records, ben };
    const findCliTokenRecordsForUser = vi.fn<AuthApi["findCliTokenRecordsForUser"]>(
      async ({ userId }) => byUser[userId] ?? [],
    );
    const service = DefaultGovernanceCliSessionInventoryService.create({
      auth: createApiFixture<AuthApi>({ findCliTokenRecordsForUser }),
      loginKeys: createApiFixture<ApiKeyApi>({}),
      auditLog: createApiFixture<AuditLogApi>({}),
    });

    const sessions = await service.listForUser({ userId: "jane" });

    expect(sessions.map((session) => session.cliApiKeyId)).toEqual(["ak_login"]);
    expect(sessions.flatMap((session) => session.tokenKeys)).not.toContain("lwcli:access:ben");
    expect(findCliTokenRecordsForUser).toHaveBeenCalledTimes(1);
    expect(findCliTokenRecordsForUser).toHaveBeenCalledWith({ userId: "jane" });
  });

  it("groups rotated tokens into one device session", async () => {
    const { service, findCliTokenRecordsForUser } = inventory();

    const sessions = await service.listForUser({ userId: "user" });

    expect(findCliTokenRecordsForUser).toHaveBeenCalledWith({ userId: "user" });
    expect(sessions).toEqual([
      {
        sessionStartedAtMs: 100,
        deviceLabel: "Mac (host)",
        hostname: "host",
        uname: null,
        platform: "darwin",
        organizationId: "org",
        cliApiKeyId: "ak_login",
        lastSeenMs: 200,
        expiresAtMs: 1_000,
        tokenKeys: ["lwcli:access:a", "lwcli:refresh:r"],
        reach: null,
        projectCount: null,
      },
    ]);
  });

  describe("when the login reaches three organizations (ADR-212)", () => {
    const login: CliTokenRecordEntry = {
      tokenKey: "lwcli:access:box",
      organizationId: "org-langwatch",
      cliApiKeyId: "ak_langwatch",
      issuedAtMs: 200,
      expiresAtMs: 1_000,
      clientInfo: { deviceLabel: "box", sessionStartedAtMs: 100 },
      login: {
        reach: "all",
        projectCount: null,
        parts: [
          {
            organizationId: "org-langwatch",
            organizationName: "LangWatch",
            apiKeyId: "ak_langwatch",
          },
          { organizationId: "org-personal", organizationName: "Personal", apiKeyId: "ak_personal" },
          { organizationId: "org-acme", organizationName: "ACME", apiKeyId: "ak_acme" },
        ],
      },
    };

    /** @scenario "The devices page shows what each login reaches" */
    it("lists the organizations the login reaches", async () => {
      const { service } = inventory(undefined, [login]);

      const [session] = await service.listForUser({ userId: "sam" });

      expect(session?.reach).toBe("all");
      expect(session?.organizations?.map(({ name }) => name)).toEqual([
        "LangWatch",
        "Personal",
        "ACME",
      ]);
    });

    /** @scenario "Revoking from devices ends the login in every organization" */
    it("revokes the login's key in every organization it reaches", async () => {
      const { service, loginKeyRevoke } = inventory(undefined, [login]);

      await service.revokeSession({ userId: "sam", sessionStartedAtMs: 100 });

      expect(loginKeyRevoke.mock.calls.map(([input]) => input)).toEqual([
        { apiKeyId: "ak_langwatch", userId: "sam", organizationId: "org-langwatch" },
        { apiKeyId: "ak_personal", userId: "sam", organizationId: "org-personal" },
        { apiKeyId: "ak_acme", userId: "sam", organizationId: "org-acme" },
      ]);
    });

    it("still revokes every organization's key when a newer project fork token has no login", async () => {
      const fork: CliTokenRecordEntry = {
        tokenKey: "lwcli:access:fork",
        organizationId: "org-acme",
        issuedAtMs: 300,
        expiresAtMs: 1_000,
        clientInfo: { deviceLabel: "box", sessionStartedAtMs: 100 },
      };
      const { service, loginKeyRevoke } = inventory(undefined, [login, fork]);

      await service.revokeSession({ userId: "sam", sessionStartedAtMs: 100 });

      expect(loginKeyRevoke.mock.calls.map(([input]) => input.apiKeyId)).toEqual([
        "ak_langwatch",
        "ak_personal",
        "ak_acme",
      ]);
    });

    /** @scenario "Revoking from devices is in each organization's audit log" */
    it("writes the revoke into each organization's audit log, naming the device", async () => {
      const { service, auditRecord } = inventory(undefined, [login]);

      await service.revokeSession({ userId: "sam", sessionStartedAtMs: 100 });

      expect(auditRecord.mock.calls.map(([entry]) => entry)).toEqual(
        ["org-langwatch", "org-personal", "org-acme"].map((organizationId) =>
          expect.objectContaining({
            organizationId,
            userId: "sam",
            action: "auth.cli_login.revoked",
            targetKind: "api_key",
            metadata: { deviceLabel: "box", via: "devices_page" },
          }),
        ),
      );
    });
  });

  /** @scenario Revoking a device from the devices tab retires its login key and its ingest keys */
  it("revokes one session by asking auth for exactly its tokens", async () => {
    const { service, revokeCliTokens } = inventory();

    const result = await service.revokeSession({ userId: "user", sessionStartedAtMs: 100 });

    expect(result).toEqual({ revokedTokens: 2, revokedKeys: 3 });
    expect(revokeCliTokens).toHaveBeenCalledWith({
      userId: "user",
      tokenKeys: ["lwcli:access:a", "lwcli:refresh:r"],
    });
  });

  it("revokes nothing for a session the person does not hold", async () => {
    const { service, revokeCliTokens } = inventory();

    const result = await service.revokeSession({ userId: "user", sessionStartedAtMs: 999 });

    expect(result).toEqual({ revokedTokens: 0, revokedKeys: 0 });
    expect(revokeCliTokens).not.toHaveBeenCalled();
  });

  /** @scenario Revoking a device from the devices tab retires its login key and its ingest keys */
  it("retires the session's login key through api-key, as main's revoke did", async () => {
    const { service, loginKeyRevoke } = inventory();

    await service.revokeSession({ userId: "user", sessionStartedAtMs: 100 });

    expect(loginKeyRevoke).toHaveBeenCalledWith({
      apiKeyId: "ak_login",
      userId: "user",
      organizationId: "org",
    });
  });

  /** @scenario "A refresh during a revoke from devices is revoked too" */
  it.each([
    {
      revoke: "one session",
      run: (service: DefaultGovernanceCliSessionInventoryService) =>
        service.revokeSession({ userId: "user", sessionStartedAtMs: 100 }),
    },
    {
      revoke: "every session",
      run: (service: DefaultGovernanceCliSessionInventoryService) =>
        service.revokeAllSessions({ userId: "user" }),
    },
  ])("leaves nothing a refresh filed while $revoke was being revoked", async ({ run }) => {
    const { service, onFile, liveKeys } = refreshedWhileRevoking({
      held: records,
      late: { ...records[0]!, tokenKey: "lwcli:refresh:late", cliApiKeyId: "ak_late" },
    });

    const revoked = await run(service);

    expect([...onFile.keys()]).toEqual([]);
    expect([...liveKeys]).toEqual([]);
    expect(revoked.revokedTokens).toBe(3);
  });

  /** @scenario "A failed revoke from devices keeps the device listed to try again" */
  it("keeps the session's tokens when its login key cannot be retired, so a retry can finish", async () => {
    const { service, revokeCliTokens } = inventory(async () => {
      throw new Error("api-key unavailable");
    });

    await expect(
      service.revokeSession({ userId: "user", sessionStartedAtMs: 100 }),
    ).rejects.toBeInstanceOf(CliSessionRevokeIncompleteError);
    expect(revokeCliTokens).not.toHaveBeenCalled();
  });

  it("revokes every session: each login key, then its tokens", async () => {
    const { service, revokeCliTokens } = inventory();

    await expect(service.revokeAllSessions({ userId: "user" })).resolves.toEqual({
      revokedTokens: 2,
      revokedKeys: 3,
    });
    expect(revokeCliTokens).toHaveBeenCalledWith({
      userId: "user",
      tokenKeys: ["lwcli:access:a", "lwcli:refresh:r"],
    });
  });

  describe("when jane holds a laptop and a desktop session and revokes every device", () => {
    const device = ({ key, startedAtMs }: { key: string; startedAtMs: number }) => ({
      tokenKey: `lwcli:access:${key}`,
      organizationId: "org",
      cliApiKeyId: `login_${key}`,
      issuedAtMs: startedAtMs,
      expiresAtMs: 1_000,
      clientInfo: { sessionStartedAtMs: startedAtMs },
    });

    /** @scenario Revoking every device retires every session's keys */
    it("asks api-key to retire each session's login key and the ingest keys under it", async () => {
      const retired: string[] = [];
      const { service, revokeCliTokens } = inventory(
        async ({ apiKeyId }) => {
          retired.push(apiKeyId);
          return { loginKeyRevoked: true, ingestKeysRevoked: 1 };
        },
        [device({ key: "laptop", startedAtMs: 100 }), device({ key: "desktop", startedAtMs: 200 })],
      );

      await expect(service.revokeAllSessions({ userId: "jane" })).resolves.toEqual({
        revokedTokens: 2,
        revokedKeys: 4,
      });

      expect(retired.toSorted()).toEqual(["login_desktop", "login_laptop"]);
      expect(revokeCliTokens).toHaveBeenCalledWith({
        userId: "jane",
        tokenKeys: ["lwcli:access:desktop", "lwcli:access:laptop"],
      });
    });
  });
});
