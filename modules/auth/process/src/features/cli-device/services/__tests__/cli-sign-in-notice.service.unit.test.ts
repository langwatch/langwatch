/**
 * The mail a person gets after approving a device sign-in.
 * @see specs/ai-governance/cli-onboarding/device-approval-requester.feature
 */
import type { EmailContent, MailSender } from "@langwatch/mail";
import { describe, expect, it } from "vitest";

import { SesCliSignInNoticeMailChannel } from "../../../../channels/ses/ses.cli-sign-in-notice-mail.channel.ts";
import type { CliSignInNotice } from "../cli-device-flow.service.ts";
import { CliSignInNoticeService } from "../cli-sign-in-notice.service.ts";

/** The mail edge: what the real channel and template hand the sender. */
function recordingSender(failure: Error | null = null): MailSender & { sent: EmailContent[] } {
  const sent: EmailContent[] = [];
  return {
    sent,
    send: async (content) => {
      if (failure) throw failure;
      sent.push(content);
    },
  };
}

function serviceOver(sender: MailSender, reportError: (error: unknown) => void) {
  return CliSignInNoticeService.create({
    mail: SesCliSignInNoticeMailChannel.create({ mailer: sender }),
    publicBaseUrl: () => "https://app.test/",
    reportError,
  });
}

const notice: CliSignInNotice = {
  email: "bob@example.test",
  client: "laze",
  credentialType: "project_api_key",
  requester: { address: "203.0.113.7", country: "NL" },
  approvedAtMs: 1_796_380_920_000,
  reaches: ["Shared project in Acme"],
  reachesLaterOrganizations: false,
};

describe("CliSignInNoticeService", () => {
  describe("when an approval is told to the approver", () => {
    /** @scenario the notice links to the signed-in devices page */
    it("mails the claimed app, the address and the signed-in devices page", async () => {
      const sender = recordingSender();
      const service = serviceOver(sender, (error) => {
        throw error;
      });

      await service.notice(notice);

      expect(sender.sent).toHaveLength(1);
      const [mail] = sender.sent;
      expect(mail?.to).toBe("bob@example.test");
      expect(mail?.subject).toBe("A device was signed in to your LangWatch account");
      expect(mail?.html).toContain("Laze");
      expect(mail?.html).toContain("203.0.113.7");
      expect(mail?.html).toContain("Shared project in Acme");
      expect(mail?.html).toContain("https://app.test/coding-agents/configure?tab=devices");
    });

    it("names the LangWatch CLI when the request named no app", async () => {
      const sender = recordingSender();
      const service = serviceOver(sender, (error) => {
        throw error;
      });

      await service.notice({ ...notice, client: null, credentialType: "device_session" });

      expect(sender.sent[0]?.html).toContain("LangWatch CLI");
    });
  });

  describe("when the mail fails", () => {
    /** @scenario a notice that fails to send never fails the approval */
    it("reports the failure and resolves", async () => {
      const failure = new Error("mail down");
      const reported: unknown[] = [];
      const service = serviceOver(recordingSender(failure), (error) => reported.push(error));

      await expect(service.notice(notice)).resolves.toBeUndefined();
      expect(reported).toEqual([failure]);
    });
  });
});
