/**
 * The personal project rule, asked of the engine alone: who is let in, by which case, and what
 * the decision says about it.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { ALL_PERMISSIONS } from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import type { AuthzScopeRef, CollectedBinding, CollectedGrants, ResourceGrant } from "../authz.ts";
import { AuthzEngine } from "../engine.ts";
import {
  askerCountsAsAdmin,
  isKeptOnPersonalProject,
  PERSONAL_PROJECT_KEPT_PERMISSIONS,
  PERSONAL_PROJECT_VIEWER_PERMISSIONS,
  type PersonalProjectAccess,
  personalProjectAccess,
  type PersonalProjectSwitches,
} from "../personal-project.ts";
import {
  ADA,
  ada,
  ADAM,
  adam,
  type Asker,
  ASKERS,
  keyGrants,
  LOOKS,
  madeBy,
  MIA,
  mia,
  OFF,
  OLIVE,
  olive,
  ON,
  onProject,
  onTeam,
  ORG,
  orgWide,
  person,
  PROJECT,
  projectScope,
  STATES,
  teamScope,
  traceScope,
  vera,
} from "./personal-project-askers.fixture.ts";

const engine = new AuthzEngine();

const ask = ({
  asker,
  switches,
  ownerUserId = OLIVE,
  permission = "traces:view",
  scope = projectScope,
  resourceGrants,
}: {
  asker: Asker;
  switches: PersonalProjectSwitches;
  ownerUserId?: string | null;
  permission?: string;
  scope?: AuthzScopeRef;
  resourceGrants?: readonly ResourceGrant[];
}) =>
  engine.decideWithCeiling({
    keyGrants: asker.keyGrants,
    ownerGrants: asker.ownerGrants ?? null,
    keyOrigin: asker.keyOrigin ?? null,
    permission,
    scope,
    personalProject: { ownerUserId, ...switches },
    ...(resourceGrants ? { resourceGrants } : {}),
  });

const VIEWERS: [string, Asker][] = [
  ["a member with the right", { keyGrants: vera }],
  ["an admin with the right", { keyGrants: ada }],
];

describe("the personal project rule", () => {
  describe.each(STATES.map(([state, switches], index) => ({ state, switches, index })))(
    "when overseer access is $state",
    ({ switches, index }) => {
      /** @scenario "PP14 Who is let in, by state" */
      /** @scenario "PP27c A key uses the right only when its user made it" */
      /** @scenario "PP03c A key made through another key is the owner's only when both are" */
      it.each(ASKERS)("answers %s, and says why", (_who, asker, olives) => {
        const way = olives.charAt(index);
        const because = LOOKS[way];
        const decision = ask({ asker, switches });

        expect(decision.allowed).toBe(way !== "-");
        expect(decision.personalProjectLook).toEqual(
          because === undefined ? undefined : { ownerUserId: OLIVE, because },
        );
      });

      /** @scenario "PP01b A project whose owner is not clear opens only by a grant on it" */
      it.each(ASKERS)(
        "answers %s where the owner is not clear",
        (_who, asker, _olives, notClear) => {
          const way = notClear.charAt(index);
          const because = LOOKS[way];
          const decision = ask({ asker, switches, ownerUserId: null });

          expect(decision.allowed).toBe(way !== "-");
          expect(decision.personalProjectLook).toEqual(
            because === undefined ? undefined : { ownerUserId: null, because },
          );
        },
      );
    },
  );

  describe("when a grant on the project carries only some permissions", () => {
    const pip = person(MIA, { bindings: [{ ...onProject, roleKey: "viewer" }] });

    /** @scenario "PP01b A project whose owner is not clear opens only by a grant on it" */
    it.each([
      ["on", ON],
      ["off, the owner not clear", OFF],
    ])("answers for those and no others, %s", (_state, switches) => {
      const allowed = (permission: string) =>
        ask({ asker: { keyGrants: pip }, switches, permission, ownerUserId: null }).allowed;

      expect(allowed("prompts:view")).toBe(true);
      expect(allowed("prompts:manage")).toBe(false);
    });
  });

  describe("when a kept permission is asked", () => {
    it.each([...PERSONAL_PROJECT_KEPT_PERMISSIONS])(
      "leaves %s to the grants alone, and calls it no look",
      (permission) => {
        const decision = ask({ asker: { keyGrants: adam }, switches: OFF, permission });
        expect(decision.allowed).toBe(true);
        expect(decision.personalProjectLook).toBeUndefined();
      },
    );

    it("grants nothing the asker does not hold", () => {
      const decision = ask({
        asker: { keyGrants: mia },
        switches: OFF,
        permission: "team:manage",
      });
      expect(decision).toMatchObject({ allowed: false, denialReason: "no-grant" });
    });

    /** @scenario "PP57b An overseer changes no setting of a personal project" */
    it.each([
      "project:view",
      "project:update",
      "project:manage",
      "project:delete",
      "virtualKeys:create",
      "virtualKeys:manage",
    ])("does not keep %s", (permission) => {
      for (const [, switches] of STATES) {
        const isLook = switches.isOpen && PERSONAL_PROJECT_VIEWER_PERMISSIONS.has(permission);
        expect(ask({ asker: { keyGrants: adam }, switches, permission }).allowed).toBe(isLook);
      }
    });
  });

  describe("when an overseer asks for more than a look", () => {
    const LOOKS_OR_KEPT = ALL_PERMISSIONS.filter(
      (permission) =>
        PERSONAL_PROJECT_VIEWER_PERMISSIONS.has(permission) || isKeptOnPersonalProject(permission),
    );

    it.each<[string, Asker]>([
      ["an admin", { keyGrants: adam }],
      ["an admin with the right", { keyGrants: ada }],
      [
        "an admin's own key",
        {
          keyGrants: keyGrants(),
          ownerGrants: adam,
          keyOrigin: madeBy({ userId: ADAM, createdByUserId: ADAM }),
        },
      ],
    ])("lets %s look, and change no setting and nothing inside", (_who, asker) => {
      for (const ownerUserId of [OLIVE, null]) {
        const allowed = ALL_PERMISSIONS.filter(
          (permission) => ask({ asker, switches: ON, permission, ownerUserId }).allowed,
        );
        expect(allowed.filter((permission) => !LOOKS_OR_KEPT.includes(permission))).toEqual([]);
        expect(allowed).toEqual(expect.arrayContaining([...PERSONAL_PROJECT_VIEWER_PERMISSIONS]));
        expect(allowed).toContain("team:manage");
        expect(allowed).not.toContain("project:update");
        expect(allowed).not.toContain("project:manage");
      }
    });

    it("says to an admin that the project is private", () => {
      const asked = { asker: { keyGrants: adam }, switches: ON, permission: "prompts:manage" };
      expect(ask(asked)).toMatchObject({
        allowed: false,
        denialReason: "personal-project-private",
      });
    });

    it("lets the owner do what her grants allow, on or off", () => {
      for (const [, switches] of STATES) {
        const asked = { asker: { keyGrants: olive }, switches };
        expect(ask({ ...asked, permission: "prompts:manage" }).allowed).toBe(true);
        expect(ask({ ...asked, permission: "project:manage" }).allowed).toBe(true);
        expect(ask({ ...asked, permission: "triggers:manage" }).allowed).toBe(true);
      }
    });
  });

  describe("when the right answers", () => {
    /** @scenario "PP27 The right answers eleven view permissions" */
    it.each(VIEWERS)("lets %s look at eleven things, by the right itself", (_who, asker) => {
      const looks = ALL_PERMISSIONS.filter(
        (permission) => ask({ asker, switches: ON, permission }).via === "personal-project-right",
      );

      expect(looks.toSorted()).toEqual([
        "analytics:view",
        "annotations:view",
        "cost:view",
        "datasets:view",
        "evaluations:view",
        "experiments:view",
        "project:view",
        "prompts:view",
        "scenarios:view",
        "traces:view",
        "workflows:view",
      ]);
      expect(new Set(looks)).toEqual(PERSONAL_PROJECT_VIEWER_PERMISSIONS);
    });

    /** @scenario "PP27 The right answers eleven view permissions" */
    it("lets a member with it do nothing else inside", () => {
      for (const permission of [
        "secrets:view",
        "triggers:view",
        "langy:view",
        "agentCache:view",
        "playground:view",
        "traces:share",
        "traces:update",
        "prompts:update",
        "prompts:manage",
        "triggers:manage",
        "secrets:manage",
        "annotations:create",
        "project:delete",
      ]) {
        expect({
          permission,
          allowed: ask({ asker: { keyGrants: vera }, switches: ON, permission }).allowed,
        }).toEqual({ permission, allowed: false });
      }
    });

    it("names the grant that carries the right", () => {
      expect(ask({ asker: { keyGrants: vera }, switches: ON })).toMatchObject({
        via: "personal-project-right",
        matchedBinding: { roleKey: "custom:looker" },
      });
    });

    /** @scenario "PP27 The right answers eleven view permissions" */
    it("opens no shared project", () => {
      const decision = engine.decideWithCeiling({
        keyGrants: vera,
        ownerGrants: null,
        permission: "traces:view",
        scope: projectScope,
        personalProject: null,
      });
      expect(decision).toMatchObject({ allowed: false, denialReason: "no-grant" });
    });

    it("explains itself without listing grants", () => {
      const decision = ask({ asker: { keyGrants: vera }, switches: ON });
      expect(engine.explain({ decision, grants: vera })).toEqual([
        `GRANTED traces:view @ project ${PROJECT}`,
        "granted: the right to look inside personal projects, with overseer access on",
      ]);
    });
  });

  describe("when the team or a trace is asked about instead of the project", () => {
    it.each([
      ["team", teamScope],
      ["trace", traceScope],
    ])("answers for the %s as for the project", (_tier, scope) => {
      const allowed = (grants: CollectedGrants, switches: PersonalProjectSwitches) =>
        ask({ asker: { keyGrants: grants }, switches, scope }).allowed;

      expect(allowed(adam, OFF)).toBe(false);
      expect(allowed(olive, OFF)).toBe(true);
      expect(allowed(vera, OFF)).toBe(false);
      expect(allowed(vera, ON)).toBe(true);
    });

    it("still answers the owner's share link, which is no look", () => {
      const shared: ResourceGrant = {
        kind: "trace",
        id: "trace-1",
        projectId: PROJECT,
        permission: "traces:view",
        audience: { kind: "anyone" },
      };
      const decision = ask({
        asker: { keyGrants: mia },
        switches: OFF,
        scope: traceScope,
        resourceGrants: [shared],
      });
      expect(decision).toMatchObject({ allowed: true, via: "resource-grant" });
      expect(decision.personalProjectLook).toBeUndefined();
    });
  });

  describe("when it refuses", () => {
    /** @scenario "PP01c A grant on someone's personal project lets nobody inside" */
    it.each([
      ["an organization-wide role", mia],
      ["a grant on the team", person(MIA, { bindings: [onTeam] })],
      ["a grant on the project", person(MIA, { bindings: [onProject] })],
    ])("says the project is private to someone with %s, on or off", (_what, grants) => {
      for (const [, switches] of STATES) {
        expect(ask({ asker: { keyGrants: grants }, switches })).toMatchObject({
          allowed: false,
          denialReason: "personal-project-private",
        });
      }
    });

    it("says so to an admin where the owner is not clear", () => {
      expect(ask({ asker: { keyGrants: adam }, switches: OFF, ownerUserId: null })).toMatchObject({
        allowed: false,
        denialReason: "personal-project-private",
      });
    });

    it("does not name the project personal to someone with no grant there", () => {
      for (const [, switches] of STATES) {
        const decision = ask({ asker: { keyGrants: person("user-kim") }, switches });
        expect(decision).toMatchObject({ allowed: false, denialReason: "no-grant" });
      }
    });
  });

  it("does not touch a shared project", () => {
    const decision = engine.decideWithCeiling({
      keyGrants: mia,
      ownerGrants: null,
      permission: "traces:view",
      scope: projectScope,
      personalProject: null,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.personalProjectLook).toBeUndefined();
  });
});

describe("personalProjectAccess()", () => {
  const accessOf = ({
    asker: { keyGrants: grants, ownerGrants, keyOrigin },
    switches = ON,
    ...rest
  }: {
    asker: Asker;
    switches?: PersonalProjectSwitches;
    permission?: string;
  }) =>
    personalProjectAccess({
      personalProject: { ownerUserId: OLIVE, ...switches },
      scope: projectScope,
      asker: { grants, ownerGrants: ownerGrants ?? null, keyOrigin: keyOrigin ?? null },
      ...rest,
    });
  const adasKey = (bindings: CollectedBinding[]): Asker => ({
    keyGrants: keyGrants(bindings),
    ownerGrants: ada,
    keyOrigin: madeBy({ userId: ADA, createdByUserId: ADA }),
  });

  describe("when no permission is named", () => {
    it.each<[string, Asker, PersonalProjectAccess]>([
      ["a person on holding the right", { keyGrants: vera }, "right"],
      ["a person without it", { keyGrants: mia }, "closed"],
      ["a key that carries every view the right answers", adasKey([orgWide("admin")]), "right"],
      ["a key that carries only some of them", adasKey([orgWide("custom:analyst")]), "closed"],
      [
        "a platform key with a grant on the project",
        { keyGrants: keyGrants([onProject]), keyOrigin: madeBy({ isSystemManaged: true }) },
        "own",
      ],
      [
        "a platform key with only an organization-wide grant",
        { keyGrants: keyGrants(), keyOrigin: madeBy({ isSystemManaged: true }) },
        "closed",
      ],
    ])("judges %s", (_who, asker, expected) => {
      expect(accessOf({ asker })).toBe(expected);
    });
  });

  it("judges a key on the one permission named", () => {
    const asker = adasKey([orgWide("custom:analyst")]);
    expect(accessOf({ asker, permission: "traces:view" })).toBe("right");
    expect(accessOf({ asker, permission: "datasets:view" })).toBe("closed");
  });
});

describe("askerCountsAsAdmin()", () => {
  /** @scenario "PP25 The engine has one meaning of admin" */
  it.each<[string, CollectedGrants, boolean]>([
    ["the Admin role with no binding", person(ADAM, { role: "ADMIN" }), true],
    [
      "organization:manage by a direct admin grant",
      person(MIA, { bindings: [orgWide("admin")] }),
      true,
    ],
    [
      "organization:manage by a custom role",
      person(MIA, { bindings: [orgWide("custom:manager")] }),
      true,
    ],
    [
      "organization:manage through a group",
      person(MIA, { bindings: [orgWide("custom:manager", { viaGroupId: "group-1" })] }),
      true,
    ],
    ["a plain member", person(MIA, { bindings: [orgWide("member")] }), false],
    ["an organization-wide custom role without it", mia, false],
    ["an admin grant on a team", olive, false],
    [
      "a Lite Member in an admin group",
      person(MIA, { role: "EXTERNAL", bindings: [orgWide("admin", { viaGroupId: "group-1" })] }),
      false,
    ],
    [
      "a Developer in an admin group",
      person(MIA, { role: "DEVELOPER", bindings: [orgWide("admin", { viaGroupId: "group-1" })] }),
      false,
    ],
    [
      "a disabled admin",
      person(ADAM, {
        role: null,
        isOrgMember: false,
        membershipDisabled: true,
        bindings: [orgWide("admin")],
      }),
      false,
    ],
    [
      "a conditioned admin grant",
      person(MIA, { bindings: [orgWide("admin", { conditioned: true })] }),
      false,
    ],
  ])("answers %s as a check of organization:manage does", (_who, grants, expected) => {
    const checked = engine.decide({
      grants,
      permission: "organization:manage",
      scope: { type: "organization", id: ORG },
    });

    expect(askerCountsAsAdmin({ grants, ownerGrants: null, keyOrigin: null })).toBe(expected);
    expect(checked.allowed || grants.organizationRole === "ADMIN").toBe(expected);
  });
});
