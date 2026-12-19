/**
 * @see modules/staff-access/specs/staff-access-use.feature
 * @see modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import {
  isRegistryPermission,
  permissionSatisfiedBy,
  ALL_PERMISSIONS,
} from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import { bindingScopeCanGrantPermission } from "../scope.ts";
import {
  STAFF_PROJECT_KEY_PERMISSIONS,
  STAFF_READER_CONTENT_PERMISSIONS,
  STAFF_READER_METADATA_PERMISSIONS,
  STAFF_SUPPORT_WRITE_PERMISSIONS,
  STAFF_WRITES_WITHOUT_SPEND,
  staffAccessPermissions,
} from "../staff-roles.ts";

const READER = [...STAFF_READER_METADATA_PERMISSIONS, ...STAFF_READER_CONTENT_PERMISSIONS];
const SUPPORT = [...STAFF_READER_METADATA_PERMISSIONS, ...STAFF_SUPPORT_WRITE_PERMISSIONS];
const FORBIDDEN_RESOURCES = [
  "secrets",
  "virtualKeys",
  "gatewayProviders",
  "sso",
  "organization",
  "team",
  "webhookEndpoints",
  "ingestionSources",
  "governance",
  "langy",
  "playground",
  "ops",
  "opsRead",
  "opsCopy",
  "opsSuspend",
  "opsBanDomain",
  "opsPlusDomain",
  "auditLog",
  "gatewaySpend",
];

describe("the staff permission bags", () => {
  /** @scenario "The staff roles hold no credential, member, billing or delete permission" */
  it("hold no credential, member, billing, ops, delete or manage permission", () => {
    for (const permission of [...READER, ...SUPPORT]) {
      const [resource, action] = permission.split(":");
      expect(FORBIDDEN_RESOURCES, permission).not.toContain(resource);
      expect(["delete", "manage"], permission).not.toContain(action);
    }
    for (const permission of READER) {
      expect(["create", "update"], permission).not.toContain(permission.split(":")[1]);
    }
  });

  /** @scenario "The support bag writes prompts and triggers" */
  it("writes prompts and triggers, and never deletes or manages them", () => {
    expect(STAFF_SUPPORT_WRITE_PERMISSIONS).toEqual(
      expect.arrayContaining([
        "prompts:create",
        "prompts:update",
        "triggers:create",
        "triggers:update",
      ]),
    );
    for (const permission of STAFF_SUPPORT_WRITE_PERMISSIONS) {
      expect(["create", "update"], permission).toContain(permission.split(":")[1]);
    }
  });

  it("keeps prompt text out of the metadata bag", () => {
    expect(STAFF_READER_METADATA_PERMISSIONS).not.toContain("prompts:view");
    expect(STAFF_READER_CONTENT_PERMISSIONS).toContain("prompts:view");
  });

  it("lets a support key write without the spend tick only to datasets, all inside its bag", () => {
    expect(STAFF_WRITES_WITHOUT_SPEND.toSorted()).toEqual(["datasets:create", "datasets:update"]);
    for (const permission of STAFF_WRITES_WITHOUT_SPEND) {
      expect(STAFF_SUPPORT_WRITE_PERMISSIONS).toContain(permission);
    }
  });

  it("names only registry permissions an organization binding can grant", () => {
    for (const permission of [...READER, ...SUPPORT]) {
      expect(isRegistryPermission(permission), permission).toBe(true);
      expect(bindingScopeCanGrantPermission({ scopeType: "ORGANIZATION", permission })).toBe(true);
    }
  });
});

describe("staffAccessPermissions", () => {
  /** @scenario "Scopes map to permission bags" */
  it("gives metadata no trace read, content trace reads, and support the write bag", () => {
    const metadata = staffAccessPermissions({ scopes: ["org:metadata"] });
    const content = staffAccessPermissions({ scopes: ["org:content"] });
    const support = staffAccessPermissions({ scopes: ["org:support"] });

    expect(metadata.toSorted()).toEqual([...STAFF_READER_METADATA_PERMISSIONS].toSorted());
    expect(metadata).not.toContain("traces:view");
    expect(content).toContain("traces:view");
    expect(content.toSorted()).toEqual(READER.toSorted());
    expect(support.toSorted()).toEqual(SUPPORT.toSorted());
    expect(support).not.toContain("traces:view");
  });

  it("combines content and support, each permission once", () => {
    const both = staffAccessPermissions({ scopes: ["org:content", "org:support", "ops:read"] });

    expect(new Set(both).size).toBe(both.length);
    expect(both.toSorted()).toEqual([...new Set([...READER, ...SUPPORT])].toSorted());
  });

  it("grants nothing in an organization for ops:read alone", () => {
    expect(staffAccessPermissions({ scopes: ["ops:read"] })).toEqual([]);
  });
});

describe("the staff project key bag", () => {
  /** @scenario "The staff project key bag holds no credential, member or settings permission" */
  it("reads prompts and datasets, runs experiments, and deletes nothing but experiments and evaluators", () => {
    expect(STAFF_PROJECT_KEY_PERMISSIONS).toEqual(
      expect.arrayContaining([
        "prompts:view",
        "datasets:view",
        "experiments:manage",
        "evaluations:manage",
      ]),
    );
    for (const permission of STAFF_PROJECT_KEY_PERMISSIONS) {
      expect(isRegistryPermission(permission), permission).toBe(true);
      expect(FORBIDDEN_RESOURCES, permission).not.toContain(permission.split(":")[0]);
    }
    const granted = new Set<string>(STAFF_PROJECT_KEY_PERMISSIONS);
    const deletes = ALL_PERMISSIONS.filter(
      (permission) =>
        permission.endsWith(":delete") && permissionSatisfiedBy({ requested: permission, granted }),
    );
    expect(deletes.toSorted()).toEqual(["evaluations:delete", "experiments:delete"]);
  });
});
