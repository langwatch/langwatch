import {
  ALL_PERMISSIONS,
  type AuthzPermission,
  isOrgScopedPermission,
} from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import type { AuthzScopeRef, CollectedBinding, CollectedGrants, ResourceGrant } from "../authz.ts";
import { AuthzEngine } from "../engine.ts";
import {
  type ApiKeyOrigin,
  PERSONAL_PROJECT_VIEWER_PERMISSIONS,
  type PersonalProject,
} from "../personal-project.ts";

const ORG = "org-1";
const TEAM = "team-olive";
const PROJECT = "project-olive";
const OLIVE = "olive";
/** Overseer access is off, which is the default. */
const OLIVES: PersonalProject = { ownerUserId: OLIVE, isOpen: false };
const OVERSEEN: PersonalProject = { ...OLIVES, isOpen: true };

const IN_PROJECT = { projectId: PROJECT, teamId: TEAM, organizationId: ORG } as const;
const project = {
  type: "project",
  id: PROJECT,
  teamId: TEAM,
  organizationId: ORG,
} as const satisfies AuthzScopeRef;
const team = { type: "team", id: TEAM, organizationId: ORG } as const satisfies AuthzScopeRef;
const trace = {
  type: "resource",
  kind: "trace",
  id: "trace-1",
  ...IN_PROJECT,
} as const satisfies AuthzScopeRef;

const KEPT_IN_THE_WORKSPACE = [
  "team:view",
  "team:manage",
  "auditLog:view",
  "virtualKeys:view",
  "virtualKeys:viewOtherPersonal",
  "virtualKeys:rotate",
  "virtualKeys:delete",
  "virtualKeys:update",
  "gatewayBudgets:view",
  "gatewayBudgets:create",
  "gatewayBudgets:update",
  "gatewayBudgets:delete",
  "gatewayBudgets:manage",
  "gatewayUsage:view",
  "traces:create",
  "traces:delete",
] as const satisfies readonly AuthzPermission[];
/** Everything but the one permission that makes its holder an organization admin. */
const ALL_BUT_ADMIN = ALL_PERMISSIONS.filter((permission) => permission !== "organization:manage");

const ROLES = new Map<string, readonly string[]>([
  ["everything", ALL_BUT_ADMIN],
  ["editor", ALL_BUT_ADMIN.filter((permission) => permission !== "personalProjects:view")],
  ["analyst", ["analytics:view", "traces:view", "project:view"]],
  ["manager", ["organization:manage", "traces:view"]],
  ["runner", ["project:manage", "gatewayBudgets:manage", "virtualKeys:view", "traces:create"]],
]);

const organizationWide = (
  roleKey: CollectedBinding["roleKey"],
  overrides: Partial<CollectedBinding> = {},
): CollectedBinding => ({ roleKey, scopeType: "ORGANIZATION", scopeId: ORG, ...overrides });
const onTeam: CollectedBinding = { roleKey: "admin", scopeType: "TEAM", scopeId: TEAM };
const onProject: CollectedBinding = { roleKey: "viewer", scopeType: "PROJECT", scopeId: PROJECT };

const person = (
  bindings: CollectedBinding[],
  organizationRole: CollectedGrants["organizationRole"] = "MEMBER",
  id = "someone",
): CollectedGrants => ({
  principal: { type: "user", id },
  organizationId: ORG,
  organizationRole,
  isOrgMember: true,
  membershipDisabled: false,
  bindings,
  customRolePermissions: ROLES,
});
const analyst = person([organizationWide("custom:analyst")]);
const key: CollectedGrants = {
  ...person([organizationWide("admin")], null),
  principal: { type: "apiKey", id: "key-1" },
  isOrgMember: false,
};

const olive = (bindings: CollectedBinding[]) => person(bindings, "MEMBER", OLIVE);

const engine = new AuthzEngine();
const decide = ({
  grants,
  scope,
  permission = "traces:view",
  personalProject = OLIVES,
  resourceGrants = [],
}: {
  grants: CollectedGrants;
  scope: AuthzScopeRef;
  permission?: AuthzPermission;
  personalProject?: PersonalProject | null;
  resourceGrants?: readonly ResourceGrant[];
}) =>
  engine.decideWithCeiling({
    keyGrants: grants,
    ownerGrants: null,
    scope,
    permission,
    personalProject,
    resourceGrants,
  });
const allows = (asked: Parameters<typeof decide>[0]) => decide(asked).allowed;

describe("given a scope in Olive's personal workspace", () => {
  describe.each([
    ["project", project],
    ["team", team],
    ["resource", trace],
  ])("when a %s is asked about", (_tier, scope) => {
    /** @scenario "An organization-wide role stops at a personal workspace" */
    it.each([
      ["directly", {}],
      ["through a group", { viaGroupId: "group-1" }],
    ])("refuses a role a non-admin holds organization-wide %s", (_how, overrides) => {
      const grants = person([organizationWide("custom:analyst", overrides)]);

      expect(decide({ grants, scope })).toMatchObject({
        allowed: false,
        denialReason: "personal-project-private",
      });
      expect(allows({ grants, scope, personalProject: OVERSEEN })).toBe(false);
    });

    /** @scenario "A scope that leaves out whether it is personal is never taken as shared" */
    it("refuses the role where nobody is on record as the owner", () => {
      const personalProject = { ...OLIVES, ownerUserId: null };
      expect(allows({ grants: analyst, scope, personalProject })).toBe(false);
    });

    /** @scenario "An organization admin's grants reach a personal workspace" */
    it.each([
      ["the Admin role", person([organizationWide("custom:analyst")], "ADMIN")],
      ["organization:manage directly", person([organizationWide("custom:manager")])],
      [
        "organization:manage through a group",
        person([organizationWide("admin", { viaGroupId: "group-1" })]),
      ],
    ])("allows someone with %s only with overseer access on", (_who, grants) => {
      expect(allows({ grants, scope })).toBe(false);
      expect(allows({ grants, scope, personalProject: OVERSEEN })).toBe(true);
    });

    /** @scenario "A grant on a personal workspace itself keeps its reach" */
    it("refuses someone else a grant on the team, with overseer access on or off", () => {
      expect(allows({ grants: person([onTeam]), scope })).toBe(false);
      expect(allows({ grants: person([onTeam]), scope, personalProject: OVERSEEN })).toBe(false);
    });

    /** @scenario "Every grant an owner holds counts in their own personal workspace" */
    it.each([
      ["on the team", onTeam],
      ["on the whole organization", organizationWide("custom:analyst")],
    ])("allows the owner a grant %s, whatever overseer access says", (_where, binding) => {
      for (const personalProject of [OLIVES, OVERSEEN]) {
        expect(allows({ grants: olive([binding]), scope, personalProject })).toBe(true);
      }
    });
  });

  /** @scenario "A grant on a personal workspace itself keeps its reach" */
  it("allows a grant on the project where the owner is not clear", () => {
    for (const state of [OLIVES, OVERSEEN]) {
      const personalProject = { ...state, ownerUserId: null };
      expect(allows({ grants: person([onProject]), scope: project, personalProject })).toBe(true);
    }
    expect(allows({ grants: person([onProject]), scope: project })).toBe(false);
  });

  it("allows a trace its owner shared", () => {
    const shared: ResourceGrant = {
      kind: "trace",
      id: trace.id,
      projectId: PROJECT,
      permission: "traces:view",
      audience: { kind: "organization", id: ORG },
    };

    expect(decide({ grants: analyst, scope: trace, resourceGrants: [shared] })).toMatchObject({
      allowed: true,
      via: "resource-grant",
    });
  });

  /** @scenario "An API key reaches a personal workspace only as far as its user does" */
  it.each<[string, string | null, CollectedGrants | null, off: boolean, on: boolean]>([
    ["no user", null, null, false, false],
    ["an admin", "adam", person([organizationWide("admin")], "ADMIN", "adam"), false, true],
    ["the owner", OLIVE, olive([onTeam]), true, true],
    ["the owner, whose own role is organization-wide", OLIVE, olive(analyst.bindings), true, true],
    ["a member whose own role is organization-wide", "someone", analyst, false, false],
  ])("decides an organization-wide key of %s", (_whose, userId, ownerGrants, off, on) => {
    const keyOrigin: ApiKeyOrigin = {
      userId,
      createdByUserId: userId,
      lineageApiKeyId: null,
      isSystemManaged: false,
    };
    const allowed = (personalProject: PersonalProject) =>
      engine.decideWithCeiling({
        keyGrants: key,
        ownerGrants,
        keyOrigin,
        permission: "traces:view",
        scope: project,
        personalProject,
      }).allowed;

    expect(allowed(OLIVES)).toBe(off);
    expect(allowed(OVERSEEN)).toBe(on);
  });

  /** @scenario "An organization-wide role keeps budgets and keys in a personal workspace" */
  it("keeps budgets, keys and sending, and neither the settings nor a read", () => {
    const runner = person([organizationWide("custom:runner")]);
    const held = (permission: AuthzPermission) =>
      allows({ grants: runner, scope: project, permission });

    expect(held("gatewayBudgets:update")).toBe(true);
    expect(held("virtualKeys:view")).toBe(true);
    expect(held("traces:create")).toBe(true);
    expect(held("project:view")).toBe(false);
    expect(held("project:update")).toBe(false);
    expect(held("project:manage")).toBe(false);
    expect(held("project:delete")).toBe(false);
  });

  /** @scenario "An organization-wide role keeps budgets and keys in a personal workspace" */
  /** @scenario "A permission only the organization confers is kept in a personal workspace" */
  it("keeps those and every permission only the organization confers, and no other", () => {
    const grants = person([organizationWide("custom:everything")]);
    const kept = ALL_PERMISSIONS.filter((permission) =>
      allows({ grants, scope: project, permission }),
    );

    expect(kept.toSorted()).toEqual(
      [...KEPT_IN_THE_WORKSPACE, ...ALL_BUT_ADMIN.filter(isOrgScopedPermission)].toSorted(),
    );
  });
});

describe("given overseer access is on", () => {
  const admin = person([organizationWide("admin")], "ADMIN");
  const OTHERS: [who: string, grants: CollectedGrants][] = [
    ["an organization-wide custom role", person([organizationWide("custom:editor")])],
    [
      "that role through a group",
      person([organizationWide("custom:editor", { viaGroupId: "group-1" })]),
    ],
    ["that role on a Lite seat", person([organizationWide("custom:editor")], "EXTERNAL")],
    ["a built-in role on the whole organization", person([organizationWide("viewer")])],
    ["a grant on the team", person([onTeam])],
    ["a grant on the project", person([onProject])],
    ["no grant", person([])],
    ["a key with no user", key],
  ];
  const heldBy = (grants: CollectedGrants, personalProject: PersonalProject | null) =>
    ALL_PERMISSIONS.filter((permission) =>
      allows({ grants, scope: project, permission, personalProject }),
    );

  /** @scenario "With overseer access on, only an overseer is let in besides the owner, to look" */
  it.each(OTHERS)(
    "answers %s as with overseer access off, for every permission",
    (_who, grants) => {
      for (const ownerUserId of [OLIVE, null]) {
        expect(heldBy(grants, { ...OVERSEEN, ownerUserId })).toEqual(
          heldBy(grants, { ...OLIVES, ownerUserId }),
        );
      }
    },
  );

  /** @scenario "With overseer access on, only an overseer is let in besides the owner, to look" */
  it("adds the views to what an admin holds, and nothing that changes the project", () => {
    const whileOff = new Set(heldBy(admin, OLIVES));
    const added = heldBy(admin, OVERSEEN).filter((permission) => !whileOff.has(permission));

    expect(new Set(added)).toEqual(PERSONAL_PROJECT_VIEWER_PERMISSIONS);
  });

  /** @scenario "With overseer access on, only an overseer is let in besides the owner, to look" */
  it("leaves the owner all her grants give in a shared project", () => {
    expect(heldBy(olive([onTeam]), OVERSEEN)).toEqual(heldBy(olive([onTeam]), null));
  });
});
