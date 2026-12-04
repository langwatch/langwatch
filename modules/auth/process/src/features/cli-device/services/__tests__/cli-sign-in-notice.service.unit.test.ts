/**
 * The mail a person gets after approving a device sign-in.
 * @see specs/ai-governance/cli-onboarding/device-approval-requester.feature
 */
import { describe, expect, it } from "vitest";

import {
  type CliSignInNoticeMail,
  CliSignInNoticeMailChannel,
} from "../../../../channels/cli-sign-in-notice-mail.channel.ts";
import type { CliSignInNotice } from "../cli-device-flow.service.ts";
import { CliSignInNoticeService } from "../cli-sign-in-notice.service.ts";

class RecordingMail extends CliSignInNoticeMailChannel {
  readonly sent: CliSignInNoticeMail[] = [];

  constructor(private readonly failure: Error | null = null) {
    super();
  }

  async sendNotice(input: CliSignInNoticeMail): Promise<void> {
    if (this.failure) throw this.failure;
    this.sent.push(input);
  }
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
    it("names the claimed app and links to the signed-in devices page", async () => {
      const mail = new RecordingMail();
      const service = CliSignInNoticeService.create({
        mail,
        publicBaseUrl: () => "https://app.test/",
        reportError: () => {
          throw new Error("nothing should fail");
        },
      });

      await service.notice(notice);

      expect(mail.sent).toEqual([
        {
          to: "bob@example.test",
          appName: "Laze",
          requestedFromAddress: "203.0.113.7",
          requestedFromCountry: "NL",
          approvedAtMs: 1_796_380_920_000,
          reaches: ["Shared project in Acme"],
          reachesLaterOrganizations: false,
          devicesUrl: "https://app.test/coding-agents/configure?tab=devices",
        },
      ]);
    });

    it("names the LangWatch CLI when the request named no app", async () => {
      const mail = new RecordingMail();
      const service = CliSignInNoticeService.create({
        mail,
        publicBaseUrl: () => "https://app.test",
        reportError: () => {},
      });

      await service.notice({ ...notice, client: null, credentialType: "device_session" });

      expect(mail.sent[0]?.appName).toBe("LangWatch CLI");
    });
  });

  describe("when the mail fails", () => {
    /** @scenario a notice that fails to send never fails the approval */
    it("reports the failure and resolves", async () => {
      const failure = new Error("mail down");
      const reported: unknown[] = [];
      const service = CliSignInNoticeService.create({
        mail: new RecordingMail(failure),
        publicBaseUrl: () => "https://app.test",
        reportError: (error) => reported.push(error),
      });

      await expect(service.notice(notice)).resolves.toBeUndefined();
      expect(reported).toEqual([failure]);
    });
  });
});
