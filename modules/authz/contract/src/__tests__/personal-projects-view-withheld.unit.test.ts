/**
 * Who holds the right to look inside personal projects: one kind of person, and nobody by
 * accident. Every row is asked of the engine, which every door asks.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import {
  ALL_PERMISSIONS,
  type AuthzPermission,
  PERSONAL_PROJECTS_VIEW_PERMISSION as RIGHT,
} from "@langwatch/authorization";
import { afterAll, describe, expect, it } from "vitest";

import type { AuthzScopeRef, CollectedBinding, CollectedGrants } from "../authz.ts";
import { AuthzEngine } from "../engine.ts";
import { type BuiltinRoleKey, builtinRolePermissions, permissionsConferred } from "../roles.ts";

const ORG = "org-1";
const TEAM = "team-1";
const PROJECT = "project-1";
const ORGANIZATION: AuthzScopeRef = { type: "organization", id: ORG };
const SCOPES: readonly AuthzScopeRef[] = [
  ORGANIZATION,
  { type: "team", id: TEAM, organizationId: ORG },
  { type: "project", id: PROJECT, teamId: TEAM, organizationId: ORG },
];
const AT = {
  organization: { scopeType: "ORGANIZATION", scopeId: ORG },
  team: { scopeType: "TEAM", scopeId: TEAM },
  project: { scopeType: "PROJECT", scopeId: PROJECT },
} as const;
type Tier = keyof typeof AT;

/** A record, so a built-in role added later is a type error here until it has its row. */
const BUILTIN_ROLES: Record<BuiltinRoleKey, true> = {
  admin: true,
  member: true,
  viewer: true,
  "lite-member": true,
  "demo-viewer": true,
  "org-admin": true,
  "org-member": true,
  "platform-operator": true,
  billing: true,
  "project-reader": true,
};
const EVERYTHING_ELSE: readonly AuthzPermission[] = ALL_PERMISSIONS.filter(
  (permission) => permission !== RIGHT,
);

const ROLES = new Map<string, readonly string[]>([
  ["right", [RIGHT]],
  ["managesIt", [...EVERYTHING_ELSE, "personalProjects:manage"]],
  ["storedBefore", [...EVERYTHING_ELSE]],
  ["renamed", [...EVERYTHING_ELSE]],
  [
    "everyOtherResourceSetToFull",
    [...new Set(EVERYTHING_ELSE.map((permission) => `${permission.split(":")[0]}:manage`))],
  ],
]);

type Held = Omit<CollectedBinding, "roleKey"> & { roleKey: string };
const holds = (roleKey: string, tier: Tier = "organization", rest: Partial<Held> = {}): Held => ({
  roleKey,
  ...AT[tier],
  viaGroupId: null,
  ...rest,
});

function grantsOf({
  held,
  seat = "MEMBER",
  key = false,
}: {
  held: readonly Held[];
  seat?: CollectedGrants["organizationRole"];
  key?: boolean;
}): CollectedGrants {
  return {
    principal: key ? { type: "apiKey", id: "key-1" } : { type: "user", id: "someone" },
    organizationId: ORG,
    organizationRole: key ? null : seat,
    isOrgMember: !key,
    membershipDisabled: false,
    // A stored role key may be any string, so the built-in ones no binding uses are tried too.
    bindings: held as CollectedBinding[],
    customRolePermissions: ROLES,
  };
}

const person = (held: readonly Held[], seat?: CollectedGrants["organizationRole"]) =>
  grantsOf({ held, ...(seat ? { seat } : {}) });
const key = (held: readonly Held[]) => grantsOf({ held, key: true });

const TIERS: readonly Tier[] = ["organization", "team", "project"];
const BUILTIN_ROWS = Object.keys(BUILTIN_ROLES).flatMap((role) =>
  TIERS.map((tier): [string, CollectedGrants] => [
    `the built-in role ${role} at the ${tier}`,
    person([holds(role, tier)]),
  ]),
);

/** Whoever holds a right here by any path but one: no to every row. */
const NOBODY: [who: string, grants: CollectedGrants][] = [
  ...BUILTIN_ROWS,
  ["the Admin seat with an organization Admin grant", person([holds("admin")], "ADMIN")],
  ["the Admin seat with no grant", person([], "ADMIN")],
  ["a role with every other permission and its manage", person([holds("custom:managesIt")])],
  ["a role stored before the right existed", person([holds("custom:storedBefore")])],
  ["that role, renamed", person([holds("custom:renamed")])],
  ["every other resource set to full", person([holds("custom:everyOtherResourceSetToFull")])],
  [
    "the right through a group",
    person([holds("custom:right", "organization", { viaGroupId: "g" })]),
  ],
  ["the right on a team", person([holds("custom:right", "team")])],
  ["the right on a project", person([holds("custom:right", "project")])],
  [
    "the right on a grant with a condition",
    person([holds("custom:right", "organization", { conditioned: true })]),
  ],
  ["the right on a Lite seat", person([holds("custom:right")], "EXTERNAL")],
  ["the right on a Developer seat", person([holds("custom:right")], "DEVELOPER")],
  ["a key with every permission", key([holds("admin")])],
  ["a key restricted to a role with everything else", key([holds("custom:storedBefore")])],
  ["a key bound to a role that holds the right", key([holds("custom:right")])],
];

const engine = new AuthzEngine();
const holdsRight = (grants: CollectedGrants) =>
  SCOPES.some((scope) => engine.decide({ grants, permission: RIGHT, scope }).allowed);

describe("the right to look inside personal projects", () => {
  const lines: string[] = [];
  afterAll(() => {
    process.stdout.write(`\n--- who holds ${RIGHT} ---\n${lines.join("\n")}\n---\n`);
  });

  /** @scenario "PP26 Nobody holds the right by accident" */
  it.each(NOBODY)("is not held by %s", (who, grants) => {
    const held = holdsRight(grants);
    lines.push(`${who} | ${held ? "yes" : "no"}`);

    expect(held).toBe(false);
  });

  /** @scenario "PP26 Nobody holds the right by accident" */
  it("is held by a full-seat person given a custom role with it, organization-wide", () => {
    const held = holdsRight(person([holds("custom:right")]));
    lines.push(`a full-seat person given it directly | ${held ? "yes" : "no"}`);

    expect(held).toBe(true);
  });

  /** @scenario "PP26 Nobody holds the right by accident" */
  it("is in no built-in role's own list", () => {
    const roles = Object.keys(BUILTIN_ROLES) as BuiltinRoleKey[];
    expect(roles.filter((role) => builtinRolePermissions(role).has(RIGHT))).toEqual([]);
  });

  it("is conferred on a key of its holder by nothing: the user's own right is asked instead", () => {
    const decision = engine.decideWithCeiling({
      keyGrants: key([holds("admin"), holds("custom:right")]),
      ownerGrants: person([holds("admin"), holds("custom:right")], "ADMIN"),
      keyOrigin: {
        userId: "someone",
        createdByUserId: "someone",
        lineageApiKeyId: null,
        isSystemManaged: false,
      },
      permission: RIGHT,
      scope: ORGANIZATION,
      personalProject: null,
    });

    expect(decision.allowed).toBe(false);
  });
});

describe("what the Admin role confers on the organization", () => {
  const conferred = permissionsConferred({
    role: "ADMIN",
    scopeType: "ORGANIZATION",
    customPermissions: [],
  });

  /** @scenario "PP26b An admin can still make an admin" */
  it("is all held by an admin, who can so make another", () => {
    const admin = person([holds("admin")], "ADMIN");
    const missing = conferred.filter(
      (permission) => !engine.decide({ grants: admin, permission, scope: ORGANIZATION }).allowed,
    );

    expect(missing).toEqual([]);
    expect(conferred).toContain("organization:manage");
    expect(conferred).not.toContain(RIGHT);
  });

  it("leaves the right in what a custom role with it confers", () => {
    expect(
      permissionsConferred({
        role: "CUSTOM",
        scopeType: "ORGANIZATION",
        customPermissions: [RIGHT],
      }),
    ).toEqual([RIGHT]);
  });
});
