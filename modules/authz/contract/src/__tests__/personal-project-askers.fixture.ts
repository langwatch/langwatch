/**
 * Who asks for what is inside Olive's personal project, and one table of the answers.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import type {
  AuthzScopeRef,
  CollectedBinding,
  CollectedGrants,
  PersonalProjectLook,
} from "../authz.ts";
import type { ApiKeyOrigin, PersonalProjectSwitches } from "../personal-project.ts";

export const ORG = "org-1";
const TEAM = "team-olive";
export const PROJECT = "project-olive";
export const OLIVE = "user-olive";
export const ADAM = "user-adam";
export const MIA = "user-mia";
export const ADA = "user-ada";

/** Overseer access off, which is the default, and on. */
export const OFF: PersonalProjectSwitches = { isSealed: false, isOpen: false };
export const ON: PersonalProjectSwitches = { isSealed: false, isOpen: true };
export const STATES: [state: string, switches: PersonalProjectSwitches][] = [
  ["off", OFF],
  ["on", ON],
];

export const projectScope: AuthzScopeRef = {
  type: "project",
  id: PROJECT,
  teamId: TEAM,
  organizationId: ORG,
};
export const teamScope: AuthzScopeRef = { type: "team", id: TEAM, organizationId: ORG };
export const traceScope: AuthzScopeRef = {
  type: "resource",
  kind: "trace",
  id: "trace-1",
  shareTokens: ["token-1"],
  projectId: PROJECT,
  teamId: TEAM,
  organizationId: ORG,
};

export const orgWide = (
  roleKey: CollectedBinding["roleKey"],
  overrides: Partial<CollectedBinding> = {},
): CollectedBinding => ({
  roleKey,
  scopeType: "ORGANIZATION",
  scopeId: ORG,
  viaGroupId: null,
  ...overrides,
});
export const onTeam: CollectedBinding = {
  roleKey: "admin",
  scopeType: "TEAM",
  scopeId: TEAM,
  viaGroupId: null,
};
export const onProject: CollectedBinding = {
  roleKey: "admin",
  scopeType: "PROJECT",
  scopeId: PROJECT,
  viaGroupId: null,
};

const ROLES = new Map<string, readonly string[]>([
  ["analyst", ["analytics:view", "traces:view", "project:view", "virtualKeys:manage"]],
  ["manager", ["organization:manage", "traces:view"]],
  ["exporter", ["traces:create"]],
  ["looker", ["personalProjects:view"]],
]);

export function person(
  id: string,
  {
    role = "MEMBER",
    bindings = [],
    ...rest
  }: { role?: CollectedGrants["organizationRole"] } & Partial<CollectedGrants> = {},
): CollectedGrants {
  return {
    principal: { type: "user", id },
    organizationId: ORG,
    organizationRole: role,
    isOrgMember: true,
    membershipDisabled: false,
    bindings,
    customRolePermissions: ROLES,
    ...rest,
  };
}

export const keyGrants = (bindings: CollectedBinding[] = [orgWide("admin")]): CollectedGrants => ({
  principal: { type: "apiKey", id: "key-1" },
  organizationId: ORG,
  organizationRole: null,
  isOrgMember: false,
  membershipDisabled: false,
  bindings,
  customRolePermissions: ROLES,
});

export const madeBy = (origin: Partial<ApiKeyOrigin>): ApiKeyOrigin => ({
  userId: null,
  createdByUserId: null,
  lineageApiKeyId: null,
  isSystemManaged: false,
  ...origin,
});

export const olive = person(OLIVE, { bindings: [onTeam] });
export const adam = person(ADAM, { role: "ADMIN", bindings: [orgWide("admin")] });
export const mia = person(MIA, { bindings: [orgWide("custom:analyst")] });
export const vera = person("user-vera", { bindings: [orgWide("custom:looker")] });
export const ada = person(ADA, {
  role: "ADMIN",
  bindings: [orgWide("admin"), orgWide("custom:looker")],
});

export type Asker = {
  keyGrants: CollectedGrants;
  ownerGrants?: CollectedGrants;
  keyOrigin?: ApiKeyOrigin;
};

type Letter = "o" | "r" | "a" | "d" | "g" | "-";
type Ways = `${Letter}${Letter}`;
/** What the look is put down to; being let in by grants alone, as for "g", is not recorded. */
export const LOOKS: Partial<Record<string, PersonalProjectLook["because"]>> = {
  o: "own",
  r: "right",
  a: "admin",
  d: "direct-grant",
};

const own = (userId: string, lineageApiKeyId: string | null = null): ApiKeyOrigin =>
  madeBy({ userId, createdByUserId: userId, lineageApiKeyId });
const byAdam = (userId: string) => madeBy({ userId, createdByUserId: ADAM });
/** A key its user made through "key-0", with what was read of every key above it. */
const through = (userId: string, ancestors?: ApiKeyOrigin["ancestors"]): ApiKeyOrigin => ({
  ...own(userId, "key-0"),
  ancestors,
});

/** Keys the owner made through another key, by what that other key is. */
const OLIVES_CHAINS: [who: string, keyOrigin: ApiKeyOrigin, ways: Ways][] = [
  ["made through her own key", through(OLIVE, [own(OLIVE)]), "oo"],
  ["made through her older key", through(OLIVE, [madeBy({ userId: OLIVE })]), "oo"],
  ["made through a key an admin made for her", through(OLIVE, [byAdam(OLIVE)]), "-a"],
  [
    "made two keys down from one an admin made for her",
    through(OLIVE, [own(OLIVE, "key-1"), byAdam(OLIVE)]),
    "-a",
  ],
  ["made through a key with no user", through(OLIVE, [madeBy({})]), "-a"],
  ["made through a key of somebody else", through(OLIVE, [own(ADAM)]), "-a"],
  ["whose chain cannot be followed", through(OLIVE), "-a"],
];

/** The same for someone with the right, whose keys must all name their maker. */
const ADAS_CHAINS: [who: string, keyOrigin: ApiKeyOrigin, ways: Ways][] = [
  ["made through her own key", through(ADA, [own(ADA)]), "-r"],
  ["made through a key another admin made for her", through(ADA, [byAdam(ADA)]), "-a"],
  [
    "made two keys down from one another admin made for her",
    through(ADA, [own(ADA, "key-1"), byAdam(ADA)]),
    "-a",
  ],
  ["made through a key with no maker recorded", through(ADA, [madeBy({ userId: ADA })]), "-a"],
  ["whose chain cannot be followed", through(ADA), "-a"],
];

/**
 * One letter per state, off and then on: own, right, admin, direct grant, let in by grants alone,
 * or refused. First where Olive is the owner, then where the owner is not clear.
 */
export const ASKERS: [who: string, asker: Asker, olives: Ways, notClear: Ways][] = [
  ["the owner", { keyGrants: olive }, "oo", "dg"],
  ["an admin by role", { keyGrants: adam }, "-a", "-a"],
  [
    "a member given organization:manage directly",
    { keyGrants: person("user-dina", { bindings: [orgWide("custom:manager")] }) },
    "-a",
    "-a",
  ],
  [
    "an admin through a group",
    { keyGrants: person("user-gwen", { bindings: [orgWide("admin", { viaGroupId: "group-1" })] }) },
    "-a",
    "-a",
  ],
  ["a member with an organization-wide role that can view", { keyGrants: mia }, "-g", "-g"],
  ["a member with the right alone", { keyGrants: vera }, "-r", "-r"],
  ["an admin with the right", { keyGrants: ada }, "-r", "-r"],
  [
    "a member with a grant on the project itself",
    { keyGrants: person(MIA, { bindings: [onProject] }) },
    "-g",
    "dg",
  ],
  [
    "a member with a grant on the project's team",
    { keyGrants: person(MIA, { bindings: [onTeam] }) },
    "-g",
    "dg",
  ],
  [
    "the owner's key, made by the owner",
    {
      keyGrants: keyGrants([onProject]),
      ownerGrants: olive,
      keyOrigin: madeBy({ userId: OLIVE, createdByUserId: OLIVE }),
    },
    "oo",
    "dg",
  ],
  ...OLIVES_CHAINS.map(([who, keyOrigin, ways]): [string, Asker, Ways, Ways] => [
    `the owner's key, ${who}`,
    { keyGrants: keyGrants([onProject]), ownerGrants: olive, keyOrigin },
    ways,
    "dg",
  ]),
  ...ADAS_CHAINS.map(([who, keyOrigin, ways]): [string, Asker, Ways, Ways] => [
    `the key of an admin with the right, ${who}`,
    { keyGrants: keyGrants(), ownerGrants: ada, keyOrigin },
    ways,
    ways,
  ]),
  [
    "the owner's older key, with no maker recorded",
    {
      keyGrants: keyGrants([onProject]),
      ownerGrants: olive,
      keyOrigin: madeBy({ userId: OLIVE }),
    },
    "oo",
    "dg",
  ],
  [
    "the owner's key, made by an admin",
    {
      keyGrants: keyGrants([onProject]),
      ownerGrants: olive,
      keyOrigin: madeBy({ userId: OLIVE, createdByUserId: ADAM }),
    },
    "-a",
    "dg",
  ],
  [
    "the owner's key, made through another key by nobody named",
    {
      keyGrants: keyGrants([onProject]),
      ownerGrants: olive,
      keyOrigin: madeBy({ userId: OLIVE, lineageApiKeyId: "key-0" }),
    },
    "-a",
    "dg",
  ],
  [
    "an admin's own key",
    {
      keyGrants: keyGrants(),
      ownerGrants: adam,
      keyOrigin: madeBy({ userId: ADAM, createdByUserId: ADAM }),
    },
    "-a",
    "-a",
  ],
  [
    "a member's own key",
    {
      keyGrants: keyGrants(),
      ownerGrants: mia,
      keyOrigin: madeBy({ userId: MIA, createdByUserId: MIA }),
    },
    "-g",
    "-g",
  ],
  [
    "the own key of an admin with the right, carrying the view",
    {
      keyGrants: keyGrants(),
      ownerGrants: ada,
      keyOrigin: madeBy({ userId: ADA, createdByUserId: ADA }),
    },
    "-r",
    "-r",
  ],
  [
    "that admin's key with no maker recorded",
    { keyGrants: keyGrants(), ownerGrants: ada, keyOrigin: madeBy({ userId: ADA }) },
    "-a",
    "-a",
  ],
  [
    "that admin's key, made by another admin",
    {
      keyGrants: keyGrants(),
      ownerGrants: ada,
      keyOrigin: madeBy({ userId: ADA, createdByUserId: ADAM }),
    },
    "-a",
    "-a",
  ],
  [
    "the own key of a member with the right, without the view",
    {
      keyGrants: keyGrants([orgWide("custom:looker")]),
      ownerGrants: vera,
      keyOrigin: madeBy({ userId: "user-vera", createdByUserId: "user-vera" }),
    },
    "--",
    "--",
  ],
  [
    "a customer key with no user",
    { keyGrants: keyGrants(), keyOrigin: madeBy({ createdByUserId: ADAM }) },
    "-a",
    "-a",
  ],
  [
    "a customer key with no user, bound to the project itself",
    { keyGrants: keyGrants([onProject]), keyOrigin: madeBy({ createdByUserId: ADAM }) },
    "-a",
    "da",
  ],
  [
    "a platform key granted this very project",
    { keyGrants: keyGrants([onProject]), keyOrigin: madeBy({ isSystemManaged: true }) },
    "oo",
    "da",
  ],
  [
    "a platform key granted the project's team",
    { keyGrants: keyGrants([onTeam]), keyOrigin: madeBy({ isSystemManaged: true }) },
    "oo",
    "da",
  ],
  [
    "a staff access key, granted the whole organization",
    { keyGrants: keyGrants(), keyOrigin: madeBy({ isSystemManaged: true }) },
    "-a",
    "-a",
  ],
  [
    "a platform key whose own grant here lacks the permission",
    {
      keyGrants: keyGrants([{ ...onProject, roleKey: "custom:exporter" }, orgWide("admin")]),
      keyOrigin: madeBy({ isSystemManaged: true }),
    },
    "-a",
    "-a",
  ],
  ["a key nothing is known about", { keyGrants: keyGrants() }, "-g", "-g"],
];
