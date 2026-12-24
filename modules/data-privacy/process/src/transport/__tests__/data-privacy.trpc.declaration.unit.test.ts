/**
 * The `dataPrivacy.*` wire, pinned: every procedure name, kind and access. A loosened access
 * decision is a widened surface; accepting the PII redaction model's price is an organization
 * admin's alone. Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import type { TrpcProcedureFactory } from "@langwatch/api/trpc";
import { dataPrivacyTrpc } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { dataPrivacyTrpcTransport } from "../data-privacy.trpc.ts";

type DeclaredAccess = string | { kind: string };

/** Mounts the declaration and records the access each procedure asked for, by its name. */
function declaredAccess(): ReadonlyMap<string, DeclaredAccess> {
  const declared = new Map<string, DeclaredAccess>();

  const runtime: TrpcProcedureFactory<object> = {
    procedure: ({ procedure, access }) => {
      declared.set(procedure, access.kind === "permission" ? access.permission : access);

      return {};
    },
    router: (record) => record,
  };

  dataPrivacyTrpcTransport.router(runtime, () => {
    throw new Error("the wire table never resolves an application");
  });

  return declared;
}

function kindOf(access: DeclaredAccess | undefined): string {
  if (access === undefined) return "undeclared";
  return typeof access === "string" ? `permission:${access}` : access.kind;
}

describe("the data privacy tRPC declaration", () => {
  describe("given the contract and the server it is bound to", () => {
    /** @scenario "Only an organization admin can accept the price" */
    it("keeps the wire names, kinds and access decisions", () => {
      const access = declaredAccess();
      const table = Object.entries(dataPrivacyTrpc.members).map(([name, member]) => [
        name,
        member.kind,
        kindOf(access.get(`${dataPrivacyTrpc.namespace}.${name}`)),
      ]);

      expect(table).toEqual([
        ["getSnapshot", "query", "permission:project:view"],
        ["setForScope", "mutation", "service-authorized"],
        ["removeForScope", "mutation", "service-authorized"],
        ["getOrganizationSnapshot", "query", "permission:organization:view"],
        ["setForOrganizationScope", "mutation", "permission-by-input"],
        ["removeForOrganizationScope", "mutation", "permission-by-input"],
        ["acceptPiiRedactionModel", "mutation", "permission:organization:manage"],
        ["getPiiRedactionLevel", "query", "permission:project:view"],
        ["turnOnPiiRedaction", "mutation", "permission:project:manage"],
      ]);
    });

    /** @scenario "The organization-anchored procedures declare the permission of the tier they write" */
    it("asks each organization-anchored write the permission of the tier it writes", () => {
      const access = declaredAccess();
      const expected = {
        kind: "permission-by-input",
        field: "scope.scopeType",
        map: {
          ORGANIZATION: {
            permission: "organization:manage",
            tier: "organization",
            field: "organizationId",
          },
          DEPARTMENT: {
            permission: "organization:manage",
            tier: "organization",
            field: "organizationId",
          },
          TEAM: { permission: "team:manage", tier: "team", field: "scope.scopeId" },
          PROJECT: { permission: "project:manage", tier: "project", field: "scope.scopeId" },
        },
      };

      expect(access.get("dataPrivacy.setForOrganizationScope")).toEqual(expected);
      expect(access.get("dataPrivacy.removeForOrganizationScope")).toEqual(expected);
      expect(access.get("dataPrivacy.getOrganizationSnapshot")).toBe("organization:view");
    });
  });
});
