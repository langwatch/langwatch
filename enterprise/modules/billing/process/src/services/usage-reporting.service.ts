import {
  BillingPriceCatalogue,
  getStripeEnvironmentFromNodeEnv,
  UsageReportFailedError,
} from "@langwatch/enterprise-billing-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type Stripe from "stripe";
import { z } from "zod";

import type {
  StripeMeterEventSummary,
  StripeMetersChannel,
} from "../channels/stripe-meters.channel.ts";

const logger = createLogger("langwatch:billing:usageReportingService");

/** Fractional digits a meter value may carry; a dollar meter reports to four places. */
const METER_VALUE_MAX_DECIMALS = 4;

/** An integer as itself, a fraction to fixed places: a float never reaches Stripe with its tail. */
function formatMeterValue(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(METER_VALUE_MAX_DECIMALS);
}

const meterEventSchema = z.object({
  eventName: z.string().min(1),
  /** Negative corrects an over-report: Stripe sums meters, and a negative cycle bills as 0. */
  value: z.number().refine((value) => Number(value.toFixed(METER_VALUE_MAX_DECIMALS)) === value, {
    message: `value carries at most ${METER_VALUE_MAX_DECIMALS} decimals`,
  }),
  /** Unix SECONDS since epoch. NOT milliseconds, NOT ISO string. */
  timestamp: z.number().int().positive(),
  /** Caller-constructed idempotency key. 24-hour rolling uniqueness window in Stripe. */
  identifier: z.string().min(1),
});

const reportUsageDeltaInputSchema = z.object({
  stripeCustomerId: z.string().startsWith("cus_"),
  organizationId: z.string().min(1),
  events: z.array(meterEventSchema).min(1),
});

const reportUsageSetInputSchema = z.object({
  stripeCustomerId: z.string().startsWith("cus_"),
  organizationId: z.string().min(1),
  events: z
    .array(
      meterEventSchema.safeExtend({
        previouslyReportedValue: z.number().int().nonnegative(),
      }),
    )
    .min(1),
});

type ReportUsageDeltaInput = z.infer<typeof reportUsageDeltaInputSchema>;
type ReportUsageSetInput = z.infer<typeof reportUsageSetInputSchema>;

const getUsageSummaryInputSchema = z
  .object({
    stripeCustomerId: z.string().startsWith("cus_"),
    startTime: z.number().int().positive(),
    endTime: z.number().int().positive(),
  })
  .refine((data) => data.endTime > data.startTime, {
    message: "endTime must be after startTime",
  });

type GetUsageSummaryInput = z.input<typeof getUsageSummaryInputSchema>;

export type MeterEventResult = {
  identifier: string;
  reported: boolean;
  valueSent: number;
  error?: string;
};

export type UsageSummary = {
  aggregatedValue: number;
  startTime: number;
  endTime: number;
};

export type UsageReportingService = {
  reportUsageDelta(input: ReportUsageDeltaInput): Promise<MeterEventResult[]>;
  reportUsageSet(input: ReportUsageSetInput): Promise<MeterEventResult[]>;
  getUsageSummary(input: GetUsageSummaryInput): Promise<UsageSummary>;
};

export class StripeUsageReportingService implements UsageReportingService {
  private readonly meters: StripeMetersChannel;
  private readonly meterId: string;
  private readonly alerts: Pick<Logger, "error">;

  private constructor(deps: {
    meters: StripeMetersChannel;
    meterId: string;
    logger?: Pick<Logger, "error">;
  }) {
    this.meters = deps.meters;
    this.meterId = deps.meterId;
    this.alerts = deps.logger ?? logger;
  }

  static create(deps: {
    meters: StripeMetersChannel;
    meterId: string;
    /** Where an unrecognised refusal's alert goes; the module logger by default. */
    logger?: Pick<Logger, "error">;
  }): StripeUsageReportingService {
    return new StripeUsageReportingService(deps);
  }

  private async sendMeterEvent({
    stripeCustomerId,
    organizationId,
    eventName,
    value,
    timestamp,
    identifier,
  }: {
    stripeCustomerId: string;
    organizationId: string;
    eventName: string;
    value: number;
    timestamp: number;
    identifier: string;
  }): Promise<MeterEventResult> {
    try {
      const outcome = await this.meters.createMeterEvent({
        eventName,
        customerId: stripeCustomerId,
        value: formatMeterValue(value),
        identifier,
        timestamp,
      });

      logger.info(
        { organizationId, identifier, valueSent: value, reported: true },
        outcome === "recorded"
          ? "[billing] Meter event sent"
          : "[billing] Meter event already held by Stripe under its identifier; counted as sent",
      );

      return { identifier, reported: true, valueSent: value };
    } catch (error) {
      if (isStripeInvalidRequestError(error)) {
        // A refusal naming this event that the channel did not take as a repeat
        // may be Stripe's repeat answer in new words.
        if (error.message.includes(identifier)) {
          this.alerts.error(
            { organizationId, identifier, valueSent: value, error: error.message },
            "[billing] Unrecognised Stripe refusal naming this meter event; check for a repeat before the range is sent again",
          );
        }
        logger.warn(
          {
            organizationId,
            identifier,
            valueSent: value,
            reported: false,
            error: error.message,
          },
          "[billing] Meter event rejected by Stripe",
        );

        return {
          identifier,
          reported: false,
          valueSent: 0,
          error: error.message,
        };
      }

      if (isStripeAuthenticationError(error)) {
        logger.warn(
          {
            organizationId,
            identifier,
            valueSent: value,
            reported: false,
            error: error.message,
          },
          "[billing] Stripe authentication error",
        );

        return {
          identifier,
          reported: false,
          valueSent: 0,
          error: error.message,
        };
      }

      // Retryable errors: re-throw for BullMQ retry
      throw error;
    }
  }

  async reportUsageDelta(input: ReportUsageDeltaInput): Promise<MeterEventResult[]> {
    const validated = reportUsageDeltaInputSchema.parse(input);
    const results: MeterEventResult[] = [];

    for (const event of validated.events) {
      if (event.value === 0) {
        logger.info(
          {
            organizationId: validated.organizationId,
            identifier: event.identifier,
            valueSent: 0,
            reported: false,
          },
          "[billing] Skipping zero-value meter event",
        );
        results.push({
          identifier: event.identifier,
          reported: false,
          valueSent: 0,
        });
        continue;
      }

      const result = await this.sendMeterEvent({
        stripeCustomerId: validated.stripeCustomerId,
        organizationId: validated.organizationId,
        eventName: event.eventName,
        value: event.value,
        timestamp: event.timestamp,
        identifier: event.identifier,
      });
      results.push(result);
    }

    return results;
  }

  async reportUsageSet(input: ReportUsageSetInput): Promise<MeterEventResult[]> {
    const validated = reportUsageSetInputSchema.parse(input);
    const results: MeterEventResult[] = [];

    for (const event of validated.events) {
      const delta = event.value - event.previouslyReportedValue;

      if (delta <= 0) {
        logger.info(
          {
            organizationId: validated.organizationId,
            identifier: event.identifier,
            valueSent: 0,
            reported: false,
          },
          "[billing] Skipping non-positive delta meter event",
        );
        results.push({
          identifier: event.identifier,
          reported: false,
          valueSent: 0,
        });
        continue;
      }

      const result = await this.sendMeterEvent({
        stripeCustomerId: validated.stripeCustomerId,
        organizationId: validated.organizationId,
        eventName: event.eventName,
        value: delta,
        timestamp: event.timestamp,
        identifier: event.identifier,
      });
      results.push(result);
    }

    return results;
  }

  /**
   * The meter read behind {@link getUsageSummary}, with the two named, non-retryable
   * rejections separated from everything else.
   */
  private async listEventSummaries({
    stripeCustomerId,
    startTime,
    endTime,
  }: {
    stripeCustomerId: string;
    startTime: number;
    endTime: number;
  }): Promise<StripeMeterEventSummary[]> {
    try {
      return await this.meters.listEventSummaries({
        meterId: this.meterId,
        customerId: stripeCustomerId,
        startTime,
        endTime,
      });
    } catch (error) {
      if (isStripeInvalidRequestError(error) || isStripeAuthenticationError(error)) {
        logger.error(
          { stripeCustomerId, meterId: this.meterId, error: error.message },
          "[billing] Usage summary rejected by Stripe",
        );

        throw new UsageReportFailedError({ reasons: [error] });
      }

      throw error;
    }
  }

  async getUsageSummary(input: GetUsageSummaryInput): Promise<UsageSummary> {
    const validated = getUsageSummaryInputSchema.parse(input);

    const summaries = await this.listEventSummaries(validated);

    if (summaries.length === 0) {
      logger.warn(
        {
          stripeCustomerId: validated.stripeCustomerId,
          meterId: this.meterId,
          startTime: validated.startTime,
          endTime: validated.endTime,
        },
        "[billing] Empty usage summary from Stripe — could mean zero usage or misconfigured meter",
      );

      return {
        aggregatedValue: 0,
        startTime: validated.startTime,
        endTime: validated.endTime,
      };
    }

    const aggregatedValue = summaries.reduce((sum, s) => sum + s.aggregatedValue, 0);

    logger.info(
      {
        stripeCustomerId: validated.stripeCustomerId,
        meterId: this.meterId,
        aggregatedValue,
        startTime: validated.startTime,
        endTime: validated.endTime,
      },
      "[billing] Usage summary retrieved",
    );

    return {
      aggregatedValue,
      startTime: validated.startTime,
      endTime: validated.endTime,
    };
  }
}

const isStripeInvalidRequestError = (
  error: unknown,
): error is Stripe.errors.StripeInvalidRequestError =>
  error instanceof Error &&
  (error as Stripe.errors.StripeError).type === "StripeInvalidRequestError";

const isStripeAuthenticationError = (
  error: unknown,
): error is Stripe.errors.StripeAuthenticationError =>
  error instanceof Error &&
  (error as Stripe.errors.StripeError).type === "StripeAuthenticationError";

/** A SaaS process that cannot reach Stripe has no usage to report through. */
export class StripeUsageReportingUnavailable extends Error {
  readonly name = "StripeUsageReportingUnavailable";

  constructor() {
    super("A Stripe secret key is required for SaaS billing runtime");
  }
}

/**
 * Constructs meter-event sender. Meter id keyed by environment, same as App.
 * Refuses without the meters channel (no key), like App does, to avoid silent revenue drift.
 */
export class StripeUsageReportingBuilder {
  static create(options: {
    meters: StripeMetersChannel | undefined;
    nodeEnvironment: string | undefined;
  }): StripeUsageReportingBuilder {
    return new StripeUsageReportingBuilder(options.meters, options.nodeEnvironment);
  }

  private constructor(
    private readonly meters: StripeMetersChannel | undefined,
    private readonly nodeEnvironment: string | undefined,
  ) {}

  build(): UsageReportingService {
    if (!this.meters) throw new StripeUsageReportingUnavailable();

    return StripeUsageReportingService.create({
      meters: this.meters,
      meterId: BillingPriceCatalogue.create(getStripeEnvironmentFromNodeEnv(this.nodeEnvironment))
        .meters.BILLABLE_EVENTS,
    });
  }
}
