/**
 * What a directory arrival on no team reaches: the organization-wide binding admission writes
 * (Viewer for a Lite Member seat, Member for a full seat) and nothing else.
 * Spec: modules/organization/specs/team-access-waiting.feature
 */
import { describe, expect, it } from "vitest";

import type { AuthzScopeRef, CollectedBinding, CollectedGrants } from "../authz.ts";
import { AuthzEngine } from "../engine.ts";

const engine = new AuthzEngine();
const ORG = "org-1";
const orgScope: AuthzScopeRef = { type: "organization", id: ORG };
const projectScope: AuthzScopeRef = {
  type: "project",
  id: "proj-1",
  teamId: "team-1",
  organizationId: ORG,
};

function arrival({
  organizationRole,
  roleKey,
}: {
  organizationRole: CollectedGrants["organizationRole"];
  roleKey: CollectedBinding["roleKey"];
}): CollectedGrants {
  const binding: CollectedBinding = {
    roleKey,
    scopeType: "ORGANIZATION",
    scopeId: ORG,
    viaGroupId: null,
  };
  return {
    principal: { type: "user", id: "user-arrival" },
    organizationId: ORG,
    organizationRole,
    isOrgMember: true,
    membershipDisabled: false,
    bindings: [binding],
    customRolePermissions: new Map(),
  };
}

const arrivals = [
  ["a Lite Member", arrival({ organizationRole: "EXTERNAL", roleKey: "viewer" })],
  ["a full member", arrival({ organizationRole: "MEMBER", roleKey: "member" })],
] as const;

describe("given a directory arrival on no team", () => {
  describe.each(arrivals)("when %s is admitted", (_label, grants) => {
    /** @scenario "A directory arrival on no team waits for access and opens no project" */
    it("may view no project, at the organization or at a project", () => {
      for (const scope of [orgScope, projectScope]) {
        expect(engine.decide({ grants, permission: "project:view", scope }).allowed).toBe(false);
        expect(engine.decide({ grants, permission: "traces:view", scope }).allowed).toBe(false);
      }
    });

    /** @scenario "A directory arrival on no team waits for access and opens no project" */
    it("still reaches the organization itself", () => {
      const decision = engine.decide({ grants, permission: "organization:view", scope: orgScope });
      expect(decision.allowed).toBe(true);
    });
  });
});
