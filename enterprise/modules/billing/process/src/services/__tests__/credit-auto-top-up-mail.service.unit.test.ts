/**
 * @vitest-environment node
 * Auto top-up's emails go to the organisation's admins and Billing members on an enabled
 * membership, each once (ADR-253 decision 13).
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryCreditsAutoTopUpEmailChannel } from "../../channels/memory/memory.credits-auto-top-up-email.channel.ts";
import type { BillingAccountFactsRepository } from "../../repositories/billing-account-facts.repository.ts";
import { CreditAutoTopUpMailService } from "../credit-auto-top-up-mail.service.ts";

const ORG = "org_acme";

/** Ana and Bo hold the admin role; Bo's membership is disabled; Cy is a Billing member. */
const ADDRESSES = new Map([
  ["user_ana", "ana@acme.test"],
  ["user_bo", "bo@acme.test"],
  ["user_cy", "cy@acme.test"],
]);
const ENABLED = new Set(["user_ana", "user_cy"]);

const organizations: Pick<
  BillingAccountFactsRepository,
  "findWithAdministrators" | "findMemberEmails"
> = {
  findWithAdministrators: async () => ({
    id: ORG,
    name: "Acme",
    sentPlanLimitAlert: null,
    administrators: [
      { userId: "user_ana", name: "Ana", email: "ana@acme.test" },
      { userId: "user_bo", name: "Bo", email: "bo@acme.test" },
    ],
  }),
  findMemberEmails: async ({ userIds }) =>
    userIds.flatMap((userId) => {
      const email = ADDRESSES.get(userId);
      return email && ENABLED.has(userId) ? [{ userId, email }] : [];
    }),
};

describe("CreditAutoTopUpMailService", () => {
  /** @scenario "Auto top-up emails skip an admin whose membership is disabled" */
  it("mails enabled admins and Billing members once each, never a disabled admin", async () => {
    const emails = MemoryCreditsAutoTopUpEmailChannel.create();
    const mail = CreditAutoTopUpMailService.create({
      organizations,
      billingMembers: { listBillingMembers: async () => [{ userId: "user_cy" }] },
      emails,
    });

    await mail.send({
      organizationId: ORG,
      email: {
        kind: "limit_reached",
        actionUrl: "https://app.langwatch.example/settings/subscription",
        monthlyLimitUsd: "$100.00",
        resumesOn: "1 January 2027",
      },
    });

    expect(emails.sent.map((sent) => sent.to)).toEqual(["ana@acme.test", "cy@acme.test"]);
    expect(emails.sent[0]?.email).toMatchObject({ organizationName: "Acme" });
  });

  /** @scenario "A pay link email that could not be sent goes with the next sweep" */
  it("fails when no recipient took the email, so the caller sends it again", async () => {
    const emails = MemoryCreditsAutoTopUpEmailChannel.create();
    emails.failWith(new Error("mail refused"));
    const mail = CreditAutoTopUpMailService.create({ organizations, emails });

    await expect(
      mail.send({
        organizationId: ORG,
        email: {
          kind: "turned_off",
          reason: "declined",
          actionUrl: "https://app.langwatch.example/settings/subscription",
          charge: "$25.00",
          creditUsd: "$25.00",
        },
      }),
    ).rejects.toThrow("Auto top-up email reached no recipient");
  });
});
