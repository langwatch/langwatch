/**
 * @vitest-environment node
 * The background step that releases grants revoked system keys still hold: it pages by key id,
 * releases through the same path a revoke takes, and a second pass finds nothing left.
 */
import {
  AGENT_SANDBOX_API_KEY_NAME,
  LANGY_SESSION_API_KEY_NAME,
  WORKFLOW_RUN_API_KEY_NAME,
} from "@langwatch/api-key-contract";
import type { AuthzAccessBinding, AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import {
  type RevokedKeyGrantSweepReport,
  RevokedSystemKeyGrantSweepService,
} from "../revoked-system-key-grant-sweep.service.ts";

const ORGANIZATION = "org_acme";

function binding(apiKeyId: string): AuthzAccessBinding {
  return {
    id: `grant-${apiKeyId}`,
    organizationId: ORGANIZATION,
    userId: null,
    groupId: null,
    apiKeyId,
    role: "CUSTOM",
    customRoleId: `role-${apiKeyId}`,
    scopeType: "PROJECT",
    scopeId: "project_acme",
    createdAt: new Date(0),
    user: null,
    group: null,
    apiKey: null,
    customRole: null,
  };
}

async function harness() {
  const repository = MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() });
  const held = new Map<string, AuthzAccessBinding[]>();
  const rolesDeleted: string[] = [];
  const failing = new Set<string>();
  const grants = createApiFixture<AuthzApi>({
    listApiKeyBindings: async ({ apiKeyIds }) => apiKeyIds.flatMap((id) => held.get(id) ?? []),
    revokeBindingsWhere: async ({ where }) => {
      if (failing.has(where.apiKeyId ?? "")) throw new Error("authz unavailable");
      const count = held.get(where.apiKeyId ?? "")?.length ?? 0;
      held.delete(where.apiKeyId ?? "");
      return count;
    },
    deleteRole: async ({ roleId }) => {
      rolesDeleted.push(roleId);
      return { deleted: true } as never;
    },
  });
  const key = async (
    name: string,
    {
      revoked,
      systemManaged = true,
      pending = false,
    }: { revoked: boolean; systemManaged?: boolean; pending?: boolean },
  ) => {
    const row = await repository.create({
      name,
      description: null,
      lookupId: `lookup-${name}-${held.size}`,
      hashedSecret: "hashed",
      permissionMode: "restricted",
      userId: null,
      createdByUserId: null,
      organizationId: ORGANIZATION,
      expiresAt: null,
      ingestSourceType: null,
      ingestionTemplateId: null,
      isSystemManaged: systemManaged,
      startsDisabled: pending,
      grants: [],
    });
    held.set(row.id, [binding(row.id)]);
    if (revoked)
      await repository.revoke({ id: row.id, organizationId: ORGANIZATION, cause: "user" });
    return row;
  };
  const keys = {
    langy: await key(LANGY_SESSION_API_KEY_NAME, { revoked: true }),
    sandbox: await key(AGENT_SANDBOX_API_KEY_NAME, { revoked: true }),
    workflowRun: await key(WORKFLOW_RUN_API_KEY_NAME, { revoked: true }),
    liveLangy: await key(LANGY_SESSION_API_KEY_NAME, { revoked: false }),
    customerRunNamed: await key(WORKFLOW_RUN_API_KEY_NAME, { revoked: true, systemManaged: false }),
    customer: await key("my production key", { revoked: true, systemManaged: false }),
    pendingLangy: await key(LANGY_SESSION_API_KEY_NAME, { revoked: false, pending: true }),
  };
  const saved: RevokedKeyGrantSweepReport[] = [];
  const sweep = (options: { pageSize?: number } = {}) =>
    RevokedSystemKeyGrantSweepService.create({ repository, grants, ...options });
  const run = ({
    dryRun = false,
    from = null,
    pageSize,
  }: {
    dryRun?: boolean;
    from?: RevokedKeyGrantSweepReport | null;
    pageSize?: number;
  } = {}) =>
    sweep({ pageSize }).releaseLeftGrants({
      from,
      dryRun,
      signal: new AbortController().signal,
      onPage: async (report) => void saved.push(report),
    });
  return { keys, held, rolesDeleted, saved, failing, run };
}

describe("RevokedSystemKeyGrantSweepService.releaseLeftGrants", () => {
  describe("given revoked system keys still holding grants, a live one and customer keys", () => {
    /** @scenario A background step releases the grants revoked system keys still hold */
    it("releases the grants and custom roles of the revoked system keys only", async () => {
      const { keys, held, rolesDeleted, run } = await harness();

      const report = await run();

      expect(report).toMatchObject({ scanned: 3, holdingGrants: 3 });
      for (const released of [keys.langy, keys.sandbox, keys.workflowRun]) {
        expect(held.has(released.id)).toBe(false);
      }
      for (const kept of [
        keys.liveLangy,
        keys.customerRunNamed,
        keys.customer,
        keys.pendingLangy,
      ]) {
        expect(held.has(kept.id)).toBe(true);
      }
      expect(rolesDeleted).toHaveLength(3);
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("finds nothing left to release on a second run", async () => {
      const { rolesDeleted, run } = await harness();
      await run();

      const again = await run();

      expect(again).toMatchObject({ scanned: 3, holdingGrants: 0 });
      expect(rolesDeleted).toHaveLength(3);
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("releases nothing and saves no checkpoint on a dry run", async () => {
      const { held, saved, run } = await harness();

      const report = await run({ dryRun: true });

      expect(report).toMatchObject({ scanned: 3, holdingGrants: 3 });
      expect(held.size).toBe(7);
      expect(saved).toEqual([]);
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("saves a checkpoint per page and resumes after the last saved key", async () => {
      const { held, saved, run } = await harness();
      await run({ pageSize: 2 });
      const [firstPage] = saved;

      expect(saved.map((report) => report.scanned)).toEqual([2, 3]);
      expect(firstPage).toMatchObject({ scanned: 2, holdingGrants: 2 });

      const resumed = await run({ from: firstPage!, pageSize: 2 });

      expect(resumed).toMatchObject({ afterId: saved[1]!.afterId, scanned: 3, holdingGrants: 2 });
      expect(held.size).toBe(4);
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("throws before saving a page whose release failed, so a retry repeats that page", async () => {
      const { keys, held, saved, failing, run } = await harness();
      failing.add(keys.sandbox.id);

      await expect(run()).rejects.toThrow(/could not be released/);

      expect(saved).toEqual([]);
      expect(held.has(keys.langy.id)).toBe(false);
      expect(held.has(keys.sandbox.id)).toBe(true);

      failing.clear();
      await expect(run()).resolves.toMatchObject({ scanned: 3, holdingGrants: 1 });
      expect(held.has(keys.sandbox.id)).toBe(false);
    });
  });
});
