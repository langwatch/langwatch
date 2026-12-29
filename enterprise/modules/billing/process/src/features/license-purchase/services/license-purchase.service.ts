import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";
import type Stripe from "stripe";

import type { StripeSubscriptionsChannel } from "../../../channels/stripe-subscriptions.channel.ts";
import type { LicenseRenewalClaimRepository } from "../../../repositories/license-renewal-claim.repository.ts";
import {
  NullBillingErrorReporter,
  type BillingErrorReporter,
} from "../../../services/billing-error-reporter.service.ts";

const logger = createLogger("langwatch:billing:licensePurchaseHandler");

export type GeneratedLicense = {
  licenseKey: string;
  licenseData: {
    licenseId: string;
    plan: { type: string };
    expiresAt: string;
    organizationName: string;
  };
};

/** Signs a purchased licence; the signing key lives inside the generator the process built. */
export abstract class LicenseGenerator {
  abstract generate(input: {
    organizationName: string;
    email: string;
    maxMembers: number;
    /** Absent signs the licensing default term from now. */
    expiresAt?: Instant;
  }): Promise<GeneratedLicense>;
}

/** What a licence unlocks; shaped for licenseEmailProps.unlockedFeatures. */
export type LicenseUnlockedFeatures =
  | { kind: "self_serve"; url: string }
  | { kind: "account_team"; contactUrl: string };

export type LicenseEmailDelivery = {
  email: string;
  licenseKey: string;
  planType: string;
  maxMembers: number;
  expiresAt: string;
  organizationName: string;
  /**
   * What this licence unlocks, resolved for the tier it was issued on. Absent
   * when the deployment composed no catalogue to resolve it from — the mail
   * still sends, without the link.
   */
  unlockedFeatures?: LicenseUnlockedFeatures;
};

/**
 * Where a licence's tier can send its buyer, resolved from the plan
 * catalogue. A plain structural type, not an import of
 * `PlanNextStepService` — this package composes the resolver.
 */
export type LicenseFeaturesResolver = {
  find(input: { planType: string }): Promise<LicenseUnlockedFeatures | undefined>;
};

export type LicensePurchaseNotification = {
  buyerEmail: string;
  planType: string;
  seats: number;
  amountPaid: number;
  currency: string;
};

export abstract class LicensePurchaseDelivery {
  /** Writes the minted license to the license registry (ADR-156), source PURCHASE. */
  abstract recordLicense(input: { licenseKey: string }): Promise<void>;

  abstract sendLicenseEmail(input: LicenseEmailDelivery): Promise<void>;

  abstract notifyLicensePurchase(input: LicensePurchaseNotification): Promise<void>;
}

/** The fields of a completed Stripe Checkout session the purchase reads. */
export type PurchasedCheckout = Pick<
  Stripe.Checkout.Session,
  "id" | "amount_total" | "currency" | "payment_status"
> & {
  customer_details: { email: string | null; name: string | null } | null;
  subscription: string | { id: string } | null;
};

export type LicensePurchaseOutcome =
  | "issued"
  /** The session's payment has not settled; its async success event mints. */
  | "not_paid"
  /** This session's licence went out already. */
  | "already_delivered"
  /** Another delivery of this session holds the claim; the caller retries. */
  | "in_flight";

/** Longer than signing, recording and mailing one licence take; a stale claim is taken over. */
const LICENSE_PURCHASE_CLAIM_LEASE_MS = 5 * 60 * 1000;

/** A paid renewal of a licence subscription: the next term, for the seats invoiced. */
export type LicenseRenewal = {
  email: string;
  organizationName: string;
  seats: number;
  expiresAt: Instant;
  amountPaid: number;
  currency: string;
};

/** The one Stripe read the purchase makes: the seats bought. */
type CheckoutLineItems = Pick<StripeSubscriptionsChannel, "listCheckoutLineItems">;

/** Generates and delivers a license purchased through Stripe Checkout. */
export class LicensePurchaseService {
  private readonly delivery: LicensePurchaseDelivery;
  private readonly generateLicense: LicenseGenerator;
  private readonly licenseFeatures: LicenseFeaturesResolver | undefined;
  private readonly errorReporter: BillingErrorReporter;
  private readonly claims: LicenseRenewalClaimRepository;
  private readonly now: () => Instant;

  private constructor({
    delivery,
    generateLicense,
    licenseFeatures,
    errorReporter,
    claims,
    now,
  }: {
    delivery: LicensePurchaseDelivery;
    generateLicense: LicenseGenerator;
    licenseFeatures: LicenseFeaturesResolver | undefined;
    errorReporter: BillingErrorReporter;
    claims: LicenseRenewalClaimRepository;
    now: () => Instant;
  }) {
    this.delivery = delivery;
    this.generateLicense = generateLicense;
    this.licenseFeatures = licenseFeatures;
    this.errorReporter = errorReporter;
    this.claims = claims;
    this.now = now;
  }

  static create(options: {
    delivery: LicensePurchaseDelivery;
    generateLicense: LicenseGenerator;
    /** One licence per checkout session, on the renewal claim's table (ADR-003). */
    claims: LicenseRenewalClaimRepository;
    /** Resolves what the licence's tier unlocks. Absent skips the hook. */
    licenseFeatures?: LicenseFeaturesResolver;
    errorReporter?: BillingErrorReporter;
    now?: () => Instant;
  }): LicensePurchaseService {
    return new LicensePurchaseService({
      delivery: options.delivery,
      generateLicense: options.generateLicense,
      licenseFeatures: options.licenseFeatures,
      errorReporter: options.errorReporter ?? NullBillingErrorReporter.create(),
      claims: options.claims,
      now: options.now ?? nowInstant,
    });
  }

  /** Issues a paid session's licence once, however often its completion is delivered. */
  async handle({
    checkoutSession,
    stripeSubscriptions,
  }: {
    checkoutSession: PurchasedCheckout;
    stripeSubscriptions: CheckoutLineItems;
  }): Promise<LicensePurchaseOutcome> {
    if (checkoutSession.payment_status === "no_payment_required") {
      logger.warn(
        { checkoutSessionId: checkoutSession.id },
        "[licensePurchaseHandler] Checkout needed no payment; no licence minted, issue it by hand",
      );
      return "not_paid";
    }
    if (checkoutSession.payment_status !== "paid") {
      logger.info(
        { checkoutSessionId: checkoutSession.id, paymentStatus: checkoutSession.payment_status },
        "[licensePurchaseHandler] Checkout is not paid yet; no licence minted",
      );
      return "not_paid";
    }
    const email = checkoutSession.customer_details?.email;
    if (!email) {
      throw new Error("No email found in checkout session customer_details");
    }

    const { subscription } = checkoutSession;
    const claim = await this.claims.claim({
      stripeInvoiceId: checkoutSession.id,
      stripeSubscriptionId:
        (typeof subscription === "string" ? subscription : subscription?.id) ?? "",
      now: this.now(),
      leaseMs: LICENSE_PURCHASE_CLAIM_LEASE_MS,
    });
    if (claim.outcome === "delivered") return "already_delivered";
    if (claim.outcome === "in_flight") return "in_flight";

    const held = { stripeInvoiceId: checkoutSession.id, token: claim.token };
    try {
      const lineItems = await stripeSubscriptions.listCheckoutLineItems({
        checkoutSessionId: checkoutSession.id,
      });
      const purchase = {
        email,
        organizationName: checkoutSession.customer_details?.name ?? "",
        seats: lineItems[0]?.quantity ?? 1,
        amountPaid: checkoutSession.amount_total ?? 0,
        currency: checkoutSession.currency ?? "usd",
      };
      const license = claim.issued ?? (await this.mintAndKeep({ purchase, held }));
      if (!license) return "in_flight";
      await this.send({ ...purchase, license });
      const { licenseId } = license.licenseData;
      if (!(await this.claims.markDelivered({ ...held, licenseId, deliveredAt: this.now() }))) {
        logger.warn(
          { checkoutSessionId: checkoutSession.id, licenseId },
          "[licensePurchaseHandler] Purchase claim was taken over while mailing",
        );
      }
      return "issued";
    } catch (error) {
      await this.claims.release(held);
      throw error;
    }
  }

  /** Null when another delivery took the claim over before the licence could be kept on it. */
  private async mintAndKeep({
    purchase,
    held,
  }: {
    purchase: { email: string; organizationName: string; seats: number };
    held: { stripeInvoiceId: string; token: string };
  }): Promise<GeneratedLicense | null> {
    const license = await this.mint(purchase);
    if (await this.claims.recordIssued({ ...held, issued: license })) return license;
    logger.warn(
      { checkoutSessionId: held.stripeInvoiceId, licenseId: license.licenseData.licenseId },
      "[licensePurchaseHandler] Purchase claim was taken over after signing; this licence is dropped",
    );
    return null;
  }

  /** Signs the next term's licence of a renewed licence subscription; `sendRenewal` records it. */
  async mintRenewal(renewal: LicenseRenewal): Promise<GeneratedLicense> {
    return this.mint(renewal);
  }

  /** Mails a minted renewal and tells the team; safe to call again after a failure. */
  async sendRenewal({
    renewal,
    license,
  }: {
    renewal: LicenseRenewal;
    license: GeneratedLicense;
  }): Promise<void> {
    await this.send({ ...renewal, license });
  }

  private async mint({
    email,
    organizationName,
    seats: quantity,
    expiresAt,
  }: {
    email: string;
    organizationName: string;
    seats: number;
    expiresAt?: Instant;
  }): Promise<GeneratedLicense> {
    const generated = await this.generateLicense.generate({
      organizationName,
      email,
      maxMembers: quantity,
      ...(expiresAt ? { expiresAt } : {}),
    });
    const { licenseData } = generated;

    logger.info(
      {
        licenseId: licenseData.licenseId,
        seats: quantity,
        expiresAt: licenseData.expiresAt,
      },
      "[licensePurchaseHandler] License generated",
    );
    return generated;
  }

  private async send({
    email,
    seats: quantity,
    amountPaid,
    currency,
    license: { licenseKey, licenseData },
  }: {
    email: string;
    seats: number;
    amountPaid: number;
    currency: string;
    license: GeneratedLicense;
  }): Promise<void> {
    await this.record({ licenseKey, licenseId: licenseData.licenseId });
    const unlockedFeatures = await this.tryResolveUnlockedFeatures(licenseData.plan.type);
    await this.delivery.sendLicenseEmail({
      email,
      licenseKey,
      planType: licenseData.plan.type,
      maxMembers: quantity,
      expiresAt: licenseData.expiresAt,
      organizationName: licenseData.organizationName,
      ...(unlockedFeatures ? { unlockedFeatures } : {}),
    });
    logger.info(
      { licenseId: licenseData.licenseId },
      "[licensePurchaseHandler] License email sent",
    );
    await this.delivery.notifyLicensePurchase({
      buyerEmail: email,
      planType: licenseData.plan.type,
      seats: quantity,
      amountPaid,
      currency,
    });
  }

  /** A retry records the kept licence again; the registry already holding it is done. */
  private async record({ licenseKey, licenseId }: { licenseKey: string; licenseId: string }) {
    // The buyer has paid: a registry that cannot be written must not stand
    // between them and their license. Reported, and the email still goes out.
    try {
      await this.delivery.recordLicense({ licenseKey });
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "license_already_registered") return;
      logger.error(
        { licenseId, error },
        "[licensePurchaseHandler] License could not be recorded in the registry",
      );
      this.errorReporter.capture(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * What the issued tier unlocks, or nothing when there is no catalogue or
   * the tier can't resolve. Never guessed: a licence page drifting from
   * what it actually grants is worse than no link at all.
   */
  private async tryResolveUnlockedFeatures(
    planType: string,
  ): Promise<LicenseUnlockedFeatures | undefined> {
    if (!this.licenseFeatures) return undefined;
    try {
      return await this.licenseFeatures.find({ planType });
    } catch (error) {
      logger.warn(
        { planType, error },
        "Could not resolve unlocked features for a license email; the mail omits the link",
      );

      return undefined;
    }
  }
}
