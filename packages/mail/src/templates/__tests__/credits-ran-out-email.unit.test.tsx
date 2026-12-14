import { describe, expect, it } from "vitest";

import { creditsRanOutEmailProps, creditsRanOutEmailTemplate } from "../credits-ran-out-email.tsx";
import { renderMailTemplate } from "../registry.ts";

const renderFixture = async (name: string) => {
  const fixture = creditsRanOutEmailTemplate.fixtures.find((each) => each.name === name);
  if (!fixture) throw new Error(`fixture missing: ${name}`);
  return renderMailTemplate(
    creditsRanOutEmailTemplate,
    creditsRanOutEmailProps.parse(fixture.props),
  );
};

describe("the credits ran out email", () => {
  describe("given an organisation whose prepaid credits are used up", () => {
    /** @scenario "The credits ran out email says Strict is back on the basic check and links to Add credits" */
    it("says Strict is on the basic check, nothing is charged, and links to Plan & billing", async () => {
      const { subject, html } = await renderFixture("credits ran out");

      expect(subject).toBe("ACME's credits ran out");
      expect(html).toContain(
        "ACME has used all its prepaid credits, so Strict PII checks are back on the basic check.",
      );
      expect(html).toContain("Add credits to put Strict back on the PII Redaction Model.");
      expect(html).toContain("https://app.langwatch.ai/settings/subscription");
      expect(html).toContain("Nothing is charged until you add credits.");
    });
  });
});
