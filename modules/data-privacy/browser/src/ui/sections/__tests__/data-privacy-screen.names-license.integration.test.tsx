/**
 * @vitest-environment jsdom
 * Self-hosted: the first rule that hides names needs an Enterprise license, and the page says so.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */

import type { DataPrivacyConfig } from "@langwatch/data-privacy-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NAMES_BACK_NEEDS_LICENSE } from "../../../model/names-stop-hidden.ts";
import {
  NAMES_NEED_LICENSE_NOTE,
  RULE_BASED_LIMIT,
} from "../../../model/pii-redaction-level-offer.ts";
import DataPrivacyScreen from "../data-privacy-screen.tsx";
import {
  api,
  projectRuleWith,
  renderScreen,
  snapshotWith,
} from "./data-privacy-screen.pii-level.fixture.tsx";

vi.mock("../../../behavior/data-privacy-api.ts", async () => {
  const { fakeDataPrivacyApi } = await import("./data-privacy-screen.pii-level.fixture.tsx");
  return { dataPrivacyApi: fakeDataPrivacyApi() };
});

const WARNING = "Stop hiding names and places?";
const RULE_BASED_START = RULE_BASED_LIMIT.slice(0, 60);
const RULE_OPEN = { rule: "PROJECT:proj-1:false" };

const page = (options: Partial<Parameters<typeof renderScreen>[0]> = {}) =>
  renderScreen({
    screenElement: <DataPrivacyScreen />,
    flagOn: false,
    isSaaS: false,
    licence: "none",
    ...options,
  });

const projectAt = (config: DataPrivacyConfig, rulesHidingNames?: number) => {
  api.snapshot = snapshotWith({ rules: [projectRuleWith(config)], rulesHidingNames });
};

async function pickInDrawer(level: RegExp) {
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText("PII redaction"));
  await user.click(await screen.findByRole("option", { name: level }));
}

const tick = async (name: string) =>
  userEvent.setup().click(await screen.findByRole("checkbox", { name }));

const saveDrawer = async () =>
  userEvent.setup().click(screen.getByRole("button", { name: "Save" }));

async function askToDelete() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Actions for Web App privacy rule" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  return screen.findByRole("alertdialog", { name: /^Delete privacy rule/ });
}

beforeEach(() => vi.clearAllMocks());

describe("given a self-hosted install without a license and a project on Essential", () => {
  beforeEach(() => projectAt({ pii: { level: "essential" } }));

  describe.each([
    { how: "Strict", level: /^Strict/, name: null, advert: "pii-redaction-model-licence-advert" },
    {
      how: "names under Custom",
      level: /^Custom/,
      name: "Person names",
      advert: "pii-names-licence-advert",
    },
  ])("when an admin picks $how in the drawer", ({ level, name, advert }) => {
    const pick = async () => {
      await pickInDrawer(level);
      if (name) await tick(name);
    };
    const choose = async () => {
      await pick();
      return screen.findByTestId(advert);
    };

    /** @scenario "The self-hosted rule drawer asks for no license once a rule hides names" */
    it("does not ask for the license while a rule the reader cannot see hides names", async () => {
      projectAt({ pii: { level: "essential" } }, 1);
      page({ query: RULE_OPEN });

      await pick();

      expect(await screen.findByText(new RegExp(RULE_BASED_START))).toBeInTheDocument();
      expect(screen.queryByText(new RegExp(NAMES_NEED_LICENSE_NOTE))).toBeNull();
      expect(screen.queryByTestId("pii-names-licence-advert")).toBeNull();
    });

    /** @scenario "The self-hosted rule drawer says that hiding names needs the license" */
    it("says that hiding names needs the license, with the way to activate one", async () => {
      page({ query: RULE_OPEN });

      const note = await choose();

      expect(note).toHaveTextContent(NAMES_NEED_LICENSE_NOTE);
      expect(within(note).getByRole("link", { name: "Activate a license" })).toHaveAttribute(
        "href",
        "/settings/license",
      );
    });

    /** @scenario "The self-hosted rule drawer says that hiding names needs the license" */
    it("tells a reader who cannot manage the license to ask an admin", async () => {
      page({ query: RULE_OPEN, mayManageLicence: false });

      const note = await choose();

      expect(note).toHaveTextContent("Ask an organization admin to activate a license.");
      expect(within(note).queryByRole("link")).toBeNull();
    });

    /** @scenario "The self-hosted rule drawer says that hiding names needs the license" */
    it("shows a refused save and keeps the drawer open", async () => {
      const refusal = new Error("refused");
      api.setForScope.mockRejectedValueOnce(refusal);
      const { host } = page({ query: RULE_OPEN });

      await choose();
      await saveDrawer();

      await waitFor(() => expect(host.failures[0]?.error).toBe(refusal));
      expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    });
  });

  it("says nothing of a license while Custom hides no names", async () => {
    page({ query: RULE_OPEN });

    await pickInDrawer(/^Custom/);

    expect(screen.queryByTestId("pii-names-licence-advert")).toBeNull();
  });
});

describe("given a self-hosted project at Strict from before", () => {
  beforeEach(() => projectAt({ pii: { level: "strict" } }));

  describe("when there is no license", () => {
    /** @scenario "Self-hosted without a license the page warns before the last rule stops hiding names" */
    it.each(["none", "loading", "unknown"] as const)(
      "warns before the drawer saves Essential, the license read as %s",
      async (licence) => {
        page({ query: RULE_OPEN, licence });

        await pickInDrawer(/^Essential/);
        await saveDrawer();

        const warning = await screen.findByRole("dialog", { name: WARNING });
        expect(warning).toHaveTextContent(NAMES_BACK_NEEDS_LICENSE);
        expect(api.setForScope).not.toHaveBeenCalled();
      },
    );

    /** @scenario "Self-hosted without a license the page warns before the last rule stops hiding names" */
    it("carries the warning in the delete dialog", async () => {
      page();

      expect(await askToDelete()).toHaveTextContent(NAMES_BACK_NEEDS_LICENSE);
    });
  });

  describe("when another rule hides names too", () => {
    beforeEach(() => projectAt({ pii: { level: "strict" } }, 2));

    /** @scenario "Self-hosted without a license the page warns before the last rule stops hiding names" */
    it("saves Essential without a question", async () => {
      page({ query: RULE_OPEN });

      await pickInDrawer(/^Essential/);
      await saveDrawer();

      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("dialog", { name: WARNING })).toBeNull();
    });

    /** @scenario "Self-hosted without a license the page warns before the last rule stops hiding names" */
    it("deletes without the warning", async () => {
      page();

      expect(await askToDelete()).not.toHaveTextContent(NAMES_BACK_NEEDS_LICENSE);
    });
  });

  describe("when there is an Enterprise license", () => {
    /** @scenario "Self-hosted without a license the page warns before the last rule stops hiding names" */
    it.each([{ flagOn: true }, { flagOn: false }])(
      "saves Essential without a question, with the model flag $flagOn",
      async ({ flagOn }) => {
        page({ licence: "enterprise", flagOn, query: RULE_OPEN });

        await pickInDrawer(/^Essential/);
        await saveDrawer();

        await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole("dialog", { name: WARNING })).toBeNull();
      },
    );
  });
});
