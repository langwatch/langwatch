// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import { describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../http.customer-io.channel.ts";

const logError = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: logError, debug: vi.fn() }),
}));

describe("the Customer.io person update", () => {
  describe("given a call Customer.io does not take", () => {
    /** @scenario "A person Customer.io refuses is skipped and the people after them are sent" */
    it.each([
      { answer: "a 400", respond: async () => new Response("a@b.example", { status: 400 }) },
      { answer: "no answer", respond: () => Promise.reject(new Error("timed out")) },
    ])("on $answer rejects and leaves the logging to its caller", async ({ respond }) => {
      const channel = HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "sk_test" },
        fetchFn: vi.fn<typeof fetch>(respond),
      });

      await expect(
        channel.updatePersonOrThrow({ userId: "refused", traits: { email_verified: true } }),
      ).rejects.toThrow("Customer.io /api/v1/customers failed");

      expect(logError).not.toHaveBeenCalled();
    });
  });
});
