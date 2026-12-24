import { describe, expect, it } from "vitest";

import { TestMailer } from "../../__tests__/mailer.test-double.ts";
import type { EmailContent } from "../../email-sender.ts";
import { sendCliSignInNoticeEmail } from "../cli-sign-in-notice-email.tsx";

class RecordingMailer extends TestMailer {
  readonly sent: EmailContent[] = [];

  override async send(content: EmailContent): Promise<unknown> {
    this.sent.push(content);
    return undefined;
  }
}

const notice = {
  to: "morgan@acme.example",
  appName: "Laze",
  requestedFromAddress: "198.51.100.20",
  requestedFromCountry: "NL",
  approvedAtMs: Date.UTC(2026, 11, 4, 11, 42),
  reaches: ["Checkout agent project in Acme"],
  reachesLaterOrganizations: false,
  devicesUrl: "https://app.langwatch.ai/coding-agents/configure?tab=devices",
};

describe("sendCliSignInNoticeEmail", () => {
  describe("when a person approves a sign-in request", () => {
    /** @scenario "An approved device sign-in tells the person where it came from and how to undo it" */
    it("names the claimed app, the address, the country, the time, the reach and the devices link", async () => {
      const mailer = new RecordingMailer();

      await sendCliSignInNoticeEmail({ mailer, ...notice });

      const [content] = mailer.sent;
      expect(content?.to).toBe("morgan@acme.example");
      expect(content?.subject).toBe("A device was signed in to your LangWatch account");
      expect(content?.html).toContain("The request said it came from Laze.");
      expect(content?.html).toContain("198.51.100.20");
      expect(content?.html).toContain("Netherlands (NL)");
      expect(content?.html).toContain("4 Dec 2026, 11:42 UTC");
      expect(content?.html).toContain("Checkout agent project in Acme");
      expect(content?.html).toContain(
        "https://app.langwatch.ai/coding-agents/configure?tab=devices",
      );
    });

    it("says a login for every organization also reaches the ones joined later", async () => {
      const mailer = new RecordingMailer();

      await sendCliSignInNoticeEmail({
        mailer,
        ...notice,
        appName: "LangWatch CLI",
        reaches: ["Acme", "Acme Labs"],
        reachesLaterOrganizations: true,
      });

      expect(mailer.sent[0]?.html).toContain(
        "Acme, Acme Labs, and any organization you join later",
      );
    });

    it("says Unknown where the address or the country was not resolved", async () => {
      const mailer = new RecordingMailer();

      await sendCliSignInNoticeEmail({
        mailer,
        ...notice,
        requestedFromAddress: null,
        requestedFromCountry: null,
      });

      expect(mailer.sent[0]?.html.match(/Unknown/g)).toHaveLength(2);
    });
  });
});
