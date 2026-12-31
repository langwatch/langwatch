/**
 * @vitest-environment node
 * Self-hosted, an organization where no rule hides names needs an Enterprise license to start;
 * one where any rule does keeps it, and may add more, without it.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import type { DataPrivacyConfig, DataPrivacyScope } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  custom,
  DEPARTMENT,
  ESSENTIAL,
  ORGANIZATION,
  organization,
  organizationId,
  PROJECT,
  projectId,
  STRICT,
  TEAM,
  teamId,
  TEXT,
} from "./data-privacy-pii-names-price.fixture.ts";

const UNLICENSED = { code: "pii_names_license_required", httpStatus: 402 };
const NAMES = /Julia|Berlin/;

type Setup = Parameters<typeof organization>[0];
type Rule = NonNullable<NonNullable<Setup>["before"]>[number];
const install = (setup: Setup = {}) =>
  organization({ selfHosted: true, modelOffered: false, plan: "free", ...setup });

const SCOPES: { at: string; scope: DataPrivacyScope }[] = [
  { at: "the organization", scope: ORGANIZATION },
  { at: "a team", scope: TEAM },
  { at: "a project", scope: PROJECT },
];

const ADDED_PROJECT: DataPrivacyScope = { scopeType: "PROJECT", scopeId: "project-added" };
const placed = (id: string) => ({
  projectId: id,
  organizationId,
  teamId,
  isPersonal: false,
  departmentId: null,
});
const placements = [placed(projectId), placed(ADDED_PROJECT.scopeId)];
const PERSONAL = {
  ...placed("project-personal"),
  departmentId: DEPARTMENT.scopeId,
  isPersonal: true,
};

describe("given a self-hosted install without a license, on Essential", () => {
  describe.each(SCOPES)("when a member saves a rule for $at", ({ scope }) => {
    /** @scenario "Without a license a self-hosted install cannot start hiding names" */
    it("refuses every rule that hides names or places and keeps what is stored", async () => {
      const { save, storedPii } = await install({ before: [{ scope, config: ESSENTIAL }] });

      for (const config of [STRICT, custom("EMAIL_ADDRESS", "PERSON"), custom("LOCATION")]) {
        await expect(save({ scope, config })).rejects.toMatchObject(UNLICENSED);
      }
      await expect(storedPii(scope)).resolves.toEqual(ESSENTIAL.pii);

      await save({ scope, config: custom("EMAIL_ADDRESS") });
      await expect(storedPii(scope)).resolves.toEqual(custom("EMAIL_ADDRESS").pii);
    });
  });

  describe("when an organization key writes Strict", () => {
    /** @scenario "An API key cannot start hiding names self-hosted without a license" */
    it("refuses the rule, the level and the question whether it can be set", async () => {
      const { app, save, storedPii } = await install();
      const level = { projectId, level: "STRICT" } as const;

      await expect(save({ config: STRICT, userId: null })).rejects.toMatchObject(UNLICENSED);
      await expect(app.setPiiRedactionLevel(level)).rejects.toMatchObject(UNLICENSED);
      await expect(app.assertPiiRedactionLevelSettable(level)).rejects.toMatchObject(UNLICENSED);

      await expect(storedPii()).resolves.toBeUndefined();
    });
  });

  describe("when a rule hides no names", () => {
    /** @scenario "Settings that hide no names need no license" */
    it.each<{ what: string; config: DataPrivacyConfig }>([
      { what: "dropped input", config: { categories: { input: { disposition: "drop" } } } },
      { what: "Essential", config: ESSENTIAL },
      { what: "Off", config: { pii: { level: "disabled" } } },
    ])("stores $what", async ({ config }) => {
      const { app, save } = await install();

      await save({ config });

      const rules = await app.listOrganizationRules({ organizationId });
      expect(rules).toEqual([expect.objectContaining({ ...PROJECT, config })]);
    });
  });
});

describe("given a self-hosted install without a license that hid names before", () => {
  const RULES = SCOPES.flatMap(({ at, scope }) => [
    { rule: `Strict on ${at}`, scope, config: STRICT },
    { rule: `Custom names on ${at}`, scope, config: custom("PERSON", "LOCATION") },
  ]);

  describe.each(RULES)("when the rule is $rule", ({ scope, config }) => {
    /** @scenario "A self-hosted rule from before the upgrade keeps hiding names without a license" */
    it("hides names before and after the rule is changed", async () => {
      const { save, storedPii, storeSpan } = await install({ before: [{ scope, config }] });
      expect((await storeSpan(TEXT)).text).not.toMatch(NAMES);

      const pii = { ...config.pii!, exceptPatterns: ["ORDER-\\d+"] };
      await save({ scope, config: { pii } });
      await save({
        scope,
        config: { pii, categories: { system: { disposition: "drop" } } },
        userId: null,
      });

      await expect(storedPii(scope)).resolves.toEqual(pii);
      expect((await storeSpan(TEXT)).text).not.toMatch(NAMES);
    });
  });

  /** @scenario "A self-hosted rule from before the upgrade keeps hiding names without a license" */
  it("takes the level Strict again from an organization key", async () => {
    const { app, storeSpan } = await install({ before: [{ scope: PROJECT, config: STRICT }] });

    await app.setPiiRedactionLevel({ projectId, level: "STRICT" });

    expect((await storeSpan(TEXT)).text).not.toMatch(NAMES);
  });

  /** @scenario "One rule that hides names lets the whole self-hosted organization add more" */
  it.each<{ from: string; rule: Rule; to: DataPrivacyScope }>([
    { from: "an organization", rule: { scope: ORGANIZATION, config: STRICT }, to: PROJECT },
    { from: "a department", rule: { scope: DEPARTMENT, config: STRICT }, to: PROJECT },
    { from: "a team", rule: { scope: TEAM, config: STRICT }, to: ADDED_PROJECT },
    { from: "a project", rule: { scope: PROJECT, config: STRICT }, to: ADDED_PROJECT },
    { from: "a Custom", rule: { scope: PROJECT, config: custom("PERSON") }, to: ORGANIZATION },
    {
      from: "an organization's personal projects",
      rule: { scope: ORGANIZATION, config: STRICT, personalOnly: true },
      to: PROJECT,
    },
    {
      from: "a department's personal projects",
      rule: { scope: DEPARTMENT, config: STRICT, personalOnly: true },
      to: PROJECT,
    },
  ])("stores a Strict rule elsewhere while $from rule hides names", async ({ rule, to }) => {
    for (const userId of ["user-1", null]) {
      const { save, storedPii, storeSpan } = await install({
        placements: [...placements, PERSONAL],
        before: [rule],
      });
      const follower = rule.scope === PROJECT ? projectId : PERSONAL.projectId;
      expect((await storeSpan(TEXT, follower)).text).not.toMatch(/Julia/);

      await save({ scope: to, config: STRICT, userId });

      await expect(storedPii(to)).resolves.toEqual(STRICT.pii);
    }
  });

  /** @scenario "A project added to a self-hosted organization at Strict hides names" */
  it("hides names in the first trace of another project of the organization", async () => {
    const { storeSpan } = await install({
      placements,
      before: [{ scope: ORGANIZATION, config: STRICT }],
    });

    expect((await storeSpan(TEXT, ADDED_PROJECT.scopeId)).text).not.toMatch(NAMES);
  });

  describe("when it leaves Strict", () => {
    const before = [{ scope: PROJECT, config: STRICT }];

    /** @scenario "Leaving Strict self-hosted is not final while another rule hides names" */
    it("takes Strict again after Essential while another project is at Strict", async () => {
      const { save, storedPii } = await install({
        placements,
        before: [...before, { scope: ADDED_PROJECT, config: STRICT }],
      });

      await save({ config: ESSENTIAL });
      await save({ config: STRICT });

      await expect(storedPii()).resolves.toEqual(STRICT.pii);
    });

    /** @scenario "Once the last self-hosted rule stops hiding names, the way back needs the license" */
    it.each(SCOPES)("refuses Strict on $at after Essential on the last rule", async ({ scope }) => {
      const { save } = await install({ before });

      await save({ config: ESSENTIAL });

      await expect(save({ scope, config: STRICT })).rejects.toMatchObject(UNLICENSED);
    });

    /** @scenario "Once the last self-hosted rule stops hiding names, the way back needs the license" */
    it("refuses Strict after the rule was deleted", async () => {
      const { app, save } = await install({ before });

      await app.removeOrganizationScopeRule({
        organizationId,
        scope: PROJECT,
        personalOnly: false,
        userId: null,
      });

      await expect(save({ config: STRICT })).rejects.toMatchObject(UNLICENSED);
    });
  });
});

describe("given a self-hosted install whose only rule that hides names is on something archived", () => {
  const LEFT: { on: string; scope: DataPrivacyScope }[] = [
    { on: "project", scope: PROJECT },
    { on: "team", scope: TEAM },
    { on: "department", scope: DEPARTMENT },
  ];

  /** @scenario "A rule left on something archived does not count as hiding names" */
  it.each(LEFT)("refuses Strict elsewhere while no live project is in the $on", async (left) => {
    const { app, save } = await install({
      placements: [
        { ...placed(projectId), departmentId: DEPARTMENT.scopeId },
        { ...placed(ADDED_PROJECT.scopeId), teamId: "team-live" },
      ],
      archived: [projectId, left.scope.scopeId],
      before: [{ scope: left.scope, config: STRICT }],
    });

    for (const scope of [ADDED_PROJECT, ORGANIZATION]) {
      await expect(save({ scope, config: STRICT })).rejects.toMatchObject(UNLICENSED);
    }
    const page = await app.getOrganizationSnapshot({ organizationId, userId: "user-member" });
    expect(page.rulesHidingNames).toBe(0);
  });

  /** @scenario "A rule for personal projects on an archived department needs a live personal project" */
  it("counts a personal projects rule only while a personal project is left", async () => {
    const withProject = (project: typeof PERSONAL) =>
      install({
        placements: [...placements, project],
        archived: [DEPARTMENT.scopeId],
        before: [{ scope: DEPARTMENT, config: STRICT, personalOnly: true }],
      });
    const ordinary = await withProject({ ...PERSONAL, isPersonal: false });
    const personal = await withProject(PERSONAL);

    await expect(ordinary.save({ config: STRICT })).rejects.toMatchObject(UNLICENSED);
    await personal.save({ config: STRICT });

    await expect(personal.storedPii()).resolves.toEqual(STRICT.pii);
  });

  /** @scenario "A rule on an archived team or department counts while a live project sits in it" */
  it.each(LEFT.slice(1))("stores Strict while a live project is in the $on", async ({ scope }) => {
    const { save, storedPii } = await install({
      placements: [{ ...placed(projectId), departmentId: DEPARTMENT.scopeId }],
      archived: [scope.scopeId],
      before: [{ scope, config: STRICT }],
    });

    await save({ config: STRICT });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
  });
});

describe("given a self-hosted install with an Enterprise license", () => {
  /** @scenario "With an Enterprise license any new self-hosted rule may hide names" */
  it("stores a new Strict rule of a member and of an organization key", async () => {
    const { save, storedPii } = await install({ plan: "enterprise" });

    await save({ config: STRICT });
    await save({ config: STRICT, scope: ORGANIZATION, userId: null });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
    await expect(storedPii(ORGANIZATION)).resolves.toEqual(STRICT.pii);
  });

  describe("when the license is removed", () => {
    /** @scenario "Losing the license stops no rule that hides names" */
    it("keeps hiding names and storing changes to the rule", async () => {
      const { save, setPlan, storedPii, storeSpan } = await install({ plan: "enterprise" });
      await save({ config: STRICT });
      const pii = { level: "strict" as const, exceptPatterns: ["ORDER-\\d+"] };

      setPlan("free");
      await save({ config: { pii } });

      await expect(storedPii()).resolves.toEqual(pii);
      expect((await storeSpan(TEXT)).text).not.toMatch(NAMES);
    });
  });
});

describe("given a self-hosted install whose plan cannot be read", () => {
  /** @scenario "A license that cannot be read refuses no rule" */
  it("stores a new Strict rule", async () => {
    const { save, storedPii } = await install({ plan: "unread" });

    await save({ config: STRICT });

    await expect(storedPii()).resolves.toEqual(STRICT.pii);
  });
});
