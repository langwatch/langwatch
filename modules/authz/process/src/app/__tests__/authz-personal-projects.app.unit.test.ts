/**
 * Who sees inside a personal project, asked through every way authz answers a question, over the
 * real module and its memory rows. The rule itself is tabled in the contract's
 * personal-project.unit.test.ts.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 * @vitest-environment node
 */
import type { AuthzPrincipalRef } from "@langwatch/authz-contract";
import { describe, expect, it } from "vitest";

import type { AuthzModule } from "../authz.app.ts";
import {
  ANSWERS,
  ASKED,
  authzWhereGrantsDecide,
  PERSONAL_PLACES,
  PLACES,
} from "./authz-grants-decide.fixture.ts";
import {
  ARCHIVED,
  askEveryWay,
  BIRCH,
  BIRCHS,
  DISPUTED,
  key,
  OLIVES,
  ORG,
  OWNERLESS,
  permission,
  PURPOSE,
  SHARED,
  type State,
  STATES,
  user,
  world,
  worldIn,
} from "./authz-personal-projects-world.fixture.ts";

/** One mark per state, off and then on: let in (+) or refused (-). */
const ASKERS: [who: string, principal: AuthzPrincipalRef, letIn: string][] = [
  ["Olive, the owner", user("olive"), "++"],
  ["Adam, an admin by role", user("adam"), "-+"],
  ["Gwen, an admin through a group", user("gwen"), "-+"],
  ["Dina, given organization:manage directly", user("dina"), "-+"],
  ["Mia, whose organization-wide role can view", user("mia"), "-+"],
  ["Vera, with the right alone", user("vera"), "-+"],
  ["Ada, an admin with the right", user("ada"), "-+"],
  ["someone with the right through a group", user("gil"), "--"],
  ["someone whose grant of the right has ended", user("eve"), "--"],
  ["someone whose grant of the right was revoked", user("rex"), "--"],
  ["someone with a grant on the team", user("tess"), "-+"],
  ["Olive's own key", key("key-olive"), "++"],
  ["a key Adam made for Olive", key("key-olive-by-adam"), "-+"],
  ["Adam's own key", key("key-adam"), "-+"],
  ["Mia's own key", key("key-mia"), "-+"],
  ["the own key of someone with a grant on the team", key("key-tess"), "-+"],
  ["a key with no user", key("key-service"), "-+"],
  ["Ada's own key, carrying the view", key("key-ada"), "-+"],
  ["a key Adam made for Ada", key("key-ada-by-adam"), "-+"],
  ["Ada's own key, with no maker recorded", key("key-ada-unrecorded"), "-+"],
  ["Vera's own key, without the view", key("key-vera"), "--"],
  ["a staff access key", key("key-staff"), "-+"],
  ["a key Olive made through her own", key("key-olive-through-own"), "++"],
  ["a key made through one Adam made for Olive", key("key-olive-through-adams"), "-+"],
  ["a key Ada made through her own", key("key-ada-through-own"), "-+"],
  ["a key made through one Adam made for Ada", key("key-ada-through-adams"), "-+"],
  ["a key two down from one Adam made for Ada", key("key-ada-two-down"), "-+"],
  ["a key Ada made through one since deleted", key("key-ada-through-deleted"), "-+"],
];

const closedTo = async (authz: AuthzModule, principal: AuthzPrincipalRef) => [
  ...(await authz.findClosedPersonalProjects({
    organizationId: ORG,
    projectIds: [SHARED.projectId, OLIVES.projectId, "project-unknown"],
    asker: principal,
    permission,
  })),
];

const seesOlives = async (authz: AuthzModule, principal: AuthzPrincipalRef) =>
  (await authz.checkByIds({ principal, permission, projectId: OLIVES.projectId })).allowed;

describe("given Olive's personal project", () => {
  describe.each(STATES.map((state, index) => ({ state, index })))(
    "when overseer access is $state",
    ({ state, index }) => {
      /** @scenario "PP14 Who is let in, by state" */
      /** @scenario "PP27c A key uses the right only when its user made it" */
      /** @scenario "PP03c A key made through another key is the owner's only when both are" */
      it.each(ASKERS)("answers %s the same way everywhere", async (_who, principal, letIn) => {
        const { authz } = worldIn(state);
        const expected = letIn[index] === "+";

        const answers = await askEveryWay({ authz, principal, at: OLIVES });

        expect(answers).toEqual(
          Object.fromEntries(Object.keys(answers).map((way) => [way, expected])),
        );
        // While on, the rule closes nothing, whatever the asker's own grants say.
        expect(await closedTo(authz, principal)).toEqual(
          state === "on" || expected ? [] : [OLIVES.projectId],
        );
      });
    },
  );

  describe("when the organization is sealed", () => {
    /** @scenario "PP15 A sealed organisation stays closed whatever the switch says" */
    it.each(STATES)("lets in Olive alone with overseer access %s", async (state) => {
      const { authz } = worldIn(state, { sealed: [ORG] });
      const refused = [
        user("adam"),
        user("ada"),
        user("vera"),
        key("key-service"),
        key("key-staff"),
      ];

      for (const principal of refused) {
        const answers = await askEveryWay({ authz, principal, at: OLIVES });
        expect(Object.values(answers)).not.toContain(true);
      }
      expect(await seesOlives(authz, user("olive"))).toBe(true);
    });

    /** @scenario "PP15 A sealed organisation stays closed whatever the switch says" */
    it.each(STATES)(
      "counts no grant where the owner is not clear, with overseer access %s",
      async (state) => {
        const { authz } = worldIn(state, { sealed: [ORG] });

        for (const at of [OWNERLESS, DISPUTED]) {
          for (const who of ["otto", "olive", "adam", "vera"]) {
            const answers = await askEveryWay({ authz, principal: user(who), at });
            expect(Object.values(answers)).not.toContain(true);
          }
        }
        expect(await seesOlives(authz, user("tess"))).toBe(false);
      },
    );
  });

  /** @scenario "PP01c A grant on someone's personal project counts only while overseer access is on" */
  it.each([
    ["the project", "pip"],
    ["its team", "tess"],
  ])("counts a grant someone else holds on %s only while on", async (_on, who) => {
    const { authz, turn } = world();
    expect(await seesOlives(authz, user(who))).toBe(false);
    expect(await closedTo(authz, user(who))).toEqual([OLIVES.projectId]);

    turn("on");
    expect(await seesOlives(authz, user(who))).toBe(true);

    turn("off");
    expect(await seesOlives(authz, user(who))).toBe(false);
  });

  describe("when the switch cannot be read", () => {
    /** @scenario "PP16 A switch that cannot be read keeps its last answer" */
    it.each<[last: State | "nothing yet", isLetIn: boolean]>([
      ["on", true],
      ["off", false],
      ["nothing yet", false],
    ])("answers as last read, %s, and never turns the owner away", async (last, isLetIn) => {
      const { authz, breakFlag } = worldIn(last === "nothing yet" ? "off" : last);
      if (last !== "nothing yet") await seesOlives(authz, user("adam"));
      breakFlag();

      for (const who of ["adam", "ada", "vera"]) {
        expect(await seesOlives(authz, user(who))).toBe(isLetIn);
      }
      expect(await seesOlives(authz, user("olive"))).toBe(true);
    });
  });

  it("names the reason at a check and at the door that mints a proof", async () => {
    const { authz } = worldIn("off");
    const refusal = { denialReason: "personal-project-private" };

    for (const who of ["adam", "gwen", "dina", "mia", "ada", "tess", "pip"]) {
      const principal = user(who);
      await expect(
        authz.checkByIds({ principal, permission, projectId: OLIVES.projectId }),
      ).resolves.toMatchObject({ allowed: false, ...refusal });
      await expect(
        authz.authorize({
          principal,
          permission,
          scope: {
            type: "project",
            id: OLIVES.projectId,
            teamId: OLIVES.teamId,
            organizationId: ORG,
          },
          proof: { actor: { type: "user", id: who }, purpose: PURPOSE },
        }),
      ).rejects.toMatchObject(refusal);
    }
  });

  it("leaves an admin the kept permissions while off", async () => {
    const { authz } = worldIn("off");

    const held = await authz.effectivePermissions({
      principal: user("adam"),
      scope: { type: "project", id: OLIVES.projectId, teamId: OLIVES.teamId, organizationId: ORG },
    });

    expect(held).toEqual(expect.arrayContaining(["project:manage", "traces:create"]));
    expect(held).not.toContain("project:view");
  });
});

describe("given a second organization, Birch, with an admin, a looker and a personal project", () => {
  const seesBirchs = async (authz: AuthzModule, userId: string) =>
    (await authz.checkByIds({ principal: user(userId), permission, projectId: BIRCHS.projectId }))
      .allowed;

  /** @scenario "PP14b One organisation's switch leaves the others as they are" */
  it("lets in one organization's overseers and grant holders, and none of the other's", async () => {
    const { authz, turn } = world();
    turn("on");

    for (const who of ["adam", "gwen", "vera", "mia", "tess"]) {
      expect(await seesOlives(authz, user(who))).toBe(true);
    }
    for (const id of ["key-adam", "key-service"]) {
      expect(await seesOlives(authz, key(id))).toBe(true);
    }
    expect(await seesBirchs(authz, "bruno")).toBe(false);
    expect(await seesBirchs(authz, "viv")).toBe(false);
    expect(await seesBirchs(authz, "bea")).toBe(true);
    expect(await seesOlives(authz, user("bruno"))).toBe(false);
    expect(await seesOlives(authz, user("viv"))).toBe(false);

    turn("off");
    turn("on", BIRCH);
    expect(await seesOlives(authz, user("adam"))).toBe(false);
    expect(await seesBirchs(authz, "bruno")).toBe(true);
    expect(await seesBirchs(authz, "viv")).toBe(true);
  });
});

describe("given a personal project whose owner is not clear", () => {
  const ADMINS = ["adam", "gwen", "dina", "ada"];
  const ORGANIZATION_WIDE_KEYS = ["key-service", "key-adam", "key-staff", "key-mia"];

  /** @scenario "PP01b A project whose owner is not clear opens only by a grant on it" */
  it.each([
    ["no owner on record", OWNERLESS, ["otto"]],
    ["two different owners", DISPUTED, ["olive", "otto"]],
  ])("with %s, lets in who holds a grant on it, every way", async (_how, at, holders) => {
    const { authz, turn } = world();
    const letIn = async () => {
      const found = [];
      for (const who of ["olive", "otto", ...ADMINS, "mia", "vera", "tess"]) {
        const principal = user(who);
        const answers = Object.values(await askEveryWay({ authz, principal, at }));
        const isLetIn = answers.includes(true);
        expect(answers).toEqual(answers.map(() => isLetIn));
        if (isLetIn) found.push(who);
      }
      return found;
    };

    expect(await letIn()).toEqual(holders);
    turn("on");
    expect(await letIn()).toEqual([...holders, ...ADMINS, "mia", "vera"]);
  });

  /** @scenario "PP01b A project whose owner is not clear opens only by a grant on it" */
  it("counts no organization-wide grant of a key, with or without a user, while off", async () => {
    const { authz } = world();

    for (const id of ORGANIZATION_WIDE_KEYS) {
      const answers = await askEveryWay({ authz, principal: key(id), at: OWNERLESS });
      expect(Object.values(answers)).not.toContain(true);
    }
  });

  /** @scenario "PP01b A project whose owner is not clear opens only by a grant on it" */
  it("behaves so while the switch was never read", async () => {
    const { authz, breakFlag } = world();
    breakFlag();
    const sees = async (who: string) =>
      (await authz.checkByIds({ principal: user(who), permission, projectId: OWNERLESS.projectId }))
        .allowed;

    expect([await sees("otto"), await sees("adam"), await sees("vera")]).toEqual([
      true,
      false,
      false,
    ]);
  });

  /** @scenario "PP01e Erasing the owner's account opens a closed project to no admin" */
  it("still refuses the admins, the organization-wide roles and the keys once erased", async () => {
    const { authz, eraseOlive } = world();
    const askers = [
      ...[...ADMINS, "mia", "vera", "otto"].map(user),
      ...ORGANIZATION_WIDE_KEYS.map(key),
    ];
    const letIn = async () => {
      const answers = [];
      for (const principal of askers) answers.push(await seesOlives(authz, principal));
      return answers;
    };
    expect(await letIn()).toEqual(askers.map(() => false));

    eraseOlive();

    expect(await letIn()).toEqual(askers.map(() => false));
  });
});

describe("given an archived personal project", () => {
  it("is as closed as a live one to a scope built by hand and to the shared helper", async () => {
    const { authz } = world();

    const scope = { type: "project", id: ARCHIVED.projectId, teamId: ARCHIVED.teamId } as const;
    await expect(
      authz.can({ principal: user("mia"), permission, scope: { ...scope, organizationId: ORG } }),
    ).resolves.toBe(false);
    await expect(
      authz.findClosedPersonalProjects({
        organizationId: ORG,
        projectIds: [ARCHIVED.projectId],
        asker: user("mia"),
      }),
    ).resolves.toEqual(new Set([ARCHIVED.projectId]));
  });
});

describe("which personal projects are closed", () => {
  const closedAt = async ({
    state = "off",
    ...asked
  }: {
    state?: State;
    asker: AuthzPrincipalRef | { type: "organizationAdmins" };
    permission?: "traces:view" | "secrets:view" | "traces:create" | "prompts:manage";
  }) => [
    ...(await worldIn(state).authz.findClosedPersonalProjects({
      organizationId: ORG,
      projectIds: [OLIVES.projectId, OWNERLESS.projectId, SHARED.projectId],
      ...asked,
    })),
  ];
  const BOTH = [OLIVES.projectId, OWNERLESS.projectId];

  /** @scenario "PP01f A bulk read opens a project only by a grant that carries the read" */
  it("are none while overseer access is on, whoever asks and whatever they name", async () => {
    for (const asker of [
      { type: "organizationAdmins" } as const,
      ...["olive", "adam", "mia", "vera", "gil"].map(user),
      key("key-vera"),
    ]) {
      expect(await closedAt({ state: "on", asker })).toEqual([]);
      expect(await closedAt({ state: "on", asker, permission: "secrets:view" })).toEqual([]);
    }
  });

  it("are all of them to the organization's admins, with nobody in particular asking", async () => {
    expect(await closedAt({ asker: { type: "organizationAdmins" } })).toEqual(BOTH);
  });

  it.each(STATES)("include one of another organization, with access %s here", async (state) => {
    const { authz, turn } = world();
    turn(state, BIRCH);

    await expect(
      authz.findClosedPersonalProjects({
        organizationId: BIRCH,
        projectIds: [OLIVES.projectId],
        asker: { type: "organizationAdmins" },
      }),
    ).resolves.toEqual(new Set([OLIVES.projectId]));
  });

  it("are judged by the permission named, and are none for a kept one", async () => {
    const asker = user("vera");

    expect(await closedAt({ asker, permission: "traces:view" })).toEqual(BOTH);
    expect(await closedAt({ asker, permission: "traces:create" })).toEqual([]);
  });

  /** @scenario "PP01f A bulk read opens a project only by a grant that carries the read" */
  it("open by a grant only where the owner is not clear, and it carries what is asked", async () => {
    const otto = user("otto");

    expect(await closedAt({ asker: otto, permission: "prompts:manage" })).toEqual([
      OLIVES.projectId,
    ]);
    expect(await closedAt({ asker: otto })).toEqual([OLIVES.projectId]);
    expect(await closedAt({ asker: user("tess"), permission: "traces:view" })).toEqual(BOTH);
    expect(await closedAt({ asker: user("mia"), permission: "traces:view" })).toEqual(BOTH);
  });

  /** @scenario "PP01f A bulk read opens a project only by a grant that carries the read" */
  it.each(ANSWERS)("match what a check refuses $who while off", async ({ principal }) => {
    const authz = authzWhereGrantsDecide("off");
    for (const asked of Object.values(ASKED)) {
      const closed = await authz.findClosedPersonalProjects({
        organizationId: ORG,
        projectIds: PLACES.map(({ projectId }) => projectId),
        asker: principal,
        permission: asked,
      });
      const refused = [];
      for (const { projectId } of PERSONAL_PLACES) {
        const { allowed } = await authz.checkByIds({ principal, permission: asked, projectId });
        if (!allowed) refused.push(projectId);
      }

      expect(closed).toEqual(new Set(refused));
    }
  });
});

describe("what a decision on a shared project reads", () => {
  const ownership = (reads: readonly string[]) =>
    reads.filter((name) => /Lineage|Ownership|Personal|TeamOrganization/.test(name));

  it("reads nothing beyond the scope it already resolves", async () => {
    const { authz, reads } = world();
    await authz.checkByIds({ principal: user("mia"), permission, projectId: SHARED.projectId });

    expect(ownership(reads)).toEqual(["findProjectLineage"]);
  });

  it("reads nothing about ownership for ingestion", async () => {
    const { authz, reads } = world();
    await authz.hasApiKeyPermission({
      apiKeyId: "key-service",
      userId: null,
      organizationId: ORG,
      scope: { type: "project", id: SHARED.projectId, teamId: SHARED.teamId },
      permission: "traces:create",
    });

    expect(ownership(reads)).toEqual([]);
  });

  it("reads all of a batch's projects at once, and its teams at once", async () => {
    const { authz, reads } = world();
    await authz.canBatchByIds({
      principal: user("adam"),
      permission,
      organizationId: ORG,
      teams: [{ teamId: SHARED.teamId }, { teamId: OLIVES.teamId }],
      projects: [SHARED, OLIVES, OWNERLESS],
    });

    expect(ownership(reads)).toEqual(["findProjectOwnerships", "findPersonalTeams"]);
  });
});
