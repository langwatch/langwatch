import { createTestLogger } from "@langwatch/test-harness";
/** @see modules/auth/specs/recent-sign-in.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { PasskeyChangeMailChannel } from "../../channels/passkey-change-mail.channel.ts";
import type { PasskeyRepository } from "../../repositories/passkey.repository.ts";
import { PasskeyChangeNoticeService } from "../passkey-change-notice.service.ts";

/** A mail delivery that is down. */
class FailingMail extends PasskeyChangeMailChannel {
  async sendPasskeyChange(): Promise<void> {
    throw new Error("mail delivery is down");
  }
}

describe("PasskeyChangeNoticeService", () => {
  describe("when the mail delivery fails", () => {
    /** @scenario "A passkey change notice that cannot be sent leaves the change standing" */
    it("logs the failure and returns to the caller without an error", async () => {
      const { logger, lines } = createTestLogger();
      const notices = PasskeyChangeNoticeService.create({
        mail: new FailingMail(),
        users: createApiFixture<UserApi>({
          findById: async () => ({ id: "user-1", email: "holder@company.test" }) as never,
        }),
        passkeys: createApiFixture<Pick<PasskeyRepository, "findById">>(),
        publicBaseUrl: "https://app.langwatch.test",
        logger,
      });

      await expect(
        notices.notify({ userId: "user-1", change: "added", passkeyName: null }),
      ).resolves.toBeUndefined();
      expect(lines.findLine("error", "could not email the account owner")).toBeDefined();
    });
  });
});
