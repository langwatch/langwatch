/** @see specs/observability/ai-error-content.feature */
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import {
  StripeWebhookReceiptService,
  type StripeWebhookEvents,
} from "../billing-stripe-webhook-receipt.service.ts";

/** The application's logger with its filter, at a level that writes every line. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "debug" }) };
});

const MARKER = "zq7marka";

describe("given a Stripe delivery whose signature does not match", () => {
  describe("when it is received", () => {
    /** @scenario "An error that keeps a request or a storage address is logged without it" */
    it("logs the refusal without the body or the signature", async () => {
      const service = StripeWebhookReceiptService.create(
        createApiFixture<StripeWebhookEvents>({
          dispatchesEvents: () => true,
          hasSigningSecret: () => true,
          constructEvent: ({ rawBody, signature }) =>
            Stripe.webhooks.constructEvent(Buffer.from(rawBody), signature, "not-a-real-secret"),
        }),
      );
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

      await expect(
        service.receiveStripeWebhook({
          rawBody: Buffer.from(JSON.stringify({ email: MARKER })),
          signature: `t=1,v1=${MARKER}`,
        }),
      ).rejects.toMatchObject({ status: 400 });
      const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      stdout.mockRestore();

      expect(written).toContain("Failed to construct event");
      expect(written).toContain("StripeSignatureVerificationError");
      expect(written).not.toContain(MARKER);
    });
  });
});
