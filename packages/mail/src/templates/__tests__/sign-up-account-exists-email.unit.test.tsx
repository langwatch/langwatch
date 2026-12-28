import { describe, expect, it } from "vitest";

import { TestMailer } from "../../__tests__/mailer.test-double.ts";
import type { EmailContent } from "../../email-sender.ts";
import { sendSignUpAccountExistsEmail } from "../sign-up-account-exists-email.tsx";

/** Keeps what it was handed, so the assertion reads the envelope the provider would send. */
class RecordingMailer extends TestMailer {
  readonly sent: EmailContent[] = [];

  override async send(content: EmailContent): Promise<unknown> {
    this.sent.push(content);
    return undefined;
  }
}

describe("sendSignUpAccountExistsEmail", () => {
  describe("when a sign-up names an address that already has an account", () => {
    /** @scenario "A sign-up for an address with an account mails a way in, not a link" */
    it("mails the address a sign-in link and a reset link, and says nothing was created", async () => {
      const mailer = new RecordingMailer();

      await sendSignUpAccountExistsEmail({
        mailer,
        email: "morgan@acme.example",
        signInUrl: "https://app.langwatch.ai/auth/signin",
        resetPasswordUrl: "https://app.langwatch.ai/auth/forgot-password",
      });

      expect(mailer.sent).toHaveLength(1);
      const [content] = mailer.sent;
      expect(content?.to).toBe("morgan@acme.example");
      expect(content?.subject).toBe("You already have a LangWatch account");
      expect(content?.html).toContain('href="https://app.langwatch.ai/auth/signin"');
      expect(content?.html).toContain('href="https://app.langwatch.ai/auth/forgot-password"');
      expect(content?.html).toContain("no new one was made");
      expect(content?.html).not.toContain("verify=");
      expect(content?.html).not.toContain("Confirm");
    });
  });
});
