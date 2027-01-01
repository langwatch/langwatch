/**
 * @see specs/observability/ai-error-content.feature
 * @see enterprise/modules/billing/specs/stripe-webhook.feature
 */
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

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
          isLiveMode: () => false,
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

/** The level name of every line the receipt wrote. */
async function refusalLevels(signature: string | undefined): Promise<string[]> {
  const service = StripeWebhookReceiptService.create(
    createApiFixture<StripeWebhookEvents>({
      dispatchesEvents: () => true,
      hasSigningSecret: () => true,
      isLiveMode: () => false,
      constructEvent: ({ rawBody, signature: header }) =>
        Stripe.webhooks.constructEvent(Buffer.from(rawBody), header, "not-a-real-secret"),
    }),
  );
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

  await expect(
    service.receiveStripeWebhook({ rawBody: Buffer.from("{}"), signature }),
  ).rejects.toMatchObject({ status: 400 });
  const lines = stdout.mock.calls.map(([chunk]) => String(chunk));
  stdout.mockRestore();

  return lines
    .filter((line) => line.includes("[stripeWebhook]"))
    .map((line) => z.object({ level: z.string() }).parse(JSON.parse(line)).level);
}

describe("given a delivery the sender got wrong", () => {
  describe("when it carries no signature", () => {
    /** @scenario "A refused delivery logs a warning, not an error" */
    it("logs the refusal at warn level", async () => {
      expect(await refusalLevels(void 0)).toEqual(["warn"]);
    });
  });

  describe("when its signature does not match", () => {
    /** @scenario "A refused delivery logs a warning, not an error" */
    it("logs the refusal at warn level", async () => {
      expect(await refusalLevels(`t=1,v1=${MARKER}`)).toEqual(["warn"]);
    });
  });
});
