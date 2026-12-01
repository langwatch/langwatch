import {
  BILLING_REPORT_COMMAND_TYPES,
  GROWTH_INSTANT_EVAL_PRICE_NAMES,
  GROWTH_PII_REDACTION_PRICE_NAMES,
  usagePriceNames,
  reportUsageForMonthCommandDataSchema,
  type ReportUsageForMonthCommandData,
  type StripeMeterName,
  type StripePriceName,
  type UsageBillingContract,
} from "@langwatch/enterprise-billing-contract";
import type { Command, CommandHandler } from "@langwatch/eventing";
import { defineCommandSchema } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { nowInstant, Temporal } from "@langwatch/time";

import type {
  BillingCheckpoint,
  BillingCheckpointRepository,
} from "../repositories/billing-checkpoint.repository.ts";
import type { BillingOrganizationCacheRepository } from "../repositories/billing-organization-cache.repository.ts";
import type { BillingReportOrganizationRepository } from "../repositories/billing-report-organization.repository.ts";
import {
  billingMonthDateRange,
  type BillableEventsTotalResult,
} from "../rules/billing-month.rules.ts";
import {
  billingMonthWindowMs,
  instantEvalMeterIdentifier,
  instantEvalMeterUnitsToUsd,
  instantEvalWindowMs,
  INSTANT_EVAL_USD_EVENT_NAME,
  usageBilledSinceInMonth,
} from "../rules/instant-eval-meter.rules.ts";
import { meterEventTimestampSeconds } from "../rules/meter-event-timestamp.rules.ts";
import {
  PII_REDACTION_USD_EVENT_NAME,
  piiRedactionMeterIdentifier,
} from "../rules/pii-redaction-meter.rules.ts";
import { meterBilledSince, type PriceLine } from "../rules/price-line.rules.ts";
import { checkPendingReplay, settleStalePending } from "../rules/stale-pending-replay.rules.ts";
import { type NotUsageBilledReason, usageBilledOf } from "../rules/usage-billed.rules.ts";
import type { BillingErrorReporter } from "../services/billing-error-reporter.service.ts";
import type { InstantEvalSpendQueryService } from "../services/instant-eval-spend-query.service.ts";
import type { PiiRedactionSpendQueryService } from "../services/pii-redaction-spend-query.service.ts";
import type { UsageReportingService } from "../services/usage-reporting.service.ts";

const logger = createLogger("langwatch:billing-reporting:report-usage-for-month");

/** Either currency's price prices a usage meter; a subscription has one currency. */
const INSTANT_EVAL_PRICES = usagePriceNames(GROWTH_INSTANT_EVAL_PRICE_NAMES);
const PII_REDACTION_PRICES = usagePriceNames(GROWTH_PII_REDACTION_PRICE_NAMES);

const NOT_USAGE_BILLED_LOG: Record<Exclude<NotUsageBilledReason, "not_found">, string> = {
  not_usage_priced: "organization is not on usage-based pricing, skipping usage reporting",
  no_stripe_customer: "no Stripe customer ID, skipping usage reporting",
  no_active_subscription: "no active subscription, skipping usage reporting",
};

/** Stripe meter event name for billable events. */
export const BILLABLE_EVENTS_EVENT_NAME = "langwatch_billable_events";

/**
 * One meter the month is reported on. Each keeps its own checkpoint and its
 * own unit — the events meter counts, the Instant Evals meter holds
 * ten-thousandths of a dollar — and what is shared is the protocol around them.
 */
interface BillingMeter {
  readonly eventName: string;
  /** The catalogue's name for the meter, which a stale pending total's check reads. */
  readonly catalogueMeter: StripeMeterName;
  /** Whether Stripe holds a meter under this name, so an event sent is aggregated. */
  readonly isProvisioned: () => boolean;
  /** Whether, and since when, the subscription prices this meter, so an event sent is invoiced. */
  readonly priceLine: (input: {
    stripeCustomerId: string;
    contract: UsageBillingContract;
    billingMonth: string;
  }) => Promise<PriceLine>;
  /** Whether the total is usage's month_counted snapshot, ordered by that event's id. */
  readonly followsCountedEvent: boolean;
  /** The most this month may report for a capped contract, or null for no cap. */
  readonly ceiling: (args: {
    organizationId: string;
    billingMonth: string;
    contract: UsageBillingContract;
  }) => Promise<number | null>;
  /** The month's running total in the meter's own integer unit. */
  readonly queryTotal: (args: {
    organizationId: string;
    billingMonth: string;
    billableEvents: number | undefined;
    /** When usage billing started for the month, or null; ADR-174 decision 23 (proposed in v22). */
    usageBilledSinceMs: number | null;
    lastReportedTotal: number;
  }) => Promise<BillableEventsTotalResult>;
  /** The delta as the meter event carries it. */
  readonly toValue: (deltaUnits: number) => number;
  /** The deterministic idempotency key for one delta. */
  readonly identifier: (args: {
    organizationId: string;
    billingMonth: string;
    lastReportedTotal: number;
    targetTotal: number;
  }) => string;
}

/** The total a report sends next, or why it stops and whether it queues another run. */
type TargetChoice = { kind: "send"; targetTotal: number } | { kind: "stop"; selfDispatch: boolean };

/** A fresh total to send, or a quiet stop when there is nothing to report. */
const sendOrStop = (targetTotal: number | undefined): TargetChoice =>
  targetTotal === undefined ? { kind: "stop", selfDispatch: false } : { kind: "send", targetTotal };

/** A meter whose line is not checked: priced, with no line start to narrow its month. */
const WHOLE_MONTH_LINE: PriceLine = { carried: true, addedAtMs: null };

/** Maximum consecutive failures before circuit-breaker trips. */
const MAX_CONSECUTIVE_FAILURES = 5;

/** Normalises a thrown value to an Error without losing a non-Error payload. */
function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === "string" ? value : JSON.stringify(value));
}

export interface ReportUsageForMonthCommandDeps {
  organizations: Pick<BillingReportOrganizationRepository, "getOrganizationForBilling">;
  billingCheckpoints: BillingCheckpointRepository;
  getUsageReportingService: () => UsageReportingService | undefined;
  /** The Instant Evals meter's total, read off the gateway spend ledger. */
  queryInstantEvalSpendTotal: InstantEvalSpendQueryService["queryInstantEvalSpendTotal"];
  /**
   * Whether Stripe holds the Instant Evals meter in this mode. Stripe drops an
   * event for an unknown meter after accepting it, so reporting early would
   * skip that usage for good; the first report after the mapping carries it.
   */
  isInstantEvalMeterProvisioned: () => boolean;
  /** The PII redaction meter's total, read off the gateway spend ledger (ADR-201). */
  queryPiiRedactionSpendTotal: PiiRedactionSpendQueryService["queryPiiRedactionSpendTotal"];
  /** Whether Stripe holds the PII redaction meter in this mode; creating it starts charging. */
  isPiiRedactionMeterProvisioned: () => boolean;
  /**
   * Whether the customer's subscriptions have a line on any of the prices (one per currency), and
   * since when: Stripe bills an unpriced meter event at nothing, and usage bills only from the line
   * (ADR-201 decisions 10 and 11, ADR-174 decisions 18 and 26). A throw holds the month.
   */
  subscriptionPriceLine: (input: {
    stripeCustomerId: string;
    prices: readonly StripePriceName[];
    billingMonth: string;
  }) => Promise<PriceLine>;
  /** The sum Stripe metered for the customer within a minute-aligned window, in meter values. */
  meterUsageBetween: (input: {
    meter: StripeMeterName;
    stripeCustomerId: string;
    startTimeSec: number;
    endTimeSec: number;
  }) => Promise<number>;
  /** Queues a report: a convergence re-run, or a spend report's one follow-up. */
  selfDispatch: (data: ReportUsageForMonthCommandData) => Promise<void>;
  /** Shared organization-read cache; see `billing-organization-cache.repository.ts`. */
  organizationCache: BillingOrganizationCacheRepository;
  /** Where an unexpected failure in this handler is reported. */
  errorReporter: BillingErrorReporter;
  /**
   * The most hosted usage a connected customer's month may report, or null.
   * The gateway's 60 second budget refresh lets the ledger run past the
   * commit, and the credit grant covers the commit exactly (ADR-156 §7).
   */
  connectedUsageCeiling: (input: {
    organizationId: string;
    billingMonth: string;
  }) => Promise<number | null>;
}

const SCHEMA = defineCommandSchema(
  BILLING_REPORT_COMMAND_TYPES.REPORT_USAGE_FOR_MONTH,
  reportUsageForMonthCommandDataSchema,
  "Command to report usage for a billing month to Stripe",
);

/**
 * The events meter's identifier predates the second meter, so it keeps the
 * shape it always had: an identifier is what stops a redelivered delta being
 * charged twice, and renaming it across a deploy would break exactly that.
 */
function billableEventsIdentifier({
  organizationId,
  billingMonth,
  lastReportedTotal,
  targetTotal,
}: {
  organizationId: string;
  billingMonth: string;
  lastReportedTotal: number;
  targetTotal: number;
}): string {
  return `${organizationId}:${billingMonth}:from:${lastReportedTotal}:to:${targetTotal}`;
}

/** When the billing month ended, in epoch milliseconds. */
function billingMonthEndMs(billingMonth: string): number {
  const [, end] = billingMonthDateRange({ billingMonth });

  return Temporal.Instant.from(`${end.replace(" ", "T")}Z`).epochMilliseconds;
}

/**
 * A Cloud customer is invoiced monthly, so its events stay at the time of
 * reporting rather than behind a closed period. A connected customer is
 * invoiced quarterly (ADR-156 §7), so the month is open and dated there.
 */
function meterTimestampFor({
  contract,
  billingMonth,
  nowMs,
}: {
  contract: UsageBillingContract;
  billingMonth: string;
  nowMs: number;
}): number {
  return meterEventTimestampSeconds({
    periodEndMs: contract === "connected" ? billingMonthEndMs(billingMonth) : nowMs,
    nowMs,
  });
}

/**
 * The total the month reports, never above what the contract agreed. A total
 * past the ceiling is the gateway's 60 second refresh letting spend overshoot
 * the budget; the ledger keeps the real figure, the invoice the agreed one.
 */
function totalWithinContractCeiling({
  measured,
  ceiling,
  organizationId,
  billingMonth,
  meter,
}: {
  measured: number;
  ceiling: number | null;
  organizationId: string;
  billingMonth: string;
  meter: BillingMeter;
}): number {
  if (ceiling === null || measured <= ceiling) return measured;

  logger.info(
    { organizationId, billingMonth, meter: meter.eventName, measured, ceiling },
    "hosted usage ran past the contract ceiling; reporting the ceiling",
  );

  return ceiling;
}

/**
 * A month a seat, line or PII acceptance narrows never reports below what it reported: use before
 * it is kept off what is still to send, never taken back once sent (ADR-174 decisions 23 and 26,
 * ADR-201 decision 15). A whole-month read keeps its lower corrections.
 */
function notBelowReportedInNarrowedWindow({
  measured,
  meter,
  organizationId,
  billingMonth,
  usageBilledSinceMs,
  lastReportedTotal,
}: {
  measured: BillableEventsTotalResult;
  meter: string;
  organizationId: string;
  billingMonth: string;
  usageBilledSinceMs: number | null;
  lastReportedTotal: number;
}): BillableEventsTotalResult {
  if (measured.outcome !== "counted") return measured;
  const narrowed =
    instantEvalWindowMs({ billingMonth, usageBilledSinceMs }).fromMs >
    billingMonthWindowMs(billingMonth).fromMs;
  if (!narrowed || measured.total >= lastReportedTotal) return measured;

  logger.info(
    {
      organizationId,
      billingMonth,
      meter,
      measured: measured.total,
      reported: lastReportedTotal,
    },
    "the subscription window read less than was reported; keeping the reported total",
  );

  return { ...measured, total: lastReportedTotal };
}

/**
 * Reports usage to Stripe via two-phase checkpoints and self-dispatch convergence.
 * Handles all errors internally; framework sees every job as successful.
 */
export class ReportUsageForMonthCommandHandler implements CommandHandler<
  Command<ReportUsageForMonthCommandData>,
  never
> {
  static readonly schema = SCHEMA;

  static create(deps: ReportUsageForMonthCommandDeps): ReportUsageForMonthCommandHandler {
    return new ReportUsageForMonthCommandHandler(deps);
  }

  private readonly meters: readonly BillingMeter[];

  constructor(private readonly deps: ReportUsageForMonthCommandDeps) {
    this.meters = [
      {
        eventName: BILLABLE_EVENTS_EVENT_NAME,
        catalogueMeter: "BILLABLE_EVENTS",
        // Every mode maps the events meter; the catalogue refuses to load without it.
        isProvisioned: () => true,
        // Every Growth subscription carries the events price; checkout cannot leave it out.
        priceLine: async () => WHOLE_MONTH_LINE,
        followsCountedEvent: true,
        ceiling: async () => null,
        // Usage's month_counted total; a command without one leaves this meter untouched.
        queryTotal: async ({ billableEvents }) =>
          billableEvents === undefined
            ? { outcome: "unavailable" }
            : { outcome: "counted", total: billableEvents },
        toValue: (delta) => delta,
        identifier: billableEventsIdentifier,
      },
      {
        eventName: INSTANT_EVAL_USD_EVENT_NAME,
        catalogueMeter: "INSTANT_EVAL_USD",
        isProvisioned: deps.isInstantEvalMeterProvisioned,
        // Connected hosted usage is reported as before: which meter its quarterly price bills is
        // unchecked against Stripe (ADR-174 decision 18).
        priceLine: ({ stripeCustomerId, contract, billingMonth }) =>
          contract === "connected"
            ? Promise.resolve(WHOLE_MONTH_LINE)
            : deps.subscriptionPriceLine({
                stripeCustomerId,
                prices: INSTANT_EVAL_PRICES,
                billingMonth,
              }),
        followsCountedEvent: false,
        ceiling: ({ contract, ...args }) =>
          contract === "connected" ? deps.connectedUsageCeiling(args) : Promise.resolve(null),
        queryTotal: async ({
          organizationId,
          billingMonth,
          usageBilledSinceMs,
          lastReportedTotal,
        }) =>
          notBelowReportedInNarrowedWindow({
            measured: await deps.queryInstantEvalSpendTotal({
              organizationId,
              billingMonth,
              usageBilledSinceMs,
            }),
            meter: INSTANT_EVAL_USD_EVENT_NAME,
            organizationId,
            billingMonth,
            usageBilledSinceMs,
            lastReportedTotal,
          }),
        toValue: instantEvalMeterUnitsToUsd,
        identifier: instantEvalMeterIdentifier,
      },
      {
        eventName: PII_REDACTION_USD_EVENT_NAME,
        catalogueMeter: "PII_REDACTION_USD",
        isProvisioned: deps.isPiiRedactionMeterProvisioned,
        priceLine: ({ stripeCustomerId, billingMonth }) =>
          deps.subscriptionPriceLine({
            stripeCustomerId,
            prices: PII_REDACTION_PRICES,
            billingMonth,
          }),
        followsCountedEvent: false,
        ceiling: async () => null,
        queryTotal: async ({
          organizationId,
          billingMonth,
          usageBilledSinceMs,
          lastReportedTotal,
        }) => {
          const measured = await deps.queryPiiRedactionSpendTotal({
            organizationId,
            billingMonth,
            usageBilledSinceMs,
          });
          return notBelowReportedInNarrowedWindow({
            measured,
            meter: PII_REDACTION_USD_EVENT_NAME,
            organizationId,
            billingMonth,
            // The acceptance narrows the month as the line does; only the spend read knows it.
            usageBilledSinceMs:
              measured.outcome === "counted" ? measured.fromMs : usageBilledSinceMs,
            lastReportedTotal,
          });
        },
        toValue: instantEvalMeterUnitsToUsd,
        identifier: piiRedactionMeterIdentifier,
      },
    ];
  }

  static getAggregateId(payload: ReportUsageForMonthCommandData): string {
    return payload.organizationId;
  }

  static getSpanAttributes(
    payload: ReportUsageForMonthCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.organizationId": payload.organizationId,
      "payload.billingMonth": payload.billingMonth,
    };
  }

  async handle(command: Command<ReportUsageForMonthCommandData>): Promise<never[]> {
    const { organizationId, billingMonth, tenantId, billableEvents, countedEventId, trigger } =
      command.data;

    // Assigned on every path that reaches the dispatch below: the catch
    // throws, so there is no third outcome to default to.
    let shouldSelfDispatch: boolean;
    try {
      // 1. Skip conditions
      let lookup = await this.deps.organizationCache.find(organizationId);
      if (!lookup) {
        lookup = await this.deps.organizations.getOrganizationForBilling(organizationId);
        // The skip verdicts are cached too. Only a hit was cached before, so
        // the organizations that reach this handler and can never do anything
        // here were the only ones paying for the query every time.
        await this.deps.organizationCache.set(organizationId, lookup);
      }

      // The meter's one rule, shared with the usage-billing fact (ADR-174 decision 12).
      const verdict = usageBilledOf({ lookup });
      if (!verdict.usageBilled) {
        // Only a missing organization warns: a free or legacy plan reaching here is the system
        // working as designed (dispatch has no view on pricing), so warn would put a permanent,
        // recurring line in front of whoever greps for warnings during an incident.
        if (verdict.reason === "not_found") {
          logger.warn({ organizationId }, "organization not found, skipping");
        } else {
          logger.debug({ organizationId }, NOT_USAGE_BILLED_LOG[verdict.reason]);
        }
        return [];
      }

      const org = verdict.organization;
      const since = usageBilledSinceInMonth({ billingMonth, periods: org.growthSeatPeriods });
      const usageBilledSinceMs = since.outcome === "since" ? since.startMs : null;

      // 2. Report for billing month, one meter after the other. A meter that
      // fails does not stop the next: each keeps its own checkpoint and its
      // own breaker.
      shouldSelfDispatch = false;
      for (const meter of this.meters) {
        shouldSelfDispatch =
          (await this.reportOneMeter({
            meter,
            organizationId,
            billingMonth,
            stripeCustomerId: org.stripeCustomerId,
            contract: org.contract,
            usageBilledSinceMs,
            billableEvents,
            countedEventId,
          })) || shouldSelfDispatch;
      }
    } catch (error) {
      // Each meter keeps its own failure; one before them (the organization
      // lookup) is raised so the command is retried, never a lost month's tick.
      logger.error(
        { organizationId, billingMonth, error },
        "unexpected error in usage reporting command handler; the command will be retried",
      );
      this.deps.errorReporter.capture(toError(error), {
        handler: "reportUsageForMonth",
        organizationId,
        billingMonth,
      });
      throw error;
    }

    // 3. Self-dispatch for convergence (outside try/catch so failures propagate). It
    // carries this command's event id, so it never stands in for a newer count.
    if (shouldSelfDispatch) {
      await this.deps.selfDispatch({
        organizationId,
        billingMonth,
        tenantId,
        occurredAt: nowInstant().epochMilliseconds,
        billableEvents,
        countedEventId,
      });
    }

    // 4. A spend report cannot tell a ledger row still being written from one that is not there,
    // so it sends exactly one follow-up; the follow-up sends none (ADR-174 decision 20).
    if (trigger === "spend_confirmed") {
      await this.deps.selfDispatch({
        organizationId,
        billingMonth,
        tenantId,
        occurredAt: nowInstant().epochMilliseconds,
        trigger: "spend_follow_up",
      });
    }

    return [];
  }

  /**
   * One meter's report, with its failure kept to itself: a throw here would
   * otherwise skip every meter after it, with no self-dispatch to come back.
   * Answers whether another tick is owed, which a failure always is.
   */
  private async reportOneMeter(input: {
    meter: BillingMeter;
    organizationId: string;
    billingMonth: string;
    stripeCustomerId: string;
    contract: UsageBillingContract;
    usageBilledSinceMs: number | null;
    billableEvents: number | undefined;
    countedEventId: string | undefined;
  }): Promise<boolean> {
    try {
      return await this.reportForBillingMonth(input);
    } catch (error) {
      logger.error(
        {
          organizationId: input.organizationId,
          billingMonth: input.billingMonth,
          meter: input.meter.eventName,
          error,
        },
        "usage reporting failed for one meter, continuing with the rest",
      );
      this.deps.errorReporter.capture(toError(error), {
        handler: "reportUsageForMonth",
        organizationId: input.organizationId,
        billingMonth: input.billingMonth,
        meter: input.meter.eventName,
      });

      return true;
    }
  }

  /**
   * Whether the meter may report, and the start its month bills from: the later of the seat start
   * and its line's (ADR-174 decision 26). Held without a line, failed when the read threw; a failed
   * read counts on the checkpoint like a failed send, so the breaker stops one that keeps failing.
   */
  private async priceGate(input: {
    meter: BillingMeter;
    organizationId: string;
    billingMonth: string;
    stripeCustomerId: string;
    contract: UsageBillingContract;
    usageBilledSinceMs: number | null;
    billableEvents: number | undefined;
    lastReportedTotal: number;
    consecutiveFailures: number;
  }): Promise<
    { outcome: "priced"; usageBilledSinceMs: number | null } | { outcome: "held" | "failed" }
  > {
    const { meter, organizationId, billingMonth, stripeCustomerId, contract } = input;
    let line: PriceLine;
    try {
      line = await meter.priceLine({ stripeCustomerId, contract, billingMonth });
    } catch (error) {
      await this.recordPriceReadFailure({ ...input, error: toError(error) });
      return { outcome: "failed" };
    }
    if (line.carried) {
      const since = meterBilledSince({
        usageBilledSinceMs: input.usageBilledSinceMs,
        lineAddedAtMs: line.addedAtMs,
      });
      return {
        outcome: "priced",
        usageBilledSinceMs: since.outcome === "since" ? since.startMs : null,
      };
    }

    const measured = await meter.queryTotal({
      organizationId,
      billingMonth,
      billableEvents: input.billableEvents,
      usageBilledSinceMs: input.usageBilledSinceMs,
      lastReportedTotal: input.lastReportedTotal,
    });
    const held = measured.outcome === "counted" ? measured.total - input.lastReportedTotal : 0;
    const fields = { organizationId, billingMonth, meter: meter.eventName };
    if (held > 0) {
      logger.warn(
        { ...fields, heldValue: meter.toValue(held) },
        "subscription has no price for this meter; holding its usage, billed only from when the line is added",
      );
    } else {
      logger.debug(fields, "subscription has no price for this meter and nothing to hold");
    }
    await this.clearReadFailures(input);
    return { outcome: "held" };
  }

  /** A read that worked and sent nothing ends a run of failed reads, so they stay consecutive. */
  private async clearReadFailures({
    meter,
    organizationId,
    billingMonth,
    lastReportedTotal,
    consecutiveFailures,
  }: {
    meter: BillingMeter;
    organizationId: string;
    billingMonth: string;
    lastReportedTotal: number;
    consecutiveFailures: number;
  }): Promise<void> {
    if (consecutiveFailures === 0) return;
    await this.deps.billingCheckpoints.confirm({
      organizationId,
      billingMonth,
      meter: meter.eventName,
      lastReportedTotal,
    });
  }

  private async recordPriceReadFailure({
    meter,
    organizationId,
    billingMonth,
    lastReportedTotal,
    consecutiveFailures,
    error,
  }: {
    meter: BillingMeter;
    organizationId: string;
    billingMonth: string;
    lastReportedTotal: number;
    consecutiveFailures: number;
    error: Error;
  }): Promise<void> {
    logger.error(
      { organizationId, billingMonth, meter: meter.eventName, error, consecutiveFailures },
      "could not read whether the subscription prices this meter; holding the month and retrying",
    );
    this.deps.errorReporter.capture(error, {
      handler: "reportUsageForMonth",
      organizationId,
      billingMonth,
      meter: meter.eventName,
    });
    await this.deps.billingCheckpoints.incrementFailures({
      organizationId,
      billingMonth,
      meter: meter.eventName,
      lastReportedTotal,
      pendingReportedTotal: null,
      consecutiveFailures: consecutiveFailures + 1,
    });
  }

  /** Crash recovery: a previous run wrote the intent but never confirmed, so it is resent. */
  private async recoverPendingTotal({
    checkpoint,
    ...input
  }: {
    meter: BillingMeter;
    checkpoint: BillingCheckpoint & { pendingReportedTotal: number };
    organizationId: string;
    billingMonth: string;
    stripeCustomerId: string;
    contract: UsageBillingContract;
    lastReportedTotal: number;
    consecutiveFailures: number;
  }): Promise<TargetChoice> {
    const targetTotal = checkpoint.pendingReportedTotal;
    logger.info(
      {
        organizationId: input.organizationId,
        billingMonth: input.billingMonth,
        targetTotal,
        lastReportedTotal: input.lastReportedTotal,
      },
      "recovering pending checkpoint from previous crash",
    );
    const verdict = await this.checkPendingBeforeReplay({ ...input, checkpoint, targetTotal });
    if (verdict === "replay") return { kind: "send", targetTotal };
    return { kind: "stop", selfDispatch: verdict !== "hold" };
  }

  /**
   * A pending total older than Stripe's identifier memory is replayed only when the meter shows its
   * send never landed; one that landed is confirmed unsent, and anything unclear holds the month
   * for an operator, so a customer is never charged twice (ADR-201, pending totals).
   */
  private async checkPendingBeforeReplay({
    meter,
    checkpoint,
    organizationId,
    billingMonth,
    stripeCustomerId,
    contract,
    lastReportedTotal,
    targetTotal,
    consecutiveFailures,
  }: {
    meter: BillingMeter;
    checkpoint: BillingCheckpoint;
    organizationId: string;
    billingMonth: string;
    stripeCustomerId: string;
    contract: UsageBillingContract;
    lastReportedTotal: number;
    targetTotal: number;
    consecutiveFailures: number;
  }): Promise<"replay" | "landed" | "retry" | "hold"> {
    const check = checkPendingReplay({
      pendingSinceMs: checkpoint.pendingSinceMs,
      lastWriteMs: checkpoint.lastWriteMs,
      nowMs: nowInstant().epochMilliseconds,
    });
    if (check.kind === "fresh") return "replay";
    const context = { organizationId, billingMonth, meter: meter.eventName, targetTotal };
    // A connected customer's send is dated at its month's end, so no window isolates it.
    if (check.kind === "unknown" || contract === "connected") {
      return this.holdStalePending({ ...context, reason: "send time unknown" });
    }
    let meteredValue: number;
    try {
      meteredValue = await this.deps.meterUsageBetween({
        meter: meter.catalogueMeter,
        stripeCustomerId,
        startTimeSec: check.startTimeSec,
        endTimeSec: check.endTimeSec,
      });
    } catch (error) {
      logger.warn({ ...context, error }, "stale pending total: the meter summary read failed");
      await this.deps.billingCheckpoints.incrementFailures({
        organizationId,
        billingMonth,
        meter: meter.eventName,
        lastReportedTotal,
        pendingReportedTotal: targetTotal,
        consecutiveFailures: consecutiveFailures + 1,
      });
      return "retry";
    }
    const verdict = settleStalePending({
      meteredValue,
      pendingValue: meter.toValue(targetTotal - lastReportedTotal),
    });
    if (verdict === "landed") {
      logger.info(context, "stale pending total already landed in Stripe; confirming it unsent");
      await this.deps.billingCheckpoints.confirm({
        organizationId,
        billingMonth,
        meter: meter.eventName,
        lastReportedTotal: targetTotal,
      });
    }
    if (verdict === "hold") {
      return this.holdStalePending({ ...context, reason: "meter summary is not this send alone" });
    }
    return verdict;
  }

  private holdStalePending(context: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    targetTotal: number;
    reason: string;
  }): "hold" {
    logger.error(
      context,
      "ALARM: stale pending meter total held; replaying it could charge twice. Manual check needed.",
    );
    this.deps.errorReporter.capture(
      new Error(`Stale pending meter total held: ${context.reason}`),
      {
        handler: "reportUsageForMonth",
        ...context,
      },
    );
    return "hold";
  }

  /**
   * Two-phase checkpoint, for one meter: writes `pendingReportedTotal` before
   * calling Stripe (intent), then on success promotes it to
   * `lastReportedTotal`. Returns true when self-dispatch should fire.
   */
  private async reportForBillingMonth({
    meter,
    organizationId,
    billingMonth,
    stripeCustomerId,
    contract,
    usageBilledSinceMs,
    billableEvents,
    countedEventId,
  }: {
    meter: BillingMeter;
    organizationId: string;
    billingMonth: string;
    stripeCustomerId: string;
    contract: UsageBillingContract;
    usageBilledSinceMs: number | null;
    billableEvents: number | undefined;
    countedEventId: string | undefined;
  }): Promise<boolean> {
    if (!meter.isProvisioned()) {
      // Nothing is read or written, so the first report after the mapping carries the month.
      logger.debug(
        { organizationId, billingMonth, meter: meter.eventName },
        "Stripe meter is not mapped for this mode; leaving the month's usage unreported until it is",
      );
      return false;
    }
    const checkpoint = await this.deps.billingCheckpoints.findCheckpoint({
      organizationId,
      billingMonth,
      meter: meter.eventName,
    });

    const lastReportedTotal = checkpoint?.lastReportedTotal ?? 0;
    const consecutiveFailures = checkpoint?.consecutiveFailures ?? 0;

    // Circuit-breaker: stop self-dispatch after too many consecutive failures
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      logger.error(
        {
          organizationId,
          billingMonth,
          meter: meter.eventName,
          consecutiveFailures,
        },
        "ALARM: circuit-breaker tripped — consecutive failures exceeded threshold, " +
          "stopping self-dispatch. Manual investigation required.",
      );
      return false;
    }

    let billedSinceMs = usageBilledSinceMs;
    // A pending total is replayed whatever the price says, before Stripe forgets its identifier.
    if (checkpoint?.pendingReportedTotal == null) {
      const gate = await this.priceGate({
        meter,
        organizationId,
        billingMonth,
        stripeCustomerId,
        contract,
        usageBilledSinceMs,
        billableEvents,
        lastReportedTotal,
        consecutiveFailures,
      });
      if (gate.outcome !== "priced") return gate.outcome === "failed";
      billedSinceMs = gate.usageBilledSinceMs;
    }

    const choice =
      checkpoint?.pendingReportedTotal != null
        ? await this.recoverPendingTotal({
            meter,
            checkpoint: { ...checkpoint, pendingReportedTotal: checkpoint.pendingReportedTotal },
            organizationId,
            billingMonth,
            stripeCustomerId,
            contract,
            lastReportedTotal,
            consecutiveFailures,
          })
        : sendOrStop(
            await this.nextTargetTotal({
              meter,
              organizationId,
              billingMonth,
              contract,
              usageBilledSinceMs: billedSinceMs,
              billableEvents,
              countedEventId,
              checkpoint,
              lastReportedTotal,
            }),
          );
    if (choice.kind === "stop") return choice.selfDispatch;
    const targetTotal = choice.targetTotal;

    // Compute delta and report to Stripe
    const delta = targetTotal - lastReportedTotal;
    if (delta === 0) {
      logger.debug(
        { organizationId, billingMonth, targetTotal, lastReportedTotal },
        "zero delta, skipping Stripe report",
      );
      return false;
    }
    if (delta < 0) {
      logger.info(
        { organizationId, billingMonth, targetTotal, lastReportedTotal, delta },
        "lower corrected total, sending a negative adjustment",
      );
    }

    const identifier = meter.identifier({
      organizationId,
      billingMonth,
      lastReportedTotal,
      targetTotal,
    });

    const usageReportingService = this.deps.getUsageReportingService();
    if (!usageReportingService) {
      logger.error(
        { organizationId, billingMonth },
        "usageReportingService not available — billing requires isSaas, this is a configuration error",
      );
      return false;
    }

    try {
      const results = await usageReportingService.reportUsageDelta({
        stripeCustomerId,
        organizationId,
        events: [
          {
            eventName: meter.eventName,
            identifier,
            timestamp: meterTimestampFor({
              contract,
              billingMonth,
              nowMs: nowInstant().epochMilliseconds,
            }),
            value: meter.toValue(delta),
          },
        ],
      });

      const result = results[0];

      if (!result?.reported) {
        // Permanent Stripe rejection: do NOT update checkpoint.
        logger.error(
          {
            organizationId,
            billingMonth,
            identifier,
            delta,
            error: result?.error,
          },
          "Stripe permanently rejected meter event, checkpoint NOT updated",
        );
        this.deps.errorReporter.capture(
          new Error(`Stripe rejected meter event: ${result?.error ?? "unknown"}`),
          {
            handler: "reportUsageForMonth",
            organizationId,
            identifier,
            delta,
            stripeError: result?.error,
          },
        );

        // Clear pending so subsequent runs don't replay the rejected delta forever.
        await this.deps.billingCheckpoints.clearPendingAndIncrementFailures({
          organizationId,
          billingMonth,
          meter: meter.eventName,
          consecutiveFailures: consecutiveFailures + 1,
        });

        return false;
      }

      // Phase 2: Confirm checkpoint - promote to lastReportedTotal, clear pending, reset failures.
      await this.deps.billingCheckpoints.confirm({
        organizationId,
        billingMonth,
        meter: meter.eventName,
        lastReportedTotal: targetTotal,
      });

      logger.debug(
        {
          organizationId,
          billingMonth,
          identifier,
          delta,
          targetTotal,
        },
        "usage reported and checkpoint updated successfully",
      );

      return true;
    } catch (error) {
      // Transient error (Stripe rate limit, network, etc.)
      // Increment consecutive failures, but allow self-dispatch for convergence
      logger.warn(
        { organizationId, billingMonth, error },
        "transient error reporting usage to Stripe, will retry via self-dispatch",
      );

      await this.deps.billingCheckpoints.incrementFailures({
        organizationId,
        billingMonth,
        meter: meter.eventName,
        lastReportedTotal,
        pendingReportedTotal: targetTotal,
        consecutiveFailures: consecutiveFailures + 1,
      });

      return true;
    }
  }

  /**
   * The total a fresh run reports, its intent written, or undefined when there is
   * nothing to report: no total, a stale month_counted, or no change.
   */
  private async nextTargetTotal({
    meter,
    organizationId,
    billingMonth,
    contract,
    usageBilledSinceMs,
    billableEvents,
    countedEventId,
    checkpoint,
    lastReportedTotal,
  }: {
    meter: BillingMeter;
    organizationId: string;
    billingMonth: string;
    contract: UsageBillingContract;
    usageBilledSinceMs: number | null;
    billableEvents: number | undefined;
    countedEventId: string | undefined;
    checkpoint: BillingCheckpoint | null;
    lastReportedTotal: number;
  }): Promise<number | undefined> {
    // A count no newer than the one applied is stale or a convergence retry: nothing to do.
    const cursor = meter.followsCountedEvent ? countedEventId : undefined;
    const appliedCursor = checkpoint?.lastCountedEventId;
    if (cursor !== undefined && appliedCursor != null && cursor <= appliedCursor) {
      logger.debug(
        { organizationId, billingMonth, countedEventId: cursor, appliedCursor },
        "month_counted no newer than the one applied, skipping",
      );
      return undefined;
    }

    // Normal path: the meter's total for the month.
    const totalResult = await meter.queryTotal({
      organizationId,
      billingMonth,
      billableEvents,
      usageBilledSinceMs,
      lastReportedTotal,
    });

    if (totalResult.outcome === "unavailable") {
      // No total to report for this meter
      return undefined;
    }

    const currentTotal = totalWithinContractCeiling({
      measured: totalResult.total,
      ceiling: await meter.ceiling({ organizationId, billingMonth, contract }),
      organizationId,
      billingMonth,
      meter,
    });

    // A lower total is a correction, sent as a negative meter event (Stripe sums them).
    if (currentTotal === lastReportedTotal) {
      logger.debug(
        {
          organizationId,
          billingMonth,
          currentTotal,
          lastReportedTotal,
        },
        "no change in billable events, skipping",
      );
      await this.clearReadFailures({
        meter,
        organizationId,
        billingMonth,
        lastReportedTotal,
        consecutiveFailures: checkpoint?.consecutiveFailures ?? 0,
      });
      if (cursor !== undefined) {
        await this.deps.billingCheckpoints.recordCountedEvent({
          organizationId,
          billingMonth,
          meter: meter.eventName,
          countedEventId: cursor,
        });
      }
      return undefined;
    }

    // Phase 1: Write intent (pendingReportedTotal) before calling Stripe.
    await this.deps.billingCheckpoints.writeIntent({
      organizationId,
      billingMonth,
      meter: meter.eventName,
      lastReportedTotal,
      pendingReportedTotal: currentTotal,
      pendingSinceMs: nowInstant().epochMilliseconds,
      countedEventId: cursor,
    });

    return currentTotal;
  }
}
