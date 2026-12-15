import { describe, expect, it } from "vitest";

import {
  creditPaymentFailedEmailProps,
  creditPaymentFailedEmailTemplate,
} from "../credit-payment-failed-email.tsx";
import { renderMailTemplate } from "../registry.ts";

const renderFixture = async (name: string) => {
  const fixture = creditPaymentFailedEmailTemplate.fixtures.find((each) => each.name === name);
  if (!fixture) throw new Error(`fixture missing: ${name}`);
  return renderMailTemplate(
    creditPaymentFailedEmailTemplate,
    creditPaymentFailedEmailProps.parse(fixture.props),
  );
};

describe("the failed credits payment email", () => {
  describe("given a bank payment for prepaid credits that failed after checkout", () => {
    /** @scenario "The failed credits payment email names the amount and links to Add credits" */
    it("names the amount, says no credits were added and links back to Add credits", async () => {
      const { subject, html } = await renderFixture("bank payment failed");

      expect(subject).toBe("Your payment of €10.29 for LangWatch credits did not go through");
      expect(html).toContain(
        "Your payment of €10.29 for prepaid credits for ACME did not go through, so no credits were added.",
      );
      expect(html).toContain("Please try again with Add credits on Plan &amp; billing.");
      expect(html).toContain("https://app.langwatch.ai/settings/subscription");
      expect(html).toContain("Add credits");
    });
  });
});
