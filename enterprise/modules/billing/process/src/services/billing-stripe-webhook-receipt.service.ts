/**
 * One Stripe delivery, received: refused unless this deployment dispatches provider events, the
 * signature verifies over the raw bytes and the event is from the key's mode; then queued.
 * @see enterprise/modules/billing/adrs/003-stripe-webhook-handoff.md
 */
import { BadRequestError, NotFoundError } from "@langwatch/api/rest";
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
  /** Whether the configured secret key is a live one. */
  isLiveMode(): boolean;
  /** Verifies the signature over the raw bytes; throwing means payload or signature is wrong. */
  constructEvent(input: { rawBody: Uint8Array; signature: string }): Stripe.Event;
  /** Queues the verified event for the worker; throwing makes Stripe deliver it again. */
  handOff(event: Stripe.Event): Promise<void>;
  /** Billing's handling of one event, run by the worker off the queue. */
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
      // A missing signature is the sender's; a missing secret is this deployment's to fix.
      const log = secret ? logger.warn.bind(logger) : logger.error.bind(logger);
      log(
        { signature: !!signature, secret: !!secret },
        "[stripeWebhook] Missing signature or secret",
      );
      throw new BadRequestError("Webhook Error: Missing signature or secret");
    }

    const event = this.verifiedEvent({ rawBody, signature });
    if (event.livemode !== this.events.isLiveMode()) {
      logger.warn(
        { eventId: event.id, eventLivemode: event.livemode },
        "[stripeWebhook] Event is from the other Stripe mode",
      );
      throw new BadRequestError("Webhook Error: Event mode does not match this deployment");
    }

    await this.events.handOff(event);
    return { received: true };
  }

  /** Handles a queued event; an error result makes the queue run it again. */
  processStripeEvent({ event }: { event: Stripe.Event }): Promise<HandleEventResult> {
    return this.events.handleEvent(event);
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
      logger.warn({ error }, "[stripeWebhook] Failed to construct event");
      throw new BadRequestError("Webhook Error: Invalid payload or signature");
    }
  }
}
