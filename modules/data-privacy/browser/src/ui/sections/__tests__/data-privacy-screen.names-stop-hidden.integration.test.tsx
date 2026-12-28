/**
 * @vitest-environment jsdom
 * The page before names stop being hidden, and an admin whose organization cannot pay.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */

import type { DataPrivacyConfig } from "@langwatch/data-privacy-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  NAMES_BACK_NEEDS_CREDITS,
  NAMES_BACK_NEEDS_PLAN,
  NAMES_BACK_NEEDS_PRICE,
} from "../../../model/names-stop-hidden.ts";
import DataPrivacyScreen from "../data-privacy-screen.tsx";
import {
  api,
  levelRadio,
  organizationRuleWith,
  pickedLevel,
  projectRuleWith,
  renderScreen,
  snapshotWith,
} from "./data-privacy-screen.pii-level.fixture.tsx";

vi.mock("../../../behavior/data-privacy-api.ts", async () => {
  const { fakeDataPrivacyApi } = await import("./data-privacy-screen.pii-level.fixture.tsx");
  return { dataPrivacyApi: fakeDataPrivacyApi() };
});

const WARNING = "Stop hiding names and places?";
const STRICT: DataPrivacyConfig = { pii: { level: "strict" } };
const CUSTOM_NAMES: DataPrivacyConfig = {
  pii: { level: "custom", entities: ["EMAIL_ADDRESS", "PERSON"] },
};
const RULE_OPEN = { rule: "PROJECT:proj-1:false" };

const page = (options: Partial<Parameters<typeof renderScreen>[0]> = {}) =>
  renderScreen({ screenElement: <DataPrivacyScreen />, flagOn: true, ...options });

const warning = () => screen.findByRole("dialog", { name: WARNING });

async function pickInDrawer(level: RegExp) {
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText("PII redaction"));
  await user.click(await screen.findByRole("option", { name: level }));
}

const saveDrawer = async () =>
  userEvent.setup().click(screen.getByRole("button", { name: "Save" }));

async function askToDelete(name = "Web App") {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: `Actions for ${name} privacy rule` }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  return screen.findByRole("alertdialog", { name: /^Delete privacy rule/ });
}

beforeEach(() => vi.clearAllMocks());

describe("given an organization on Strict whose price no admin accepted", () => {
  beforeEach(() => {
    api.snapshot = snapshotWith({
      level: "strict",
      rules: [organizationRuleWith(STRICT), projectRuleWith(STRICT)],
      accepted: false,
    });
  });

  describe("when an admin picks Essential", () => {
    beforeEach(async () => {
      page();
      await userEvent.setup().click(levelRadio("Essential"));
    });

    /** @scenario "Moving the organization from Strict to Essential warns first" */
    it("warns, and saves Essential only once confirmed, accepting nothing", async () => {
      const dialog = await warning();
      expect(dialog).toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
      expect(api.setForScope).not.toHaveBeenCalled();
      await userEvent
        .setup()
        .click(within(dialog).getByRole("button", { name: "Switch to Essential" }));

      await waitFor(() =>
        expect(api.setForScope).toHaveBeenCalledWith(
          expect.objectContaining({ config: { pii: { level: "essential" } } }),
        ),
      );
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });

    /** @scenario "Moving the organization from Strict to Essential warns first" */
    it("keeps Strict when cancelled", async () => {
      await userEvent
        .setup()
        .click(within(await warning()).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog", { name: WARNING })).toBeNull());
      expect(pickedLevel()).toBe("Strict");
      expect(api.setForScope).not.toHaveBeenCalled();
    });
  });

  describe("when a project's own Strict rule is deleted", () => {
    /** @scenario "Deleting a rule that hides names warns when no wider rule hides them" */
    it("warns of nothing, as the organization still hides names", async () => {
      page();

      expect(await askToDelete()).not.toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
    });
  });
});

describe("given an organization on Strict with a stricter rule for personal projects", () => {
  /** @scenario "Deleting a rule that hides names warns when no wider rule hides them" */
  it("warns of nothing when that rule is deleted", async () => {
    const personal = { ...organizationRuleWith(STRICT), name: "Personal", personalOnly: true };
    api.snapshot = snapshotWith({ level: "strict", rules: [personal], accepted: false });
    page();

    expect(await askToDelete("Personal")).not.toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
  });
});

describe("given an admin adding a rule to a project", () => {
  /** @scenario "Under a rule that hides names already no price is asked" */
  it("saves names under Custom unasked where the organization is on Strict", async () => {
    api.snapshot = snapshotWith({
      level: "strict",
      rules: [organizationRuleWith(STRICT)],
      accepted: false,
    });
    page({ query: { rule: "new" } });

    await pickInDrawer(/^Custom/);
    const names = screen.getByRole("checkbox", { name: "Person names" });
    if (!(names as HTMLInputElement).checked) await userEvent.setup().click(names);
    await saveDrawer();

    await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
    expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
  });

  /** @scenario "A rule edited so that it stops hiding names warns first" */
  it("warns before the new rule replaces a stored one that hides names", async () => {
    api.snapshot = snapshotWith({ rules: [projectRuleWith(STRICT)], accepted: false });
    page({ query: { rule: "new" } });

    await pickInDrawer(/^Essential/);
    await saveDrawer();

    expect(await warning()).toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
    expect(api.setForScope).not.toHaveBeenCalled();
  });
});

describe("given a project whose team hides names under an Essential organization", () => {
  const SECRETS_ONLY: DataPrivacyConfig = { secrets: { enabled: true, customPatterns: [] } };
  const withTeamOnStrict = (rules: Parameters<typeof projectRuleWith>[0][]) => ({
    ...snapshotWith({ rules: rules.map(projectRuleWith), accepted: false }),
    effectiveTeam: snapshotWith({ level: "strict" }).effectiveTeam,
  });

  /** @scenario "A rule edited so that it stops hiding names warns first" */
  it.each([
    { rule: "a new rule", rules: [], query: { rule: "new" } },
    { rule: "a rule without PII settings", rules: [SECRETS_ONLY], query: RULE_OPEN },
  ])("warns before $rule sets the project to Essential", async ({ rules, query }) => {
    api.snapshot = withTeamOnStrict(rules);
    page({ query });

    await pickInDrawer(/^Essential/);
    await saveDrawer();

    expect(await warning()).toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
    expect(api.setForScope).not.toHaveBeenCalled();
  });

  /** @scenario "Under a rule that hides names already no price is asked" */
  it("saves Strict unasked in a rule without PII settings", async () => {
    api.snapshot = withTeamOnStrict([SECRETS_ONLY]);
    page({ query: RULE_OPEN });

    await pickInDrawer(/^Strict/);
    await saveDrawer();

    await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
    expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
  });
});

describe("given a project rule that hides names under an Essential organization", () => {
  const under = (config: Parameters<typeof projectRuleWith>[0], accepted: boolean) =>
    snapshotWith({ rules: [projectRuleWith(config)], accepted, canWriteOrganization: accepted });

  describe("when a member stops hiding names in the drawer", () => {
    /** @scenario "A rule edited so that it stops hiding names warns first" */
    it.each([/^Essential/, /^Inherit/])("warns before saving %s", async (level) => {
      api.snapshot = under(STRICT, false);
      page({ query: RULE_OPEN });

      await pickInDrawer(level);
      await saveDrawer();

      const dialog = await warning();
      expect(dialog).toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
      expect(api.setForScope).not.toHaveBeenCalled();
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });

    /** @scenario "A rule edited so that it stops hiding names warns first" */
    it("warns before names are unticked under Custom, accepting nothing for an admin", async () => {
      api.snapshot = snapshotWith({ rules: [projectRuleWith(CUSTOM_NAMES)], accepted: false });
      page({ query: RULE_OPEN });

      await userEvent.setup().click(await screen.findByRole("checkbox", { name: "Person names" }));
      await saveDrawer();
      await userEvent.setup().click(within(await warning()).getByRole("button", { name: "Save" }));

      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });
  });

  describe("when the rule is deleted", () => {
    /** @scenario "Deleting a rule that hides names warns when no wider rule hides them" */
    it("carries the warning in the delete dialog", async () => {
      api.snapshot = under(STRICT, false);
      page();

      expect(await askToDelete()).toHaveTextContent(NAMES_BACK_NEEDS_PRICE);
    });
  });

  describe("when the organization is on a free plan without the model", () => {
    beforeEach(() => {
      api.snapshot = under(STRICT, false);
    });

    /** @scenario "A free organization without the model is told the way back needs a paid plan" */
    it("says so in the delete dialog", async () => {
      page({ flagOn: false, isOnFreePlan: true });

      expect(await askToDelete()).toHaveTextContent(NAMES_BACK_NEEDS_PLAN);
    });

    /** @scenario "A free organization without the model is told the way back needs a paid plan" */
    it("warns before the drawer saves Essential", async () => {
      page({ flagOn: false, isOnFreePlan: true, query: RULE_OPEN });

      await pickInDrawer(/^Essential/);
      await saveDrawer();

      expect(await warning()).toHaveTextContent(NAMES_BACK_NEEDS_PLAN);
      expect(api.setForScope).not.toHaveBeenCalled();
    });
  });

  describe("when the organization is on a paid plan without the model and without credits", () => {
    /** @scenario "No warning where the way back is open" */
    it("says nothing about a way back", async () => {
      api.snapshot = under(STRICT, false);
      page({ flagOn: false, strictCredits: { kind: "empty" } });

      expect(await askToDelete()).not.toHaveTextContent(NAMES_BACK_NEEDS_PLAN);
    });
  });

  describe("when the price is accepted", () => {
    /** @scenario "No warning where the way back is open" */
    it("saves Essential without a question", async () => {
      api.snapshot = under(STRICT, true);
      page({ query: RULE_OPEN });

      await pickInDrawer(/^Essential/);
      await saveDrawer();

      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("dialog", { name: WARNING })).toBeNull();
    });

    it("says credits are needed for the way back when there are none", async () => {
      api.snapshot = under(STRICT, true);
      page({ strictCredits: { kind: "empty" } });

      expect(await askToDelete()).toHaveTextContent(NAMES_BACK_NEEDS_CREDITS);
    });
  });
});

describe("given an admin of an organization with no credits and no accepted price", () => {
  beforeEach(() => {
    api.snapshot = snapshotWith({
      rules: [projectRuleWith({ pii: { level: "essential" } })],
      accepted: false,
    });
  });

  /** @scenario "An admin without credits is not asked to accept a price that would not be enough" */
  it.each([
    { how: "Strict", tick: null, level: /^Strict/ },
    { how: "names under Custom", tick: "Person names", level: /^Custom/ },
  ])("accepts nothing for $how and shows the refusal", async ({ level, tick }) => {
    const refusal = new Error("refused");
    api.setForScope.mockRejectedValueOnce(refusal);
    const { host } = page({ strictCredits: { kind: "empty" }, query: RULE_OPEN });

    await pickInDrawer(level);
    if (tick) await userEvent.setup().click(screen.getByRole("checkbox", { name: tick }));
    await saveDrawer();

    await waitFor(() => expect(host.failures[0]?.error).toBe(refusal));
    expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
  });
});
