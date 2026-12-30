/**
 * @vitest-environment node
 * The namespace the project mounts: wire names, kinds, declared answers
 * and the access each procedure carries. Read back off the declaration itself,
 * so nothing here depends on the shape of a tRPC internal.
 */
import type { TrpcAccess, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { projectTrpc } from "@langwatch/project-contract";
import { describe, expect, it } from "vitest";

import { projectTrpcTransport } from "../project.trpc.ts";

/** What a declaration asks a runtime to build, collected instead of built. */
type Declared = Readonly<{ router(factory: never, app: never): unknown }>;

function declaredAccess(transport: Declared): Record<string, TrpcAccess> {
  const declared: Record<string, TrpcAccess> = {};
  const factory = {
    procedure: (request: TrpcProcedureRequest<object>) => {
      declared[request.procedure] = request.access;

      return null;
    },
    router: (record: Readonly<Record<string, unknown>>) => record,
  };

  transport.router(factory as never, (() => ({})) as never);

  return declared;
}

describe("the project tRPC declarations", () => {
  describe("given the contract the browser reads", () => {
    it("keeps the namespace and the procedure names of each surface", () => {
      expect(projectTrpc.namespace).toBe("project");
      expect(Object.keys(projectTrpc.members).toSorted()).toEqual([
        "aggregateMemberCandidates",
        "archiveById",
        "closeLegacyKeyNotice",
        "create",
        "getHasFirstMessage",
        "getLegacyKeyStatus",
        "legacyKeyNotice",
        "legacyKeys",
        "personalPrivacy",
        "revokeProjectApiKey",
        "update",
        "updateAggregateRule",
      ]);
    });

    /** @scenario The procedures that revealed or rotated the project key are gone */
    it("declares neither the key reveal nor the key rotation", () => {
      expect(Object.keys(projectTrpc.members)).not.toContain("getProjectAPIKey");
      expect(Object.keys(projectTrpc.members)).not.toContain("regenerateApiKey");
      expect(Object.keys(declaredAccess(projectTrpcTransport))).not.toContain(
        "project.getProjectAPIKey",
      );
      expect(Object.keys(declaredAccess(projectTrpcTransport))).not.toContain(
        "project.regenerateApiKey",
      );
    });

    it("reads with a query and changes with a mutation", () => {
      expect(
        Object.fromEntries(
          Object.entries(projectTrpc.members).map(([name, member]) => [name, member.kind]),
        ),
      ).toEqual({
        create: "mutation",
        getHasFirstMessage: "query",
        getLegacyKeyStatus: "query",
        legacyKeys: "query",
        legacyKeyNotice: "query",
        closeLegacyKeyNotice: "mutation",
        revokeProjectApiKey: "mutation",
        update: "mutation",
        archiveById: "mutation",
        updateAggregateRule: "mutation",
        aggregateMemberCandidates: "query",
        personalPrivacy: "query",
      });
    });

    it("declares an answer for every procedure", () => {
      for (const [name, member] of Object.entries(projectTrpc.members)) {
        expect([name, member.output !== undefined]).toEqual([name, true]);
      }
    });
  });

  describe("given the server half a process mounts", () => {
    /** @scenario Editing an aggregate's rule asks organisation manage of the aggregate's organisation */
    it("keeps the gate each project procedure has always carried", () => {
      expect(declaredAccess(projectTrpcTransport)).toEqual({
        // The tier a create is judged at depends on what it asked for, so the
        // handler resolves it and the declaration records both permissions.
        "project.create": {
          kind: "service-authorized",
          reason: expect.any(String),
          permissions: ["project:create", "organization:manage"],
          enforces: { teamId: expect.any(String), organizationId: expect.any(String) },
        },
        "project.getHasFirstMessage": { kind: "permission", permission: "project:view" },
        "project.getLegacyKeyStatus": { kind: "permission", permission: "project:manage" },
        // Organisation-wide read, judged per project: rows the caller cannot
        // manage are dropped.
        "project.legacyKeys": {
          kind: "service-authorized",
          reason: expect.any(String),
          permissions: ["project:manage"],
          enforces: { organizationId: expect.any(String) },
        },
        // Anyone who views the project may ask; the service answers due to its owner alone.
        "project.legacyKeyNotice": { kind: "permission", permission: "project:view" },
        "project.closeLegacyKeyNotice": { kind: "permission", permission: "project:view" },
        "project.revokeProjectApiKey": { kind: "permission", permission: "project:manage" },
        "project.update": { kind: "permission", permission: "project:update" },
        "project.archiveById": { kind: "permission", permission: "project:delete" },
        "project.updateAggregateRule": {
          kind: "permission",
          permission: "organization:manage",
          via: "projectId",
        },
        "project.aggregateMemberCandidates": {
          kind: "permission",
          permission: "organization:manage",
        },
        "project.personalPrivacy": { kind: "permission", permission: "organization:view" },
      });
    });
  });
});
