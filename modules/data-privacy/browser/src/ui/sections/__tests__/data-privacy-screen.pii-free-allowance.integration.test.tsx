/**
 * @vitest-environment jsdom
 * A free organisation's first $1.00 of Strict on the Data privacy page: offered, explained when
 * turned on, counted down, and once used, a banner offering Growth.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */

import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DataPrivacyScreen from "../data-privacy-screen.tsx";
import {
  api,
  levelRadio,
  organizationRuleWith,
  picker,
  renderScreen,
  snapshotWith,
} from "./data-privacy-screen.pii-level.fixture.tsx";

vi.mock("../../../behavior/data-privacy-api.ts", async () => {
  const { fakeDataPrivacyApi } = await import("./data-privacy-screen.pii-level.fixture.tsx");
  return { dataPrivacyApi: fakeDataPrivacyApi() };
});

const page = () => renderScreen({ screenElement: <DataPrivacyScreen />, flagOn: true });

const DOLLAR = 1_000_000_000;
const allowanceLeft = (leftNanoUsd: number) =>
  ({ kind: "free", allowanceNanoUsd: DOLLAR, leftNanoUsd }) as const;

const onStrict = (leftNanoUsd: number) =>
  snapshotWith({
    level: "strict",
    rules: [organizationRuleWith({ pii: { level: "strict" } })],
    allowance: allowanceLeft(leftNanoUsd),
  });

const FIRST_DOLLAR_FREE = "First $1.00 free (about 2M characters)";
const DIALOG_ALLOWANCE =
  "Your first $1.00 is free. After that, Strict goes back to the basic check unless you upgrade.";
const USED_BANNER =
  "Your free $1.00 of Strict is used. Strict is back on the basic check. Upgrade to Growth to keep Strict.";
const FOOTNOTE = "Strict uses your free $1.00 from the next trace.";
const DIALOG_SPENT =
  "Your free $1.00 of Strict is used, so Strict stays on the basic check unless you upgrade.";

describe("given a free organisation on Cloud with the model on offer", () => {
  beforeEach(() => {
    api.snapshot = undefined;
  });

  describe("when it is on Essential with its whole allowance left", () => {
    /** @scenario "A free organisation sees its first $1.00 free on the Strict card" */
    it("says the first $1.00 is free on the Strict card", () => {
      api.snapshot = snapshotWith({ allowance: allowanceLeft(DOLLAR) });
      page();

      expect(within(picker()).getByText(FIRST_DOLLAR_FREE)).toBeInTheDocument();
    });

    /** @scenario "Turning on Strict tells a free organisation what happens after its free $1.00" */
    it("tells what happens after the free $1.00 in the Turn on Strict dialog", async () => {
      api.snapshot = snapshotWith({ allowance: allowanceLeft(DOLLAR) });
      page();

      await userEvent.setup().click(levelRadio("Strict"));

      const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
      expect(within(dialog).getByText(DIALOG_ALLOWANCE)).toBeInTheDocument();
    });
  });

  describe("when it is on Essential with its allowance already used", () => {
    /** @scenario "Turning on Strict tells a free organisation whose allowance is used that it stays on the basic check" */
    it("offers no free $1.00 and says Strict stays on the basic check in the dialog", async () => {
      api.snapshot = snapshotWith({ allowance: allowanceLeft(0) });
      page();

      expect(within(picker()).queryByText(FIRST_DOLLAR_FREE)).toBeNull();
      await userEvent.setup().click(levelRadio("Strict"));

      const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
      expect(within(dialog).getByText(DIALOG_SPENT)).toBeInTheDocument();
      expect(within(dialog).queryByText(DIALOG_ALLOWANCE)).toBeNull();
    });
  });

  describe("when it is on Strict with $0.62 left", () => {
    /** @scenario "A free organisation on Strict sees how much of its allowance is left" */
    it("counts the allowance down with a meter and says the free $1.00 is used from the next trace", () => {
      api.snapshot = onStrict(620_000_000);
      page();

      const cards = within(picker());
      expect(cards.getByText("Free allowance: $0.62 of $1.00 left")).toBeInTheDocument();
      expect(
        cards
          .getByRole("progressbar", { name: "Free allowance left" })
          .getAttribute("aria-valuenow"),
      ).toBe("62");
      expect(cards.queryByText(FIRST_DOLLAR_FREE)).toBeNull();
      expect(screen.getByText(FOOTNOTE, { exact: false })).toBeInTheDocument();
      expect(screen.queryByText(/Strict is billed from the next trace/)).toBeNull();
    });
  });

  describe("when it is on Strict and its allowance is used", () => {
    /** @scenario "A free organisation that used its allowance is told and offered Growth" */
    it("shows the banner with an upgrade link, the rule-based badge and no billing line", () => {
      api.snapshot = onStrict(0);
      page();

      const banner = screen
        .getAllByRole("status")
        .find((status) => status.textContent?.includes(USED_BANNER.split(". ")[0]!));
      if (!banner) throw new Error("no banner says the free allowance is used");
      expect(banner.textContent?.replace(/\s+/g, " ")).toContain(
        "Strict is back on the basic check. Upgrade to Growth to keep Strict.",
      );
      expect(
        within(banner).getByRole("link", { name: "Upgrade to Growth" }).getAttribute("href"),
      ).toBe("/settings/subscription?checkout=growth");
      expect(
        within(picker()).getByText("Currently on rule-based (Presidio), no charge"),
      ).toBeInTheDocument();
      expect(screen.queryByText(/billed from the next trace/)).toBeNull();
      expect(screen.queryByText(FOOTNOTE, { exact: false })).toBeNull();
    });
  });
});

describe("given a usage-billed organisation", () => {
  /** @scenario "A paying organisation sees no allowance" */
  it("says nothing about a free $1.00 on the card or in the dialog", async () => {
    api.snapshot = snapshotWith({ allowance: { kind: "none" } });
    page();

    expect(screen.queryByText(/free \$1\.00|\$1\.00 free/)).toBeNull();
    await userEvent.setup().click(levelRadio("Strict"));
    const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
    expect(within(dialog).queryByText(DIALOG_ALLOWANCE)).toBeNull();
  });
});
