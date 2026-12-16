// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Auto top-up's pipeline (ADR-253 decisions 5, 8 and 9): gateway's confirmed credit-paid spend
 * queues one check per organisation, deduplicated and 10 s later so the spend row is readable;
 * a quarter-hourly sweep voids unconfirmed top-ups and drives unanswered ones.
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  type Command,
  type CommandHandler,
  defineAggregate,
  defineCommandSchema,
  defineEventingModule,
  definePipeline,
  type EventingCommandSender,
  type EventingSetup,
  type IntentSpec,
  type Projection,
  type StaticPipelineDefinition,
  type WakeHandler,
} from "@langwatch/eventing";
import {
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
  gatewaySpendConfirmedEventDataSchema,
} from "@langwatch/gateway-contract";
import { LANGWATCH_MODELS_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import type { BillingModule } from "../app/billing.app.ts";
import type { BillingRepositories } from "../repositories/billing.repositories.ts";
import type { ConfirmedSpend } from "../rules/metered-spend-report.rules.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpPipeline");

export const CREDIT_AUTO_TOP_UP_PIPELINE_NAME = "billing_credit_auto_top_up";
export const CREDIT_AUTO_TOP_UP_SPEND_SUBSCRIBER_NAME = "creditPaidSpendConfirmed";
const CREDIT_AUTO_TOP_UP_PROCESS_NAME = "creditAutoTopUpSweep";
const CHECK_COMMAND_TYPE = "lw.billing.check_credit_auto_top_up" as const;

/** A check waits this long, so the spend that queued it is readable, and joins any queued one. */
const CHECK_DELAY_MS = 10_000;
const CHECK_WINDOW_MS = 5_000;
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const SWEEP_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The spend credits pay for: only it can take the balance down, so only it checks. */
const CREDIT_PAID_REQUEST_TYPES: ReadonlySet<string> = new Set([
  PII_REDACTION_REQUEST_TYPE,
  LANGWATCH_MODELS_REQUEST_TYPE,
]);

type CreditSpend = ConfirmedSpend &
  Pick<z.infer<typeof gatewaySpendConfirmedEventDataSchema>, "cost_nano_usd" | "usage">;

/** Credit-paid spend that debits credits: a row with no cost and no usage debits nothing. */
function isCreditPaidSpend({ spend }: { spend: CreditSpend }): boolean {
  const billable =
    spend.cost_nano_usd !== 0 || Object.values(spend.usage).some((quantity) => quantity !== 0);
  return (
    billable && spend.organization_id !== "" && CREDIT_PAID_REQUEST_TYPES.has(spend.request_type)
  );
}

/** Spend joins the check of its 5 s window, which runs at least 5 s after its last spend. */
function checkWindowOf({ occurredAt }: { occurredAt: number }): number {
  return Math.floor(occurredAt / CHECK_WINDOW_MS);
}

const checkAutoTopUpCommandDataSchema = z.object({
  organizationId: z.string().min(1),
  tenantId: z.string().min(1),
  occurredAt: z.number(),
});
export type CheckAutoTopUpCommandData = z.infer<typeof checkAutoTopUpCommandDataSchema>;

/** Runs one organisation's check; a failed one throws, so the queue retries it (decision 9). */
export class CheckAutoTopUpCommandHandler implements CommandHandler<
  Command<CheckAutoTopUpCommandData>,
  never
> {
  static readonly schema = defineCommandSchema(
    CHECK_COMMAND_TYPE,
    checkAutoTopUpCommandDataSchema,
    "Charge one auto top-up when the organisation's balance is under its threshold",
  );

  static create(deps: {
    check: (input: { organizationId: string }) => Promise<void>;
  }): CheckAutoTopUpCommandHandler {
    return new CheckAutoTopUpCommandHandler(deps);
  }

  constructor(
    private readonly deps: { check: (input: { organizationId: string }) => Promise<void> },
  ) {}

  static getAggregateId(payload: CheckAutoTopUpCommandData): string {
    return payload.organizationId;
  }

  async handle(command: Command<CheckAutoTopUpCommandData>): Promise<never[]> {
    // A retry is safe: the one in-flight claim and the attempt's idempotency key charge once.
    await this.deps.check({ organizationId: command.data.organizationId });
    return [];
  }
}

type CreditAutoTopUpDefinition = StaticPipelineDefinition<
  never,
  Record<string, Projection>,
  { name: "checkAutoTopUp"; payload: CheckAutoTopUpCommandData }
>;

const sweepSchema = z.object({ scheduledFor: z.number().int() });
const sweepStateSchema = z.object({ lastSweepAt: z.number().nullable() });
type SweepState = z.infer<typeof sweepStateSchema>;
type SweepIntents = { sweep: IntentSpec<typeof sweepSchema> };

const sweepWake: WakeHandler<SweepState, SweepIntents> = (_state, ctx) => ({
  state: { lastSweepAt: ctx.at },
  intents: [ctx.intent("sweep", `sweep:${ctx.at}`, { scheduledFor: ctx.at })],
});

type CreditAutoTopUpDeps = Readonly<{
  check: (input: { organizationId: string }) => Promise<void>;
  sweep: () => Promise<{ voided: number; driven: number; mailed: number; failed: number }>;
  /** The sender the spend subscriber queues a check through, bound at registration. */
  send: () => EventingCommandSender<CheckAutoTopUpCommandData>;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  now?: () => number;
}>;

export function buildCreditAutoTopUpPipeline(deps: CreditAutoTopUpDeps): CreditAutoTopUpDefinition {
  const now = deps.now ?? Date.now;
  return definePipeline({
    name: CREDIT_AUTO_TOP_UP_PIPELINE_NAME,
    aggregate: defineAggregate({ type: "credit_auto_top_up" }),
  })
    .withEvents([])
    .withCommandInstance({
      name: "checkAutoTopUp",
      handlerClass: CheckAutoTopUpCommandHandler,
      instance: CheckAutoTopUpCommandHandler.create({ check: deps.check }),
      options: {
        delay: CHECK_DELAY_MS,
        // One queued check per organisation and window: a burst joins it, never pushes it later.
        deduplication: {
          makeId: (data) =>
            `${data.organizationId}:${checkWindowOf({ occurredAt: data.occurredAt })}`,
          ttlMs: CHECK_DELAY_MS + 5_000,
          extend: false,
        },
      },
    })
    .withPeerSubscriber(CREDIT_AUTO_TOP_UP_SPEND_SUBSCRIBER_NAME, {
      eventType: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
      data: gatewaySpendConfirmedEventDataSchema,
      options: { enqueue: { filter: (spend) => isCreditPaidSpend({ spend }) } },
      handle: async (spend) => {
        if (!isCreditPaidSpend({ spend })) return;
        await deps.send().send({
          organizationId: spend.organization_id,
          tenantId: spend.organization_id,
          occurredAt: spend.occurred_at,
        });
      },
    })
    .withProcessManager(CREDIT_AUTO_TOP_UP_PROCESS_NAME, (pm) =>
      pm
        .state(sweepStateSchema, { lastSweepAt: null })
        .schedule({ everyMs: SWEEP_INTERVAL_MS })
        .onWake(sweepWake)
        .intent("sweep", sweepSchema, async () => {
          const startedAt = now();
          const outcome = await deps.sweep();
          if (outcome.voided + outcome.driven + outcome.mailed + outcome.failed > 0) {
            logger.info(outcome, "Auto top-up sweep finished");
          }
          await deps
            .deleteDispatchedBefore({
              processName: CREDIT_AUTO_TOP_UP_PROCESS_NAME,
              before: startedAt - SWEEP_ROW_RETENTION_MS,
            })
            .catch((error: unknown) => {
              logger.warn({ error }, "Auto top-up sweep outbox retention failed");
            });
        })
        // One pass at a time: a pass voids invoices and sends mail.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 5 * 60 * 1000 }),
    )
    .build();
}

export const creditAutoTopUpEventing = defineEventingModule({
  pipeline: CREDIT_AUTO_TOP_UP_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<BillingRepositories, BillingModule>) =>
    buildCreditAutoTopUpPipeline({
      check: (input) => app.checkAutoTopUp(input),
      sweep: () => app.sweepAutoTopUp(),
      send: () => app.getAutoTopUpCheckSender(),
      deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
    }),
  connect: ({ app, commands }) => app.connectAutoTopUpChecks(commands.checkAutoTopUp),
});
