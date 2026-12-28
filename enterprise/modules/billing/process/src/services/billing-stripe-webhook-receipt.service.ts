/**
 * One Stripe delivery, received: refused unless this deployment dispatches
 * provider events and the signature verifies over the raw bytes.
 * @see enterprise/modules/billing/specs/stripe-webhook.feature
 */
import { BadRequestError, InternalServerError, NotFoundError } from "@langwatch/api/rest";
import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { createLogger, markForeignText } from "@langwatch/observability";
import type Stripe from "stripe";

const logger = createLogger("langwatch:billing:stripe-webhook");

/** What receiving a delivery asks of the deployment's Stripe composition. */
export interface StripeWebhookEvents {
  /** False where the deployment does no billing: the delivery then answers 404. */
  dispatchesEvents(): boolean;
  /** Whether this deployment holds the signing secret the signature is checked against. */
  hasSigningSecret(): boolean;
  /** Verifies the signature over the raw bytes; throwing means payload or signature is wrong. */
  constructEvent(input: { rawBody: Uint8Array; signature: string }): Stripe.Event;
  handleEvent(event: Stripe.Event): Promise<HandleEventResult>;
}

export class StripeWebhookReceiptService {
  private constructor(private readonly events: StripeWebhookEvents) {}

  static create(events: StripeWebhookEvents): StripeWebhookReceiptService {
    return new StripeWebhookReceiptService(events);
  }

  async receiveStripeWebhook({
    rawBody,
    signature,
  }: {
    rawBody: Uint8Array;
    signature: string | undefined;
  }): Promise<{ received: true }> {
    if (!this.events.dispatchesEvents()) {
      throw new NotFoundError("Billing webhooks are not enabled");
    }

    const secret = this.events.hasSigningSecret();
    if (!signature || !secret) {
      // A missing secret is our configuration; a missing signature is the sender's (a probe,
      // a replay without headers). Both get the same refusal; only ours is an error.
      const fields = { signature: !!signature, secret: !!secret };
      const message = "[stripeWebhook] Missing signature or secret";
      if (secret) logger.warn(fields, message);
      else logger.error(fields, message);
      throw new BadRequestError("Webhook Error: Missing signature or secret");
    }

    const event = this.verifiedEvent({ rawBody, signature });
    const result = await this.events.handleEvent(event);
    if (result.status === "error") {
      if (result.httpStatus === 400) throw new BadRequestError(result.message);
      throw new InternalServerError(result.message);
    }

    return { received: true };
  }

  /** A bad payload and a bad signature answer alike; the log tells them apart. */
  private verifiedEvent({
    rawBody,
    signature,
  }: {
    rawBody: Uint8Array;
    signature: string;
  }): Stripe.Event {
    try {
      return this.events.constructEvent({ rawBody, signature });
    } catch (error) {
      // Stripe's refusal keeps the body and the header it was given.
      if (error instanceof Error) markForeignText(error);
      logger.error({ error }, "[stripeWebhook] Failed to construct event");
      throw new BadRequestError("Webhook Error: Invalid payload or signature");
    }
  }
}
