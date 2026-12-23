// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import { describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../http.customer-io.channel.ts";

describe("the Customer.io person update", () => {
  describe("given a call Customer.io does not take", () => {
    /** @scenario "A person Customer.io refuses is skipped and the people after them are sent" */
    it.each([
      { answer: "a 400", respond: async () => new Response("a@b.example", { status: 400 }) },
      { answer: "no answer", respond: () => Promise.reject(new Error("timed out")) },
    ])("on $answer rejects and leaves the logging to its caller", async ({ respond }) => {
      // Injected: with isolate off, a module mock misses a channel another file already loaded.
      const logError = vi.fn();
      const channel = HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "sk_test" },
        fetchFn: vi.fn<typeof fetch>(respond),
        logger: { error: logError },
      });

      await expect(
        channel.updatePersonOrThrow({ userId: "refused", traits: { email_verified: true } }),
      ).rejects.toThrow("Customer.io /api/v1/customers failed");

      expect(logError).not.toHaveBeenCalled();
    });

    it("still logs one line for a batch, on the injected logger", async () => {
      const logError = vi.fn();
      const channel = HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "sk_test" },
        fetchFn: vi.fn<typeof fetch>(async () => new Response("refused", { status: 400 })),
        logger: { error: logError },
      });

      await expect(channel.batchOrThrow([])).rejects.toThrow("Customer.io /batch failed");

      expect(logError).toHaveBeenCalledOnce();
    });
  });
});
