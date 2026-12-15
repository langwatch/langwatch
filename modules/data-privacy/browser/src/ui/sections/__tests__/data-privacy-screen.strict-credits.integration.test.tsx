/**
 * @vitest-environment jsdom
 * Who pays for Strict, as the Turn on Strict dialog and the Strict card say it with prepaid
 * credits released. Spec: modules/data-privacy/specs/strict-credits-screens.feature
 */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PrivacyStrictCredits } from "../../../model/strict-credits.ts";
import DataPrivacyScreen from "../data-privacy-screen.tsx";
import {
  api,
  confirmStrict,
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

const page = ({
  strictCredits,
  query,
  free = false,
}: {
  strictCredits: PrivacyStrictCredits;
  query?: Record<string, string>;
  /** The model is free for this organisation (release_pii_redaction_model_free). */
  free?: boolean;
}) =>
  renderScreen({
    screenElement: <DataPrivacyScreen />,
    flagOn: true,
    free,
    strictCredits,
    ...(query ? { query } : {}),
  });

const PRICE =
  "Strict uses the LangWatch PII Redaction Model at $0.50 per 1M characters excl. VAT, pay as you go.";

async function openTurnOnStrict() {
  await userEvent.setup().click(levelRadio("Strict"));
  return screen.findByRole("dialog", { name: "Turn on Strict?" });
}

const strictOn = () =>
  snapshotWith({ level: "strict", rules: [organizationRuleWith({ pii: { level: "strict" } })] });

describe("given a Cloud organisation with prepaid credits released", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.snapshot = snapshotWith();
  });

  describe("when a free organisation with no credits picks Strict", () => {
    /** @scenario A free organisation with no credits is asked to add credits */
    it("adds that Strict is paid from credits at $0.00 and offers Add credits", async () => {
      page({ strictCredits: { kind: "empty" } });

      const dialog = await openTurnOnStrict();

      expect(dialog.textContent).toContain(
        `${PRICE} It is paid from your credits, and your balance is $0.00. Turn it on?`,
      );
      expect(within(dialog).getByRole("button", { name: "Add credits" })).toBeInTheDocument();
      expect(within(dialog).queryByRole("button", { name: "Turn on Strict" })).toBeNull();
    });

    /** @scenario Add credits goes to Plan & billing with the dialog open */
    it("goes to Plan & billing with Add credits open and saves nothing", async () => {
      const { host } = page({ strictCredits: { kind: "empty" } });

      const dialog = await openTurnOnStrict();
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Add credits" }));

      expect(host.navigations).toEqual(["/settings/subscription?credits=add&from=data_privacy"]);
      expect(api.setForScope).not.toHaveBeenCalled();
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });
  });

  describe("when a free organisation with $25.00 of credits picks Strict", () => {
    /** @scenario An organisation with credits is told they pay for Strict */
    it("says it is paid from credits with what is left, and turns Strict on", async () => {
      page({ strictCredits: { kind: "credits", balanceUsd: 25, usageBilled: false } });

      const dialog = await openTurnOnStrict();

      expect(dialog.textContent).toContain(
        `${PRICE} Paid from your credits ($25.00 left). Turn it on?`,
      );
      await confirmStrict();
      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
    });
  });

  describe("when a usage-billed organisation with $25.00 of credits picks Strict", () => {
    /** @scenario A usage-billed organisation with credits is told credits come first */
    it("says credits are used first, then the monthly bill", async () => {
      page({ strictCredits: { kind: "credits", balanceUsd: 25, usageBilled: true } });

      const dialog = await openTurnOnStrict();

      expect(dialog.textContent).toContain(
        `${PRICE} Credits are used first ($25.00 left), then your monthly bill. Turn it on?`,
      );
      expect(within(dialog).getByRole("button", { name: "Turn on Strict" })).toBeInTheDocument();
    });
  });

  describe("when a usage-billed organisation with no credits picks Strict", () => {
    /** @scenario A usage-billed organisation with no credits sees the pay-as-you-go words */
    it("reads as it does without credits", async () => {
      page({ strictCredits: { kind: "monthly-bill" } });

      const dialog = await openTurnOnStrict();

      expect(dialog.textContent).toContain(`${PRICE} Turn it on?`);
      expect(dialog.textContent).not.toContain("credits");
      expect(within(dialog).getByRole("button", { name: "Turn on Strict" })).toBeInTheDocument();
    });
  });

  describe("when checkout returns to Data privacy as paid", () => {
    /** @scenario Back from a paid checkout, the Turn on Strict dialog asks again */
    it("asks again with the price and the balance, and turns Strict on only once confirmed", async () => {
      const { host } = page({
        strictCredits: { kind: "credits", balanceUsd: 25, usageBilled: false },
        query: { credits: "paid" },
      });

      const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
      expect(dialog.textContent).toContain(
        `${PRICE} Paid from your credits ($25.00 left). Turn it on?`,
      );
      expect(api.setForScope).not.toHaveBeenCalled();
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
      expect(host.route().query.credits).toBeUndefined();

      await confirmStrict();
      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
      expect(api.setForScope.mock.calls[0]?.[0]).toMatchObject({
        config: { pii: { level: "strict" } },
      });
      await waitFor(() =>
        expect(host.successes.map(({ title }) => title)).toEqual([
          "Strict is on, paid from credits",
        ]),
      );
    });

    it("forgets the checkout session from the address too", async () => {
      const { host } = page({
        strictCredits: { kind: "credits", balanceUsd: 25, usageBilled: false },
        query: { credits: "paid", session_id: "cs_test_1" },
      });

      await screen.findByRole("dialog", { name: "Turn on Strict?" });
      expect(host.route().query.credits).toBeUndefined();
      expect(host.route().query.session_id).toBeUndefined();
    });

    /** @scenario A paid address alone never turns Strict on */
    it("accepts and saves nothing when the admin closes the dialog", async () => {
      page({
        strictCredits: { kind: "credits", balanceUsd: 25, usageBilled: false },
        query: { credits: "paid" },
      });

      const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.setForScope).not.toHaveBeenCalled();
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });

    /** @scenario A paid address alone never turns Strict on */
    it("asks before saving even where the model is free, and saves nothing on Cancel", async () => {
      page({
        strictCredits: { kind: "credits", balanceUsd: 25, usageBilled: false },
        query: { credits: "paid" },
        free: true,
      });

      const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
      expect(api.setForScope).not.toHaveBeenCalled();
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.setForScope).not.toHaveBeenCalled();
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });

    /** @scenario Credits that have not landed yet are waited for, never bought again */
    it("says the credits will appear shortly and checks again, never offering Add credits", async () => {
      const { host } = page({ strictCredits: { kind: "empty" }, query: { credits: "paid" } });

      const dialog = await screen.findByRole("dialog", { name: "Turn on Strict?" });
      expect(dialog.textContent).toContain(
        "Payment received. Your credits will appear shortly; check again in a moment.",
      );
      expect(within(dialog).queryByRole("button", { name: "Add credits" })).toBeNull();
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Check again" }));

      expect(host.creditRefreshes).toBe(1);
      expect(host.navigations).toEqual([]);
      expect(api.setForScope).not.toHaveBeenCalled();
    });
  });

  describe("when billing's credits read failed", () => {
    /** @scenario A failed credits read keeps Strict waiting */
    it("says so in a banner and in the dialog, reads again on Try again, and saves nothing", async () => {
      const { host } = page({ strictCredits: { kind: "failed" } });

      const banner = screen.getByTestId("strict-credits-unreadable");
      expect(banner.textContent).toContain("We couldn't read your credit balance");
      await userEvent.setup().click(within(banner).getByRole("button", { name: "Try again" }));
      const dialog = await openTurnOnStrict();
      expect(dialog.textContent).toContain("We couldn't read your credit balance");
      await userEvent.setup().click(within(dialog).getByRole("button", { name: "Try again" }));

      expect(host.creditRefreshes).toBe(2);
      expect(api.setForScope).not.toHaveBeenCalled();
      expect(api.acceptPiiRedactionModel).not.toHaveBeenCalled();
    });
  });

  describe("when checkout returns to Data privacy as cancelled", () => {
    /** @scenario A cancelled checkout leaves Strict off */
    it("keeps the level and says nothing was charged", () => {
      page({ strictCredits: { kind: "empty" }, query: { credits: "cancelled" } });

      expect(screen.getByTestId("strict-credits-cancelled").textContent).toContain(
        "Checkout cancelled. Nothing was charged.",
      );
      expect(api.setForScope).not.toHaveBeenCalled();
    });
  });

  describe("when the organisation is on Strict paid from $24.16 of credits", () => {
    /** @scenario The Strict card shows what credits have left */
    it("says paid from credits with what is left on the Strict card", () => {
      api.snapshot = strictOn();
      page({ strictCredits: { kind: "credits", balanceUsd: 24.16, usageBilled: false } });

      expect(within(picker()).getByTestId("strict-credits-chip").textContent).toBe(
        "Paid from credits, $24.16 left",
      );
    });
  });

  describe("when a free organisation on Strict ran out of credits", () => {
    /** @scenario Credits that ran out put Strict back on the basic check */
    it("says so with Add credits and shows Strict on the rule-based check", async () => {
      api.snapshot = strictOn();
      const { host } = page({ strictCredits: { kind: "empty" } });

      const banner = screen.getByTestId("strict-credits-ran-out");
      expect(banner.textContent).toContain("Credits ran out. Strict is back on the basic check.");
      expect(
        within(picker()).getByText("Currently on rule-based (Presidio), no charge"),
      ).toBeInTheDocument();
      await userEvent.setup().click(within(banner).getByRole("button", { name: "Add credits" }));
      expect(host.navigations).toEqual(["/settings/subscription?credits=add&from=data_privacy"]);
    });
  });
});
