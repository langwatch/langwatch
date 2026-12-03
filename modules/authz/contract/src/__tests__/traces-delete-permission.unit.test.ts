/**
 * ADR-217: archiving traces and filing GDPR erasure requests take `traces:delete`, appended after
 * every existing permission and held by the Admin role only.
 * @see modules/trace/specs/trace-removal.feature
 */
import { ALL_PERMISSIONS, findPermissionIndex } from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import { builtinRolePermissions } from "../roles.ts";

describe("traces:delete", () => {
  /** @scenario "Removing traces takes its own permission, held by the Admin role" */
  it("is held by the Admin role and by no member, viewer or lite member role", () => {
    expect(builtinRolePermissions("admin").has("traces:delete")).toBe(true);
    for (const role of ["member", "viewer", "lite-member", "demo-viewer"] as const) {
      expect(builtinRolePermissions(role).has("traces:delete")).toBe(false);
    }
  });

  /** @scenario "The new permission moves no existing permission's index" */
  it("takes the last index, after every resource's own actions", () => {
    expect(findPermissionIndex("traces:delete")).toBe(ALL_PERMISSIONS.length - 1);
    expect(findPermissionIndex("opsSuspend:create")).toBe(ALL_PERMISSIONS.length - 2);
  });
});
