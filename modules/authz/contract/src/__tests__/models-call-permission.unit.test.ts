/**
 * The `models:call` permission a LangWatch API key needs to call LangWatch's own models.
 * Spec: specs/ai-gateway/langwatch-models-api-key-door.feature
 */
import {
  authzPermissionSchema,
  isRegistryPermission,
  permissionSatisfiedBy,
} from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import { builtinRoleGrants } from "../roles.ts";

describe("the models:call permission", () => {
  describe("when a key holds every permission", () => {
    // supports: "A full-access LangWatch key is accepted for the LangWatch models"
    it("is carried by the member and admin roles, and not by the viewer role", () => {
      expect(isRegistryPermission("models:call")).toBe(true);
      expect(builtinRoleGrants({ role: "admin", permission: "models:call" })).toBe(true);
      expect(builtinRoleGrants({ role: "member", permission: "models:call" })).toBe(true);
      expect(builtinRoleGrants({ role: "viewer", permission: "models:call" })).toBe(false);
    });
  });

  describe("when a key is restricted to models:call only", () => {
    // supports: "A restricted key granted models:call is accepted"
    it("is a permission a restricted key can be granted, which no other grant implies", () => {
      expect(authzPermissionSchema.validate("models:call")).toBe(true);
      expect(
        permissionSatisfiedBy({
          granted: new Set(["agentCache:manage"]),
          requested: "models:call",
        }),
      ).toBe(false);
    });
  });
});
