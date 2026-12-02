/**
 * @vitest-environment node
 * Releasing the grants of keys already revoked: one organization's failed read is logged and the
 * other organizations' keys are still released.
 */
import type { AuthzAccessBinding, AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ApiKeyGrantReleaseService } from "../api-key-grant-release.service.ts";

function binding(apiKeyId: string, organizationId: string): AuthzAccessBinding {
  return {
    id: `grant-${apiKeyId}`,
    organizationId,
    userId: null,
    groupId: null,
    apiKeyId,
    role: "CUSTOM",
    customRoleId: `role-${apiKeyId}`,
    scopeType: "PROJECT",
    scopeId: `project-${organizationId}`,
    createdAt: new Date(0),
    user: null,
    group: null,
    apiKey: null,
    customRole: null,
  };
}

describe("ApiKeyGrantReleaseService.releaseRevoked", () => {
  describe("given revoked keys in two organizations, one whose grant read fails", () => {
    /** @scenario The hourly sweep releases the grants of the Langy session keys it retires */
    it("releases the readable organization's keys and goes on past the failed read", async () => {
      const released: string[] = [];
      const grants = createApiFixture<AuthzApi>({
        listApiKeyBindings: async ({ organizationId, apiKeyIds }) => {
          if (organizationId === "org_broken") throw new Error("grants head unavailable");
          return apiKeyIds.map((id) => binding(id, organizationId));
        },
        revokeBindingsWhere: async ({ where }) => {
          released.push(where.apiKeyId ?? "");
          return 1;
        },
        deleteRole: async () => ({ deleted: true }) as never,
      });

      const answer = await ApiKeyGrantReleaseService.create({ grants }).releaseRevoked({
        keys: [
          { id: "key_broken", organizationId: "org_broken" },
          { id: "key_acme", organizationId: "org_acme" },
        ],
      });

      expect(answer).toEqual({ holdingGrants: 1, failedKeyIds: ["key_broken"] });
      expect(released).toEqual(["key_acme"]);
    });
  });
});
