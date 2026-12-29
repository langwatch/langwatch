import { LicenseAlreadyRegisteredError } from "@langwatch/enterprise-licensing-contract";
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import {
  LicensePurchaseService,
  type LicenseEmailDelivery,
  type LicenseFeaturesResolver,
  type LicenseGenerator,
  type LicensePurchaseDelivery,
  type PurchasedCheckout,
} from "../../features/license-purchase/services/license-purchase.service.ts";
import { MemoryLicenseRenewalClaimRepository } from "../../repositories/memory/memory.license-renewal-claim.repository.ts";
import type { BillingErrorReporter } from "../billing-error-reporter.service.ts";

/**
 * Spec: enterprise/modules/billing/specs/stripe-webhook.feature
 */

/** The application's logger with its filter, at a level that writes every line. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "debug" }) };
});

function checkoutSession(
  paymentStatus: PurchasedCheckout["payment_status"] = "paid",
): PurchasedCheckout {
  return {
    id: "cs_1",
    payment_status: paymentStatus,
    subscription: "sub_1",
    customer_details: { email: "buyer@acme.example", name: "Acme Corp" },
    amount_total: 99_900,
    currency: "usd",
  };
}

/** The provider holding the one seat the checkout bought. */
function purchasedSeats(): MemoryStripeSubscriptionsChannel {
  const stripeSubscriptions = MemoryStripeSubscriptionsChannel.create();
  stripeSubscriptions.seedCheckoutLineItems({
    checkoutSessionId: "cs_1",
    lineItems: [{ priceId: null, quantity: 1 }],
  });
  return stripeSubscriptions;
}

function composeService(licenseFeatures?: LicenseFeaturesResolver) {
  const sendLicenseEmail = vi.fn<(delivery: LicenseEmailDelivery) => Promise<undefined>>(
    async () => undefined,
  );
  const notifyLicensePurchase = vi.fn(async () => undefined);
  /** The registry refuses a key it already holds, as licensing's writer does. */
  const registry = new Set<string>();
  const recordLicense = vi.fn<(license: { licenseKey: string }) => Promise<undefined>>(
    async ({ licenseKey }) => {
      if (registry.has(licenseKey)) throw new LicenseAlreadyRegisteredError();
      registry.add(licenseKey);
      return undefined;
    },
  );
  const delivery: LicensePurchaseDelivery = {
    recordLicense,
    sendLicenseEmail,
    notifyLicensePurchase,
  };
  let signed = 0;
  const generate = vi.fn<LicenseGenerator["generate"]>(async () => {
    signed += 1;
    return {
      licenseKey: `key_${signed}`,
      licenseData: {
        licenseId: `lic_${signed}`,
        plan: { type: "ACCELERATE" },
        expiresAt: "2027-01-01T00:00:00.000Z",
        organizationName: "Acme Corp",
      },
    };
  });
  const generateLicense: LicenseGenerator = { generate };
  const claims = MemoryLicenseRenewalClaimRepository.create();
  const capture = vi.fn<BillingErrorReporter["capture"]>();
  const errorReporter = createApiFixture<BillingErrorReporter>({ capture });
  const service = LicensePurchaseService.create({
    delivery,
    generateLicense,
    claims,
    errorReporter,
    ...(licenseFeatures ? { licenseFeatures } : {}),
  });
  return {
    service,
    sendLicenseEmail,
    recordLicense,
    generate,
    claims,
    registry,
    capture,
  };
}

describe("LicensePurchaseService", () => {
  describe("when the issued tier is on the self-serve ladder", () => {
    /** @scenario "A licence checkout links what the issued tier unlocks" */
    it("passes a self-serve unlocked-features link to the mail", async () => {
      const licenseFeatures = {
        find: vi.fn(async () => ({
          kind: "self_serve" as const,
          url: "https://app.langwatch.ai/pricing",
        })),
      };
      const { service, sendLicenseEmail } = composeService(licenseFeatures);

      await service.handle({
        checkoutSession: checkoutSession(),
        stripeSubscriptions: purchasedSeats(),
      });

      expect(licenseFeatures.find).toHaveBeenCalledWith({ planType: "ACCELERATE" });
      expect(sendLicenseEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          unlockedFeatures: { kind: "self_serve", url: "https://app.langwatch.ai/pricing" },
        }),
      );
    });
  });

  describe("when the tier resolves to account-managed terms", () => {
    /** @scenario "A licence checkout for a negotiated tier names the account team" */
    it("passes an account-team contact to the mail", async () => {
      const licenseFeatures = {
        find: vi.fn(async () => ({
          kind: "account_team" as const,
          contactUrl: "https://langwatch.ai/contact",
        })),
      };
      const { service, sendLicenseEmail } = composeService(licenseFeatures);

      await service.handle({
        checkoutSession: checkoutSession(),
        stripeSubscriptions: purchasedSeats(),
      });

      expect(sendLicenseEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          unlockedFeatures: { kind: "account_team", contactUrl: "https://langwatch.ai/contact" },
        }),
      );
    });
  });

  describe("when the deployment composed no catalogue resolver", () => {
    /** @scenario "A licence checkout with no catalogue composed sends without the link" */
    it("sends the licence mail without unlocked features", async () => {
      const { service, sendLicenseEmail } = composeService();

      await service.handle({
        checkoutSession: checkoutSession(),
        stripeSubscriptions: purchasedSeats(),
      });

      const sent = sendLicenseEmail.mock.calls[0]?.[0];
      expect(sent?.unlockedFeatures).toBeUndefined();
    });
  });

  describe("when the same paid checkout completes twice", () => {
    /** @scenario "A licence checkout delivered twice mints and mails one licence" */
    it("signs, records and mails one licence", async () => {
      const { service, generate, recordLicense, sendLicenseEmail } = composeService();
      const stripeSubscriptions = purchasedSeats();

      await service.handle({ checkoutSession: checkoutSession(), stripeSubscriptions });
      await service.handle({ checkoutSession: checkoutSession(), stripeSubscriptions });

      expect(generate).toHaveBeenCalledTimes(1);
      expect(recordLicense).toHaveBeenCalledTimes(1);
      expect(sendLicenseEmail).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the signed licence cannot be kept on the claim the first time", () => {
    /** @scenario "A licence checkout whose claim write fails once still yields one licence" */
    it("records and mails one licence on the retry", async () => {
      const { service, claims, registry, sendLicenseEmail } = composeService();
      const reset = new Error("connection reset");
      vi.spyOn(claims, "recordIssued").mockRejectedValueOnce(reset);
      const stripeSubscriptions = purchasedSeats();

      await expect(
        service.handle({ checkoutSession: checkoutSession(), stripeSubscriptions }),
      ).rejects.toBe(reset);
      expect(registry.size).toBe(0);
      expect(sendLicenseEmail).not.toHaveBeenCalled();

      await service.handle({ checkoutSession: checkoutSession(), stripeSubscriptions });

      expect([...registry]).toEqual([sendLicenseEmail.mock.calls[0]?.[0].licenseKey]);
      expect(sendLicenseEmail).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the licence is recorded but its mail fails once", () => {
    /** @scenario "A licence checkout whose mail fails after recording mails the same licence on retry" */
    it("mails the same licence on the retry, held once by the registry", async () => {
      const { service, generate, registry, sendLicenseEmail, capture } = composeService();
      const unavailable = new Error("mail provider unavailable");
      sendLicenseEmail.mockRejectedValueOnce(unavailable);
      const stripeSubscriptions = purchasedSeats();

      await expect(
        service.handle({ checkoutSession: checkoutSession(), stripeSubscriptions }),
      ).rejects.toBe(unavailable);
      await service.handle({ checkoutSession: checkoutSession(), stripeSubscriptions });

      expect(generate).toHaveBeenCalledTimes(1);
      expect([...registry]).toEqual(["key_1"]);
      expect(sendLicenseEmail.mock.calls.map(([sent]) => sent.licenseKey)).toEqual([
        "key_1",
        "key_1",
      ]);
      expect(capture).not.toHaveBeenCalled();
    });
  });

  describe("when the checkout completes with its payment still pending", () => {
    /** @scenario "An unpaid licence checkout mints nothing until its payment succeeds" */
    it("mints nothing until the session reads paid, then one licence", async () => {
      const { service, generate, sendLicenseEmail } = composeService();
      const stripeSubscriptions = purchasedSeats();

      await service.handle({ checkoutSession: checkoutSession("unpaid"), stripeSubscriptions });

      expect(generate).not.toHaveBeenCalled();
      expect(sendLicenseEmail).not.toHaveBeenCalled();

      await service.handle({ checkoutSession: checkoutSession("paid"), stripeSubscriptions });

      expect(generate).toHaveBeenCalledTimes(1);
      expect(sendLicenseEmail).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the checkout completes with nothing to pay", () => {
    /** @scenario "A licence checkout that needed no payment mints nothing and warns" */
    it("mints nothing and logs a warning naming the checkout", async () => {
      const { service, generate, sendLicenseEmail } = composeService();
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

      const outcome = await service.handle({
        checkoutSession: checkoutSession("no_payment_required"),
        stripeSubscriptions: purchasedSeats(),
      });
      const lines = stdout.mock.calls.map(([chunk]) => String(chunk));
      stdout.mockRestore();

      expect(outcome).toBe("not_paid");
      expect(generate).not.toHaveBeenCalled();
      expect(sendLicenseEmail).not.toHaveBeenCalled();
      const logged = lines
        .filter((line) => line.includes("[licensePurchaseHandler]"))
        .map((line) =>
          z.object({ level: z.string(), checkoutSessionId: z.string() }).parse(JSON.parse(line)),
        );
      expect(logged).toEqual([{ level: "warn", checkoutSessionId: "cs_1" }]);
    });
  });
});
