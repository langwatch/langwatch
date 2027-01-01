/**
 * Every way authorization can answer "allowed", and every reader that asks past the route doors,
 * with what it does about the record of looks: it records, or says here why it does not.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import {
  memoryRows,
  personalLooksWorld,
} from "../app/__tests__/authz-personal-looks-world.fixture.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");
const CONTRACT = join(REPOSITORY_ROOT, "modules/authz/contract/src/authz.api.ts");

type World = Awaited<ReturnType<typeof personalLooksWorld>>;
type Ask = (world: World) => Promise<unknown>;

const permission = "traces:view" as const;
const PURPOSE = { kind: "route", route: "traces.list" } as const;
const byAdam = ({ ids }: World) => ({ type: "user", id: ids.adam }) as const;
const olives = ({ ids }: World) =>
  ({
    type: "project",
    id: ids.olives,
    teamId: `${ids.olives}_team`,
    organizationId: ids.organizationId,
  }) as const;
const asked = (world: World) => ({ principal: byAdam(world), permission, scope: olives(world) });
const askedById = ({ ids }: World) => ({ userId: ids.adam, projectId: ids.olives, permission });
const askedByKey = ({ ids }: World) => ({
  apiKeyId: ids.adamKey,
  userId: ids.adam,
  organizationId: ids.organizationId,
  permission,
});

/** The methods that record: each is asked below for an admin's look into Olive's project. */
const RECORDS: Record<string, Ask> = {
  check: (world) => world.app.check(asked(world)),
  checkDetailed: (world) => world.app.checkDetailed(asked(world)),
  can: (world) => world.app.can(asked(world)),
  authorize: (world) =>
    world.app.authorize({
      ...asked(world),
      proof: { actor: { type: "user", id: world.ids.adam }, purpose: PURPOSE },
    }),
  checkByIds: (world) =>
    world.app.checkByIds({ principal: byAdam(world), permission, projectId: world.ids.olives }),
  canAnyByIds: (world) =>
    world.app.canAnyByIds({
      principal: byAdam(world),
      permissions: [permission],
      projectId: world.ids.olives,
    }),
  recordPersonalProjectLooks: (world) =>
    world.app.recordPersonalProjectLooks({
      organizationId: world.ids.organizationId,
      principal: byAdam(world),
      projectIds: [world.ids.olives],
      permission,
    }),
  getDecision: (world) =>
    world.app.getDecision({
      userId: world.ids.adam,
      permission,
      scope: { tier: "project", id: world.ids.olives },
    }),
  getProjectAnyDecision: (world) =>
    world.app.getProjectAnyDecision({
      userId: world.ids.adam,
      projectId: world.ids.olives,
      permissions: [permission],
    }),
  hasPermission: (world) => world.app.hasPermission(askedById(world)),
  authorizePermission: (world) => world.app.authorizePermission(askedById(world)),
  authorizeProjectPermission: (world) => world.app.authorizeProjectPermission(askedById(world)),
  hasProjectPermission: (world) => world.app.hasProjectPermission(askedById(world)),
  hasApiKeyPermission: (world) => {
    const { id, teamId } = olives(world);
    return world.app.hasApiKeyPermission({
      ...askedByKey(world),
      scope: { type: "project", id, teamId },
    });
  },
  getApiKeyProjectDecision: (world) =>
    world.app.getApiKeyProjectDecision({ ...askedByKey(world), projectId: world.ids.olives }),
};

/** The methods that say who may do what and record nothing, each with the reason. */
const RECORDS_NOTHING: Record<string, string> = {
  effectivePermissionsFor: "names a person's permissions for the screen; the read asks again",
  effectivePermissions: "names what somebody may do, to draw a screen or fill a key; opens nothing",
  authorizeInternal: "the platform's own work on one project; its callers are readers below",
  canBatchByIds: "answers for a list, most of it never opened; its callers are readers below",
  canBatchPermissionsByIds: "as canBatchByIds",
  findClosedPersonalProjects: "names what is closed; whoever reads the rest is a reader below",
  findPersonalProjectLooks: "names what a look would open; the same reader then records it",
  findPermissionsBeyondCaller: "names what somebody may not give; opens nothing",
  findPermissionsBeyondGiver: "as findPermissionsBeyondCaller",
  getAccessBreakdown: "shows where somebody's access comes from; opens nothing",
  explainDecision: "explains an answer already given",
  countProjectMembersHolding: "a count of people; opens nothing",
  countProjectMembersHoldingForScreen: "as countProjectMembersHolding",
  listBraidTargets: "names the projects a braid may go into; opens none",
  arePersonalProjectsOpen: "what the operators' switch says",
  findPersonalProjectSwitches: "as arePersonalProjectsOpen",
  passesOwnerOnlyRule: "says who may do what is the owner's to do; opens nothing",
  authorizeContentPermission:
    "lets no overseer through; whoever passes is asked by checkByIds, which records",
};

/** The rest say where a thing sits or who holds what, or change that; none lets anybody look. */
const NEVER_ANSWERS_ALLOWED: readonly string[] = [
  "isDemoProject",
  "demoProject",
  "getScope",
  "checkScopeLineage",
  "resolveGrantId",
  "listUserBindings",
  "listOrganizationBindings",
  "listUserAndGroupBindings",
  "listScopeBindings",
  "listGroupBindings",
  "listApiKeyBindings",
  "listTeamMemberBindings",
  "listBindingsForSynthesis",
  "listUserCreatedRoles",
  "findRolePermissions",
  "listManagedBindingsForUser",
  "listManagedBindingsForOrganization",
  "wouldFirstBindingDisableLegacyAccess",
  "isOnEngine",
  "findEngineCutoverAt",
  "findActiveOrganizationAdministrators",
  "getSessionVersion",
  "getStanding",
  "recordUserDeactivated",
  "revoke",
  "offboard",
  "offboardMember",
  "invalidateOrganization",
  "attachBindings",
  "attachResourceGrant",
  "revokeResourceGrants",
  "findLiveSharedProjectGrants",
  "attachSharedProjectGrant",
  "awaitSharedProjectGrants",
  "revokeSharedProjectGrants",
  "listBraids",
  "createBraid",
  "changeBraid",
  "removeBraid",
  "listOrganizationBraids",
  "recordBraidedSpansView",
  "assertBraidsReleased",
  "getOrganizationPolicy",
  "getOrganizationPolicyForScreen",
  "setBraidsPolicy",
  "setBraidsEnabled",
  "changeBindingRole",
  "revokeBindings",
  "revokeBindingsWhere",
  "retireDirectoryGrants",
  "findDirectoryCausedChanges",
  "defineRole",
  "deleteRole",
  "createBinding",
  "updateBinding",
  "updateRoleBinding",
  "deleteBinding",
  "applyMemberBindings",
  "listGrants",
  "getGrant",
  "createGrant",
  "changeGrantRole",
  "revokeGrant",
  "grantPlatformOperator",
  "revokePlatformOperator",
  "listPlatformOperators",
  "listBillingMembers",
  "setBillingRole",
  "readPendingAdmission",
  "completeAdmission",
  "clearPendingAdmission",
];

const RECORDS_ITS_LOOKS = { records: "recordPersonalProjectLooks(" } as const;
type Treatment = Readonly<{ records: string }> | string;

/** The files that ask a method which records nothing, or mint a proof of their own. */
const READERS: Record<string, Treatment> = {
  "enterprise/modules/governance/process/src/services/governance-personal-projects.service.ts":
    RECORDS_ITS_LOOKS,
  "modules/organization/process/src/services/organization-audit-log-privacy.service.ts":
    RECORDS_ITS_LOOKS,
  "modules/stored-object/process/src/services/stored-object-requester-access.service.ts":
    RECORDS_ITS_LOOKS,
  "modules/analytics/process/src/services/langwatch-ql-query-scope.service.ts": RECORDS_ITS_LOOKS,
  "modules/coding-agent/process/src/services/coding-agent-scope-permissions.service.ts":
    RECORDS_ITS_LOOKS,
  "modules/trace/process/src/features/read/services/trace-other-project-lookup.service.ts":
    RECORDS_ITS_LOOKS,
  "modules/analytics/process/src/services/langwatch-ql-readable-projects.service.ts":
    "picks the projects of a run; langwatch-ql-query-scope.service.ts records the run",
  "modules/analytics/process/src/rules/langwatch-ql-project-selection.rules.ts":
    "as langwatch-ql-readable-projects.service.ts",
  "modules/analytics/process/src/services/langwatch-ql-catalog-access.service.ts":
    "picks the columns of a run; langwatch-ql-query-scope.service.ts records the run",
  "modules/analytics/process/src/services/workbench-protections.service.ts":
    "picks the projects of a run; langwatch-ql-query-scope.service.ts records the run",
  "modules/analytics/process/src/services/analytics.service.ts":
    "a scheduled report or alert; a page brings the proof its door minted",
  "modules/api-key/process/src/services/api-key-cli.service.ts":
    "fills a new key with what its user holds; the key's own reads record",
  "modules/api-key/process/src/services/docs-session-key.service.ts": "as api-key-cli.service.ts",
  "modules/api-key/process/src/services/run-key-mint.service.ts":
    "asks before a run whether its starter holds every permission; reads nothing",
  "modules/api-key/process/src/services/api-key-visibility.service.ts":
    "names the projects a key's list may show",
  "modules/auth/process/src/services/api-door.service.ts":
    "a project's own key names nobody to record; the door asked about a staff key",
  "modules/auth/process/src/services/api-rest-credentials.service.ts":
    "an open socket asks its door again; the look was recorded when it opened",
  "modules/auth/process/src/services/legacy-project-key-scope.service.ts":
    "a project's old key names nobody, so every personal project is closed to it",
  "modules/hosted-mcp/process/src/services/project-mcp-project-lookup.service.ts":
    "as legacy-project-key-scope.service.ts",
  "modules/platform-health/process/src/app/platform-health.app.ts":
    "as legacy-project-key-scope.service.ts",
  "modules/automation/process/src/services/automation-owner-hold.service.ts":
    "whether an automation may send what its last saver set up; it shows nobody anything",
  "modules/automation/process/src/features/report/services/report-trace-list.service.ts":
    "a scheduled report, which nobody asks for at the moment it runs",
  "modules/dashboard/process/src/services/dashboard-access.service.ts":
    "names the projects a dashboard belongs to; its charts mint their own proofs",
  "modules/dashboard/process/src/services/dashboard-scope.service.ts":
    "as dashboard-access.service.ts",
  "modules/data-privacy/process/src/services/data-privacy-permissions.service.ts":
    "who may change privacy rules; holds no content",
  "modules/data-retention/process/src/services/retention-permissions.service.ts":
    "who may change how long data is kept; holds no content",
  "modules/evaluation/process/src/app/evaluation.app.ts": "folds evaluation runs on the worker",
  "modules/evaluation/process/src/features/execution/services/evaluation-trace-loading.service.ts":
    "a monitor or a queued run, which holds a project and no person",
  "modules/evaluation/process/src/features/execution/services/evaluation-stored-verdict.service.ts":
    "past verdicts behind Test it, the backtest tab and the test route, whose doors ask traces:view and record",
  "modules/evaluation/process/src/features/review/services/evaluation-daily-check.service.ts":
    "a worker's daily check with no person behind it, which keeps only counts",
  "modules/evaluation/process/src/services/evaluation.service.ts":
    "other modules' background work on one project",
  "modules/gateway/process/src/features/spend/services/gateway-langwatch-models-spend.service.ts":
    "spend is billing data and stays visible to whoever may see it",
  "modules/langy/process/src/features/session-key/services/langy-session-key.service.ts":
    "as api-key-cli.service.ts",
  "modules/langy/process/src/services/langy-team-access.service.ts":
    "whether a teammate may join a conversation; their reads record",
  "modules/monitor/process/src/services/monitor-auto-pause.service.ts":
    "an email about a paused monitor, whose error goes to the owner alone",
  "modules/project/process/src/app/project.app.ts": "which projects somebody may manage",
  "modules/project/process/src/services/personal-project-privacy.service.ts":
    "whether a project is closed to the reader, for a screen's wording; shows nothing from inside",
  "modules/scenario/process/src/features/voice/services/whole-call-audio.service.ts":
    "one more read behind the run-audio route, whose door recorded",
  "modules/trace/process/src/app/trace.app.ts":
    "folds a trace on the worker, or reads on behind a route whose door recorded",
  "modules/trace/process/src/features/removal/services/trace-erasure.service.ts":
    "an erasure request must still reach every project; it shows no content",
  "enterprise/modules/digest/process/src/services/digest-send.service.ts":
    "the weekly email covers shared projects and the reader's own",
};

/** Readers past the doors that ask none of those methods. */
const OTHER_READERS: Record<string, Treatment> = {
  "modules/authz/process/src/services/authorization.service.ts": { records: "looks.record(" },
  "modules/stored-object/process/src/transport/stored-object-file.rest.ts":
    "files by key: stored-object-requester-access.service.ts asks for the key, and records",
  "packages/api/src/trpc/runtime.ts":
    "live streams: one is a procedure like any other, and its door asks getDecision as it opens",
};

const ASKS_PAST_THE_DOORS = new RegExp(
  String.raw`\brecordsLook: false|\.(?:${[
    "canBatchByIds",
    "canBatchPermissionsByIds",
    "authorizeInternal",
    "effectivePermissions",
    "effectivePermissionsFor",
    "findClosedPersonalProjects",
    "findPersonalProjectLooks",
  ].join("|")})(?:\?\.)?\(`,
);

function contractMethods(): string[] {
  const source = readFileSync(CONTRACT, "utf8");
  const [, body] = /^export interface AuthzApi \{$([\s\S]*?)^\}$/m.exec(source) ?? [];
  if (body === undefined) throw new Error("AuthzApi was not found in its contract");
  return [...body.matchAll(/^ {2}(\w+)[<(]/gm)].flatMap(([, name]) => (name ? [name] : []));
}

function sourceFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (entry === "__tests__" || entry === "node_modules") return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry) ? [path] : [];
  });
}

/** The product's server code outside authz itself, by its path from the repository's root. */
function serverSources(): Map<string, string> {
  const roots = ["modules", "enterprise/modules"].flatMap((parent) =>
    readdirSync(join(REPOSITORY_ROOT, parent))
      .filter((name) => name !== "authz")
      .map((name) => join(REPOSITORY_ROOT, parent, name, "process", "src")),
  );
  const apps = readdirSync(join(REPOSITORY_ROOT, "apps")).map((name) =>
    join(REPOSITORY_ROOT, "apps", name, "src"),
  );
  return new Map(
    [...roots, ...apps]
      .flatMap(sourceFiles)
      .map((path) => [relative(REPOSITORY_ROOT, path), readFileSync(path, "utf8")]),
  );
}

const listedMethods = [
  ...Object.keys(RECORDS),
  ...Object.keys(RECORDS_NOTHING),
  ...NEVER_ANSWERS_ALLOWED,
];
const unlistedMethods = (methods: readonly string[]) =>
  methods.filter((name) => !listedMethods.includes(name));
const unlistedReaders = (sources: ReadonlyMap<string, string>) =>
  [...sources].flatMap(([path, source]) =>
    ASKS_PAST_THE_DOORS.test(source) && !(path in READERS) ? [path] : [],
  );

describe("the list of ways to be allowed", () => {
  /** @scenario "PP18e Every way to be allowed records, or says why not" */
  it("holds every method of the contract, once, and none that is gone", () => {
    const methods = contractMethods();

    expect(unlistedMethods(methods)).toEqual([]);
    expect(listedMethods.toSorted()).toEqual(methods.toSorted());
  });

  /** @scenario "PP18e Every way to be allowed records, or says why not" */
  it("names a method that is missing from it", () => {
    expect(unlistedMethods([...contractMethods(), "canPeekInside"])).toEqual(["canPeekInside"]);
  });

  /** @scenario "PP18e Every way to be allowed records, or says why not" */
  it.each(Object.entries(RECORDS))("holds %s as recording, and it does", async (_name, ask) => {
    const world = await personalLooksWorld(memoryRows());
    world.turn("on");

    await ask(world);

    expect(await world.looks()).toHaveLength(1);
  });
});

describe("the list of readers past the route doors", () => {
  let sources: Map<string, string>;
  beforeAll(() => {
    sources = serverSources();
  });

  /** @scenario "PP18e Every way to be allowed records, or says why not" */
  it("holds every file that asks a method which records nothing, and none that stopped", () => {
    expect(unlistedReaders(sources)).toEqual([]);
    expect(
      Object.keys(READERS).filter((path) => !ASKS_PAST_THE_DOORS.test(sources.get(path) ?? "")),
    ).toEqual([]);
  });

  /** @scenario "PP18e Every way to be allowed records, or says why not" */
  it("names a file that is missing from it", () => {
    const planted = "modules/trace/process/src/services/peek.service.ts";

    expect(
      unlistedReaders(new Map([...sources, [planted, "await authz.canBatchByIds(input);"]])),
    ).toEqual([planted]);
  });

  /** @scenario "PP18e Every way to be allowed records, or says why not" */
  it("finds the record in every reader it holds as recording", () => {
    const silent = Object.entries({ ...READERS, ...OTHER_READERS }).filter(([path, treatment]) => {
      const file = join(REPOSITORY_ROOT, path);
      if (!existsSync(file)) return true;
      return (
        typeof treatment !== "string" && !readFileSync(file, "utf8").includes(treatment.records)
      );
    });

    expect(silent.map(([path]) => path)).toEqual([]);
  });
});
