/**
 * An open stream asks its question again: decided as ever, and never recorded as a new look.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 * @vitest-environment node
 */
import { describe, expect, it, vi } from "vitest";

import { StubAuthzListingRepository } from "../../repositories/__tests__/support/authz-listing.stub.ts";
import { StubAuthzManagedGrantRepository } from "../../repositories/__tests__/support/authz-managed-grant.stub.ts";
import { makeReader } from "../../repositories/__tests__/support/authz-read.stub.ts";
import { MemoryAuthzOrganizationPolicyRepository } from "../../repositories/memory/memory.authz-organization-policy.repository.ts";
import { AuthzService } from "../authz.service.ts";

const ORG = "org-1";
const OLIVES = "project-olive";

/** Adam is an admin, and Olive's project is hers. */
function acme() {
  const looks: string[] = [];
  const switches = { isOpen: true };
  const authz = AuthzService.create({
    policies: MemoryAuthzOrganizationPolicyRepository.create(),
    isOnEngine: async () => true,
    repository: makeReader({
      findOrganizationMembership: vi.fn().mockResolvedValue({ role: "ADMIN", disabled: false }),
      findUserBindings: vi
        .fn()
        .mockResolvedValue([
          { roleKey: "admin", scopeType: "ORGANIZATION", scopeId: ORG, viaGroupId: null },
        ]),
      findProjectLineage: vi.fn().mockResolvedValue({
        teamId: "team-olive",
        organizationId: ORG,
        isPersonal: true,
        ownerUserId: "olive",
      }),
    }),
    listing: new StubAuthzListingRepository(),
    bindings: new StubAuthzManagedGrantRepository(),
    findPersonalProjectSwitches: async () => switches,
    personalProjectLooks: {
      record: async () => undefined,
      recordDecision: async ({ decision }) => {
        if (decision.personalProjectLook) looks.push(decision.personalProjectLook.because);
      },
    },
  });
  const ask = (recheck?: boolean) =>
    Promise.all([
      authz.getDecision({
        userId: "adam",
        permission: "traces:view",
        scope: { tier: "project", id: OLIVES },
        recheck,
      }),
      authz.getProjectAnyDecision({
        userId: "adam",
        permissions: ["traces:view"],
        projectId: OLIVES,
        recheck,
      }),
    ]).then((decisions) => decisions.map(({ permitted }) => permitted));

  /** The same question from a caller that shows nothing, or records its own look. */
  const askUnrecorded = () =>
    Promise.all([
      authz.hasPermission({
        userId: "adam",
        permission: "traces:view",
        projectId: OLIVES,
        recordsLook: false,
      }),
      authz.can({
        principal: { type: "user", id: "adam" },
        permission: "traces:view",
        scope: { type: "project", id: OLIVES, teamId: "team-olive", organizationId: ORG },
        recordsLook: false,
      }),
    ]);

  return { ask, askUnrecorded, looks, switches };
}

describe("given an admin looking inside a personal project", () => {
  /** @scenario "PP61c Staying on a page is not a new look" */
  it("records the look that opened the stream and none for asking again", async () => {
    const { ask, looks } = acme();

    expect(await ask()).toEqual([true, true]);
    expect(looks).toHaveLength(2);

    expect(await ask(true)).toEqual([true, true]);
    expect(looks).toHaveLength(2);
  });

  /** @scenario "PP18b What is not a look writes no row" */
  it("answers as ever and records nothing where the caller says it is no look", async () => {
    const { askUnrecorded, looks } = acme();

    expect(await askUnrecorded()).toEqual([true, true]);
    expect(looks).toEqual([]);
  });

  /** @scenario "PP61 A live stream ends soon after its reader may no longer look" */
  it("is refused when asking again, once overseer access is off", async () => {
    const { ask, switches } = acme();
    expect(await ask(true)).toEqual([true, true]);

    switches.isOpen = false;

    expect(await ask(true)).toEqual([false, false]);
  });
});
