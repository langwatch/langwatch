/**
 * @vitest-environment node
 * What the screens may say about personal projects, in each state of an organisation.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { AggregateRule } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { PersonalProjectPrivacyService } from "../personal-project-privacy.service.ts";

const ACME = "org-acme";
const BIRCH = "org-birch";
const OLIVES = "project-olive";
const ADAMS = "project-adam";
const SHOP = "project-shop";
const WENDYS = "project-wendy";

const STATES = {
  closed: { isOpen: false },
  open: { isOpen: true },
} as const;
type State = keyof typeof STATES;

const PERSONAL: Record<string, string> = { [OLIVES]: "olive", [ADAMS]: "adam", [WENDYS]: "wendy" };
const HELD: Record<string, readonly string[]> = {
  [ACME]: [OLIVES, ADAMS, SHOP],
  [BIRCH]: [WENDYS],
};

/** Whom a role on the organisation, or a grant on Olive's project, lets in but for the rule. */
const HOLD_A_ROLE_OR_GRANT = ["olive", "adam", "ada", "fay", "hugo"];
/** Admins, who look inside while overseer access is on; Fay's role and Hugo's grant do not. */
const OVERSEERS = ["adam", "ada"];
/** Gail's role opens the Governance pages alone, which name each person's project. */
const READS_GOVERNANCE = ["adam", "ada", "gail"];

type Dependencies = Parameters<typeof PersonalProjectPrivacyService.create>[0];

function serviceIn({ state, rule }: { state: State; rule?: AggregateRule }) {
  /**
   * Only these are answered: any other call to authz throws. A decision that allows would record a
   * look, so one asked about a project that is not closed to the asker fails the test.
   */
  const authorization = createApiFixture<AuthzApi>({
    getDecision: async ({ userId, scope }) => {
      if (!(scope.id in PERSONAL) || PERSONAL[scope.id] === userId) {
        throw new Error("only a closed project is asked for a reason");
      }
      const isHeld = HOLD_A_ROLE_OR_GRANT.includes(userId);
      return {
        permitted: false,
        organizationRole: "MEMBER",
        denialReason: isHeld ? "personal-project-private" : "no-grant",
      };
    },
    hasPermission: async ({ userId, permission }) =>
      permission === "governance:view" && READS_GOVERNANCE.includes(userId),
    findPersonalProjectSwitches: async () => STATES[state],
    findClosedPersonalProjects: async ({ projectIds, asker }) => {
      const id = asker.type === "user" ? asker.id : "";
      if (STATES[state].isOpen && OVERSEERS.includes(id)) return new Set();
      return new Set(
        projectIds.filter((projectId) => projectId in PERSONAL && PERSONAL[projectId] !== id),
      );
    },
  });
  const projects: Dependencies["projects"] = {
    findLiveBySlugInOrganization: async ({ slug, organizationId }) =>
      (HELD[organizationId] ?? []).filter((id) => addressOf(id) === slug).map((id) => ({ id })),
    findAggregate: async ({ aggregateProjectId }) =>
      aggregateProjectId === "aggregate"
        ? [{ id: "aggregate", organizationId: ACME, archived: false, rule: rule ?? null }]
        : [],
    findPersonalProjectIds: async ({ organizationId }) =>
      (HELD[organizationId] ?? []).filter((id) => id in PERSONAL),
    findReadableProjectIds: async ({ organizationId, projectIds }) =>
      projectIds.filter((id) => HELD[organizationId]?.includes(id)),
  };
  return PersonalProjectPrivacyService.create({ projects, authorization });
}

const addressOf = (projectId: string) => `address-of-${projectId}`;

function world(options: { state: State; rule?: AggregateRule }) {
  const service = serviceIn(options);
  return (by: string, projectId?: string, organizationId = ACME) =>
    service.describe({ organizationId, projectId, by: { id: by } });
}

/** The same question by an address, which is all the page of a refused address has. */
function worldByAddress({ state }: { state: State }) {
  const service = serviceIn({ state });
  return (by: string, projectSlug: string) =>
    service.describe({ organizationId: ACME, projectSlug, by: { id: by } });
}

describe("given somebody else's personal project", () => {
  /** @scenario "PP50 The screens learn what they may say without looking inside" */
  it("is closed with overseer access on to a role or a grant, and not to an overseer", async () => {
    const ask = world({ state: "open" });

    for (const [asker, isClosed] of [
      ["olive", false],
      ["adam", false],
      ["ada", false],
      ["mia", false],
      ["fay", true],
      ["hugo", true],
    ] as const) {
      await expect(ask(asker, OLIVES)).resolves.toEqual({ areAdminsClosedOut: false, isClosed });
    }
  });

  /** @scenario "PP50 The screens learn what they may say without looking inside" */
  it.each([
    ["closed", "olive", false],
    ["closed", "adam", true],
    ["closed", "ada", true],
  ] as const)("in a %s organisation answers %s", async (state, asker, isClosed) => {
    await expect(world({ state })(asker, OLIVES)).resolves.toEqual({
      areAdminsClosedOut: true,
      isClosed,
    });
  });
});

describe("given a project that is not a closed personal one", () => {
  /** @scenario "PP50 The screens learn what they may say without looking inside" */
  it("answers a shared, a foreign, an unknown and an unnamed project alike", async () => {
    const ask = world({ state: "closed" });

    for (const projectId of [SHOP, WENDYS, "project-nobody-has", undefined]) {
      await expect(ask("adam", projectId)).resolves.toEqual({
        areAdminsClosedOut: true,
        isClosed: false,
      });
    }
  });
});

describe("given a closed personal project and who may be told of it", () => {
  const NOBODYS = "project-nobody-has";

  /** @scenario "PP50c Only someone who would otherwise be let in is told that a project is closed" */
  it.each(["closed", "open"] as const)(
    "answers Mia in a %s organisation as if there were no such project",
    async (state) => {
      const ask = world({ state });
      const askByAddress = worldByAddress({ state });

      expect(await ask("mia", OLIVES)).toEqual(await ask("mia", NOBODYS));
      expect(await askByAddress("mia", addressOf(OLIVES))).toEqual(
        await askByAddress("mia", addressOf(NOBODYS)),
      );
      expect((await ask("mia", OLIVES)).isClosed).toBe(false);
    },
  );

  /** @scenario "PP50c Only someone who would otherwise be let in is told that a project is closed" */
  it.each(["adam", "fay", "hugo"])("tells %s, by its id and by its address", async (asker) => {
    const said = { areAdminsClosedOut: true, isClosed: true };

    await expect(world({ state: "closed" })(asker, OLIVES)).resolves.toEqual(said);
    await expect(worldByAddress({ state: "closed" })(asker, addressOf(OLIVES))).resolves.toEqual(
      said,
    );
  });

  /** @scenario "PP50c Only someone who would otherwise be let in is told that a project is closed" */
  it("tells a reader of the Governance pages by its id alone", async () => {
    expect((await world({ state: "closed" })("gail", OLIVES)).isClosed).toBe(true);
    const byAddress = await worldByAddress({ state: "closed" })("gail", addressOf(OLIVES));
    expect(byAddress.isClosed).toBe(false);
  });

  /** @scenario "PP50c Only someone who would otherwise be let in is told that a project is closed" */
  it("tells a role or a grant by its address with overseer access on, and no overseer", async () => {
    for (const [asker, isClosed] of [
      ["adam", false],
      ["fay", true],
      ["hugo", true],
      ["mia", false],
    ] as const) {
      await expect(worldByAddress({ state: "open" })(asker, addressOf(OLIVES))).resolves.toEqual({
        areAdminsClosedOut: false,
        isClosed,
      });
    }
  });
});

describe("given an aggregate project", () => {
  const isClosed = async ({
    state,
    rule,
    organizationId,
  }: {
    state: State;
    rule: AggregateRule;
    organizationId?: string;
  }) => (await world({ state, rule })("adam", "aggregate", organizationId)).isClosed;

  /** @scenario "PP53 An empty view over all personal projects says that they are private" */
  it("is closed when it leaves out a personal project closed to the reader", async () => {
    const overAll: AggregateRule = { kind: "all-personal" };
    const overShop: AggregateRule = { kind: "explicit", projectIds: [SHOP, ADAMS] };
    const overOlive: AggregateRule = { kind: "explicit", projectIds: [SHOP, OLIVES] };

    await expect(isClosed({ state: "open", rule: overAll })).resolves.toBe(false);
    await expect(isClosed({ state: "closed", rule: overAll })).resolves.toBe(true);
    await expect(isClosed({ state: "closed", rule: overShop })).resolves.toBe(false);
    await expect(isClosed({ state: "closed", rule: overOlive })).resolves.toBe(true);
    await expect(isClosed({ state: "closed", rule: overAll, organizationId: BIRCH })).resolves.toBe(
      false,
    );
  });
});
