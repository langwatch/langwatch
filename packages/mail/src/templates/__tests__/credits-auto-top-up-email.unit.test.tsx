import { describe, expect, it } from "vitest";

import {
  creditsAutoTopUpEmailProps,
  creditsAutoTopUpEmailTemplate,
} from "../credits-auto-top-up-email.tsx";
import { renderMailTemplate } from "../registry.ts";

const renderFixture = async (name: string) => {
  const fixture = creditsAutoTopUpEmailTemplate.fixtures.find((each) => each.name === name);
  if (!fixture) throw new Error(`fixture missing: ${name}`);
  return renderMailTemplate(
    creditsAutoTopUpEmailTemplate,
    creditsAutoTopUpEmailProps.parse(fixture.props),
  );
};

describe("the credits auto top-up email", () => {
  describe("given auto top-up turned off after a declined card", () => {
    it("says nothing was charged and links to Add credits", async () => {
      const { subject, html } = await renderFixture("turned off, declined");

      expect(subject).toBe("Auto top-up is off for ACME");
      expect(html).toContain("The card was declined");
      expect(html).toContain("Nothing was charged.");
      expect(html).toContain("Credits you already bought still work.");
      expect(html).toContain("Add credits");
      expect(html).toContain("https://app.langwatch.ai/settings/subscription");
    });
  });

  describe("given auto top-up turned off after an unconfirmed payment", () => {
    it("says it was not confirmed within 7 days", async () => {
      const { html } = await renderFixture("turned off, not confirmed");

      expect(html).toContain("was not confirmed within 7 days");
    });
  });

  describe("given a bank asking the cardholder to confirm a top-up", () => {
    it("names the charge in its currency, the deadline and the pay link", async () => {
      const { subject, html } = await renderFixture("confirm payment in euros");

      expect(subject).toBe("Confirm your €21.25 + VAT auto top-up for ACME");
      expect(html).toContain("Auto top-up is paused until then.");
      expect(html).toContain("Confirm payment");
      expect(html).toContain("https://invoice.stripe.com/i/acct_1/test_1");
      expect(html).toContain("22 December 2026");
    });
  });

  describe("given the monthly limit is reached", () => {
    it("names the limit and the day it resumes", async () => {
      const { subject, html } = await renderFixture("limit reached");

      expect(subject).toBe("ACME reached its auto top-up limit for this month");
      expect(html).toContain("past the $100.00 monthly limit");
      expect(html).not.toContain("has added $100.00");
      expect(html).toContain("1 January 2027 (UTC)");
      expect(html).toContain("Manage auto top-up");
    });
  });
});
