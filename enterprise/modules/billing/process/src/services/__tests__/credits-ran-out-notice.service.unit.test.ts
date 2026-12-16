// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The one "credits ran out" email per newest purchase (ADR-250, M1).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryCreditsRanOutEmailChannel } from "../../channels/memory/memory.credits-ran-out-email.channel.ts";
import type { BillingAccountFactsRepository } from "../../repositories/billing-account-facts.repository.ts";
import { CreditsRanOutNoticeService } from "../credits-ran-out-notice.service.ts";
import { creditsWorld, USAGE_BILLED } from "./credit-balance.fixture.ts";

const NOW_MS = Date.UTC(2026, 2, 15, 12);
const DAY_MS = 86_400_000;
const ORG = { organizationId: "org_1" };

const organizations: Pick<
  BillingAccountFactsRepository,
  "findWithAdministrators" | "findMemberEmails"
> = {
  findWithAdministrators: async (id) => ({
    id,
    name: "ACME",
    sentPlanLimitAlert: null,
    administrators: [{ userId: "user_admin", name: "Ana", email: "admin@acme.test" }],
  }),
  findMemberEmails: async ({ userIds }) =>
    userIds.includes("user_billing")
      ? [{ userId: "user_billing", email: "billing@acme.test" }]
      : [],
};

function noticeWorld({
  released = true,
  usageBilled = false,
  autoTopUpOn = false as boolean | "unreadable",
} = {}) {
  const hook = { ranOut: async (_input: { organizationId: string }) => {} };
  const autoTopUp = { on: autoTopUpOn };
  const world = creditsWorld({
    nowMs: NOW_MS,
    ...(usageBilled ? { lookup: USAGE_BILLED } : {}),
    ranOut: (input) => hook.ranOut(input),
  });
  const emails = MemoryCreditsRanOutEmailChannel.create();
  const notice = CreditsRanOutNoticeService.create({
    purchases: world.purchases,
    organizations,
    billingMembers: { listBillingMembers: async () => [{ userId: "user_billing" }] },
    emails,
    released: async () => released,
    autoTopUpOn: async () => {
      if (autoTopUp.on === "unreadable") throw new Error("agreements unreadable");
      return autoTopUp.on;
    },
    publicBaseUrl: "https://app.langwatch.example",
  });
  hook.ranOut = (input) => notice.noticeIfDue(input);
  return { ...world, emails, autoTopUp };
}

describe("CreditsRanOutNoticeService", () => {
  describe("given an organisation with no monthly plan whose $5 of credits are used up", () => {
    /** @scenario "An organisation whose credits ran out is emailed once" */
    it("emails its admins and Billing members once, however often billing answers who pays", async () => {
      const world = noticeWorld();
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 5 });

      await world.credits.noticeRanOut(ORG);
      await world.credits.noticeRanOut(ORG);

      expect(world.emails.sent).toEqual([
        {
          to: "admin@acme.test",
          email: {
            organizationName: "ACME",
            actionUrl: "https://app.langwatch.example/settings/subscription",
          },
        },
        {
          to: "billing@acme.test",
          email: {
            organizationName: "ACME",
            actionUrl: "https://app.langwatch.example/settings/subscription",
          },
        },
      ]);
      const [purchase] = await world.purchases.findByOrganization(ORG);
      expect(purchase?.depletionNoticeSentAt).not.toBeNull();
    });
  });

  describe("given the first purchase's email went and a second purchase runs out", () => {
    /** @scenario "A new purchase that runs out is emailed again" */
    it("sends one more email, for the newest purchase", async () => {
      const world = noticeWorld();
      await world.buy({ usd: 5, atMs: NOW_MS - 10 * DAY_MS });
      world.spend({ requestId: "r1", atMs: NOW_MS - 9 * DAY_MS, usd: 5 });
      await world.credits.noticeRanOut(ORG);
      await world.buy({ usd: 10, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "r2", atMs: NOW_MS - 4 * DAY_MS, usd: 10 });

      await world.credits.noticeRanOut(ORG);
      await world.credits.noticeRanOut(ORG);

      expect(world.emails.sent.filter((each) => each.to === "admin@acme.test")).toHaveLength(2);
    });
  });

  describe("when nobody should be told", () => {
    /** @scenario "No credits ran out email goes where the bill pays or nothing was bought" */
    it.each([
      { case: "a monthly plan whose credits are used up", usageBilled: true, buys: true },
      { case: "an organisation that never bought", usageBilled: false, buys: false },
      { case: "credits not released", usageBilled: false, buys: true, released: false },
    ])("sends nothing for $case", async ({ usageBilled, buys, released = true }) => {
      const world = noticeWorld({ usageBilled, released });
      if (buys) {
        await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
        world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 5 });
      }

      await world.credits.noticeRanOut(ORG);

      expect(world.emails.sent).toEqual([]);
    });
  });

  describe("given used-up credits and a read of who pays alone", () => {
    /** @scenario "Reading who pays sends no email" */
    it("answers none and sends nothing", async () => {
      const world = noticeWorld();
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 5 });

      await expect(world.credits.getCreditPayer(ORG)).resolves.toMatchObject({ payer: "none" });

      expect(world.emails.sent).toEqual([]);
    });
  });

  describe("when the email cannot be sent", () => {
    it("resolves without throwing", async () => {
      const world = noticeWorld();
      world.emails.failWith(new Error("mail is down"));
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 5 });

      await expect(world.credits.noticeRanOut(ORG)).resolves.toBeUndefined();
    });
  });

  describe("given auto top-up is on and the credits still ran out", () => {
    /** @scenario "The credits ran out email says auto top-up could not add credits when it is on" */
    it("tells the admins auto top-up could not add credits, never that nothing is charged", async () => {
      const world = noticeWorld({ autoTopUpOn: true });
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 5 });

      await world.credits.noticeRanOut(ORG);

      expect(world.emails.sent.map((sent) => sent.email.autoTopUpOn)).toEqual([true, true]);
    });
  });

  describe("given the auto top-up read fails", () => {
    /** @scenario "A failed auto top-up read keeps the credits ran out email for the next try" */
    it("claims nothing, so the next refusal sends the email once the read recovers", async () => {
      const world = noticeWorld({ autoTopUpOn: "unreadable" });
      await world.buy({ usd: 5, atMs: NOW_MS - 5 * DAY_MS });
      world.spend({ requestId: "r1", atMs: NOW_MS - 4 * DAY_MS, usd: 5 });

      await world.credits.noticeRanOut(ORG);
      expect(world.emails.sent).toEqual([]);

      world.autoTopUp.on = true;
      await world.credits.noticeRanOut(ORG);
      expect(world.emails.sent.map((sent) => sent.email.autoTopUpOn)).toEqual([true, true]);
    });
  });
});
