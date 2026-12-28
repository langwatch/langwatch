// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The Stripe callback's hand-off: a verified event is queued as one command and handled in the
 * worker, so the callback answers straight after the signature check.
 * @see enterprise/modules/billing/adrs/003-stripe-webhook-handoff.md
 */
import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import {
  type Command,
  type CommandHandler,
  defineAggregate,
  defineCommandSchema,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import type Stripe from "stripe";
import { z } from "zod";

import type { BillingModule } from "../app/billing.app.ts";
import type { BillingRepositories } from "../repositories/billing.repositories.ts";

const STRIPE_WEBHOOK_PIPELINE_NAME = "billing_stripe_webhook";
const STRIPE_EVENT_AGGREGATE_TYPE = "stripe_event";
const PROCESS_STRIPE_EVENT_COMMAND_TYPE = "lw.billing.process_stripe_event" as const;

/** The fields every Stripe event carries; the handlers read the rest by its type. */
const stripeEventShapeSchema = z.looseObject({
  id: z.string().min(1),
  object: z.literal("event"),
  type: z.string().min(1),
  livemode: z.boolean(),
  created: z.number(),
  data: z.looseObject({ object: z.looseObject({}) }),
});

const processStripeEventCommandDataSchema = z.object({
  tenantId: z.string().min(1),
  stripeEventId: z.string().min(1),
  event: z.custom<Stripe.Event>((value) => stripeEventShapeSchema.validate(value)),
});
export type ProcessStripeEventCommandData = z.infer<typeof processStripeEventCommandDataSchema>;

/** Runs billing's handling of one Stripe event; a failure throws, so the queue retries it. */
export class ProcessStripeEventCommandHandler implements CommandHandler<
  Command<ProcessStripeEventCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    PROCESS_STRIPE_EVENT_COMMAND_TYPE,
    processStripeEventCommandDataSchema,
    "Handle one verified Stripe event",
  );

  static create(deps: {
    process: (event: Stripe.Event) => Promise<HandleEventResult>;
  }): ProcessStripeEventCommandHandler {
    return new ProcessStripeEventCommandHandler(deps);
  }

  private constructor(
    private readonly deps: { process: (event: Stripe.Event) => Promise<HandleEventResult> },
  ) {}

  /** One group per Stripe event: an event that keeps failing holds up no other. */
  static getAggregateId(payload: ProcessStripeEventCommandData): string {
    return payload.stripeEventId;
  }

  async handle(command: Command<ProcessStripeEventCommandData>): Promise<never[]> {
    const result = await this.deps.process(command.data.event);
    if (result.status === "error") throw new Error(result.message);
    return [];
  }
}

type StripeWebhookDefinition = StaticPipelineDefinition<
  never,
  Record<string, Projection>,
  { name: "processStripeEvent"; payload: ProcessStripeEventCommandData }
>;

function buildStripeWebhookPipeline(deps: {
  process: (event: Stripe.Event) => Promise<HandleEventResult>;
}): StripeWebhookDefinition {
  return definePipeline({
    name: STRIPE_WEBHOOK_PIPELINE_NAME,
    aggregate: defineAggregate({ type: STRIPE_EVENT_AGGREGATE_TYPE }),
  })
    .withEvents([])
    .withCommandInstance({
      name: "processStripeEvent",
      handlerClass: ProcessStripeEventCommandHandler,
      instance: ProcessStripeEventCommandHandler.create(deps),
      // Retries exhausted: kept for operators instead of blocking the event's group.
      options: { onExhausted: "dead-letter" },
    })
    .build();
}

export const stripeWebhookEventing = defineEventingModule({
  pipeline: STRIPE_WEBHOOK_PIPELINE_NAME,
  build: ({ app }: EventingSetup<BillingRepositories, BillingModule>) =>
    buildStripeWebhookPipeline({ process: (event) => app.processStripeEvent({ event }) }),
  connect: ({ app, commands }) => app.connectStripeEventHandOff(commands.processStripeEvent),
});
