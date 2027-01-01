// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type Stripe from "stripe";

import type { ProcessStripeEventCommandData } from "../eventing/stripe-webhook.pipeline.ts";

/** Queues a verified Stripe event on billing's pipeline; the sender is bound at registration. */
export class StripeEventHandOffService {
  #sender: EventingCommandSender<ProcessStripeEventCommandData> | undefined;

  private constructor() {}

  static create(): StripeEventHandOffService {
    return new StripeEventHandOffService();
  }

  connect(sender: EventingCommandSender<ProcessStripeEventCommandData>): void {
    this.#sender = sender;
  }

  /** Throws before registration bound the sender, so Stripe delivers the event again. */
  async handOff(event: Stripe.Event): Promise<void> {
    if (!this.#sender) throw new Error("Stripe events cannot be queued before registration");
    await this.#sender.send({ tenantId: PLATFORM_TENANT_ID, stripeEventId: event.id, event });
  }
}
