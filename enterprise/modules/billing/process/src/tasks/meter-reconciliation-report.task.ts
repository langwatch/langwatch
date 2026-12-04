// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { StripeMeterMap } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";
import { nowInstant } from "@langwatch/time";

import type { StripeMetersChannel } from "../channels/stripe-meters.channel.ts";
import { BILLABLE_EVENTS_EVENT_NAME } from "../eventing/report-usage-for-month.commands.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type {
  BillingCheckpointRepository,
  BillingCheckpointRow,
} from "../repositories/billing-checkpoint.repository.ts";
import {
  billingMonthWindowMs,
  INSTANT_EVAL_USD_EVENT_NAME,
  instantEvalMeterUnitsToUsd,
} from "../rules/instant-eval-meter.rules.ts";
import { PII_REDACTION_USD_EVENT_NAME } from "../rules/pii-redaction-meter.rules.ts";

const logger = createLogger("langwatch:task:meter-reconciliation-report");

/** Organizations read per page of checkpoints. */
const ORGANIZATION_PAGE_SIZE = 100;

const MS_PER_MINUTE = 60_000;

/** A meter the reporter sends to: its Stripe id and the value one checkpoint unit carries. */
export type ReportedMeter = Readonly<{
  eventName: string;
  meterId: string;
  toValue: (units: number) => number;
}>;

/** The meters this Stripe mode maps, each with the unit its checkpoint counts in. */
export function reportedMetersOf({ meterIds }: { meterIds: StripeMeterMap }): ReportedMeter[] {
  const candidates = [
    {
      eventName: BILLABLE_EVENTS_EVENT_NAME,
      meterId: meterIds.BILLABLE_EVENTS,
      toValue: (units: number) => units,
    },
    {
      eventName: INSTANT_EVAL_USD_EVENT_NAME,
      meterId: meterIds.INSTANT_EVAL_USD,
      toValue: instantEvalMeterUnitsToUsd,
    },
    {
      eventName: PII_REDACTION_USD_EVENT_NAME,
      meterId: meterIds.PII_REDACTION_USD,
      toValue: instantEvalMeterUnitsToUsd,
    },
  ];
  return candidates.flatMap(({ meterId, ...meter }) => (meterId ? [{ ...meter, meterId }] : []));
}

/** One organization's meter, compared over every month it was reported for. Values in the meter's own unit. */
export type MeterComparison = Readonly<{
  organizationId: string;
  stripeCustomerId: string;
  meter: string;
  firstMonth: string;
  lastMonth: string;
  ourTotal: number;
  stripeTotal: number;
}>;

/** The report as it is built, organization by organization. */
type Tally = {
  organizationsChecked: number;
  /** Stripe holds more than billing recorded as sent. */
  stripeAbove: (MeterComparison & { excess: number })[];
  /** Not judged: a send still in flight, or a Stripe customer more than one organization reports to. */
  recheck: (MeterComparison & {
    reason: "pending" | "shared_customer";
    pendingMonths: readonly string[];
  })[];
  matched: number;
  stripeBelowOurs: number;
  skippedNoStripeCustomer: number;
  /** Checkpoint rows on a meter this Stripe mode does not map. */
  skippedUnmappedMeter: number;
  failed: { organizationId: string; meter: string; error: string }[];
};

export type MeterReconciliationReport = Readonly<Tally>;

/**
 * Read-only. Stripe's summaries cannot tell months apart (a Cloud event is dated when it was sent,
 * so a month's tail lands in the next), so each organization's meter is compared over all its
 * months at once: Stripe's sum from its first month's start until now against the sum of totals.
 */
export async function reconcileMeterTotals({
  checkpoints,
  organizations,
  meters,
  reportedMeters,
  organizationId,
  signal,
  nowMs = nowInstant().epochMilliseconds,
}: {
  checkpoints: Pick<
    BillingCheckpointRepository,
    "listOrganizationIds" | "findCheckpointsOfOrganization"
  >;
  organizations: Pick<BillingAccountFactsRepository, "findStripeCustomerId">;
  meters: Pick<StripeMetersChannel, "listEventSummaries">;
  reportedMeters: readonly ReportedMeter[];
  /** Checks only this organization when given. */
  organizationId?: string;
  signal?: AbortSignal;
  nowMs?: number;
}): Promise<MeterReconciliationReport> {
  const byEventName = new Map(reportedMeters.map((meter) => [meter.eventName, meter]));
  // Summaries take minute-aligned bounds; flooring now only leaves out the last seconds.
  const endTime = Math.floor(nowMs / MS_PER_MINUTE) * 60;
  const tally: Tally = {
    organizationsChecked: 0,
    stripeAbove: [],
    recheck: [],
    matched: 0,
    stripeBelowOurs: 0,
    skippedNoStripeCustomer: 0,
    skippedUnmappedMeter: 0,
    failed: [],
  };
  const organizationsOfCustomer = new Map<string, Set<string>>();

  for await (const id of organizationIdsOf({ checkpoints, organizationId })) {
    if (signal?.aborted) break;
    tally.organizationsChecked++;
    const stripeCustomerId = await organizations.findStripeCustomerId(id);
    if (!stripeCustomerId) {
      tally.skippedNoStripeCustomer++;
      continue;
    }
    organizationsOfCustomer.set(
      stripeCustomerId,
      (organizationsOfCustomer.get(stripeCustomerId) ?? new Set()).add(id),
    );
    const owner = { organizationId: id, stripeCustomerId };
    const stripeTotals = await readStripeTotals({
      ...owner,
      rows: await checkpoints.findCheckpointsOfOrganization({ organizationId: id }),
      byEventName,
      meters,
      endTime,
      tally,
    });
    // Read again after Stripe: a send that landed before the Stripe read is now confirmed or
    // pending, so an in-flight send is never read as Stripe holding more.
    const settled = groupByMeter(
      await checkpoints.findCheckpointsOfOrganization({ organizationId: id }),
    );
    for (const [meterName, { meter, stripeTotal }] of stripeTotals) {
      judge({ ...owner, meter, rows: settled.get(meterName) ?? [], stripeTotal, tally });
    }
  }

  // Stripe sums a customer's usage whichever organization sent it, so a shared customer is not judged.
  const shared = (line: MeterComparison) =>
    (organizationsOfCustomer.get(line.stripeCustomerId)?.size ?? 0) > 1;
  const stripeAbove = tally.stripeAbove.filter((line) => !shared(line));
  const recheck = [
    ...tally.recheck,
    ...tally.stripeAbove.filter(shared).map(({ excess: _excess, ...line }) => ({
      ...line,
      reason: "shared_customer" as const,
      pendingMonths: [],
    })),
  ];

  return { ...tally, stripeAbove, recheck };
}

/** Stripe's sum for each mapped meter the organization holds checkpoints on, from its first month. */
async function readStripeTotals({
  organizationId,
  stripeCustomerId,
  rows,
  byEventName,
  meters,
  endTime,
  tally,
}: {
  organizationId: string;
  stripeCustomerId: string;
  rows: readonly BillingCheckpointRow[];
  byEventName: ReadonlyMap<string, ReportedMeter>;
  meters: Pick<StripeMetersChannel, "listEventSummaries">;
  endTime: number;
  tally: Tally;
}): Promise<Map<string, { meter: ReportedMeter; stripeTotal: number }>> {
  const totals = new Map<string, { meter: ReportedMeter; stripeTotal: number }>();
  for (const [meterName, meterRows] of groupByMeter(rows)) {
    const meter = byEventName.get(meterName);
    const firstMonth = meterRows[0]?.billingMonth;
    if (!meter || firstMonth === undefined) {
      tally.skippedUnmappedMeter += meterRows.length;
      continue;
    }
    try {
      const summaries = await meters.listEventSummaries({
        meterId: meter.meterId,
        customerId: stripeCustomerId,
        startTime: billingMonthWindowMs(firstMonth).fromMs / 1000,
        endTime,
      });
      const stripeTotal = summaries.reduce((sum, { aggregatedValue }) => sum + aggregatedValue, 0);
      totals.set(meterName, { meter, stripeTotal });
    } catch (error) {
      tally.failed.push({ organizationId, meter: meterName, error: String(error) });
    }
  }
  return totals;
}

/** Files one meter as above, to recheck, matched or below. */
function judge({
  organizationId,
  stripeCustomerId,
  meter,
  rows,
  stripeTotal,
  tally,
}: {
  organizationId: string;
  stripeCustomerId: string;
  meter: ReportedMeter;
  rows: readonly BillingCheckpointRow[];
  stripeTotal: number;
  tally: Tally;
}): void {
  const { line, excessUnits } = compare({
    organizationId,
    stripeCustomerId,
    meter,
    rows,
    stripeTotal,
  });
  const pendingMonths = rows
    .filter((row) => row.pendingReportedTotal !== null)
    .map((row) => row.billingMonth);
  if (pendingMonths.length > 0) {
    tally.recheck.push({ ...line, reason: "pending", pendingMonths });
  } else if (excessUnits > 0) {
    tally.stripeAbove.push({ ...line, excess: meter.toValue(excessUnits) });
  } else if (excessUnits === 0) {
    tally.matched++;
  } else {
    tally.stripeBelowOurs++;
  }
}

async function* organizationIdsOf({
  checkpoints,
  organizationId,
}: {
  checkpoints: Pick<BillingCheckpointRepository, "listOrganizationIds">;
  organizationId: string | undefined;
}): AsyncGenerator<string> {
  if (organizationId !== undefined) {
    yield organizationId;
    return;
  }
  let after: string | undefined;
  do {
    const page = await checkpoints.listOrganizationIds({ after, limit: ORGANIZATION_PAGE_SIZE });
    yield* page.ids;
    after = page.next ?? undefined;
  } while (after !== undefined);
}

function groupByMeter(rows: readonly BillingCheckpointRow[]): Map<string, BillingCheckpointRow[]> {
  const byMeter = new Map<string, BillingCheckpointRow[]>();
  const byMonth = rows.toSorted((a, b) => a.billingMonth.localeCompare(b.billingMonth));
  for (const row of byMonth) byMeter.set(row.meter, [...(byMeter.get(row.meter) ?? []), row]);
  return byMeter;
}

/** Compared in checkpoint units, Stripe's figure rounded to one: a float never decides the verdict. */
function compare({
  organizationId,
  stripeCustomerId,
  meter,
  rows,
  stripeTotal,
}: {
  organizationId: string;
  stripeCustomerId: string;
  meter: ReportedMeter;
  rows: readonly BillingCheckpointRow[];
  stripeTotal: number;
}): { line: MeterComparison; excessUnits: number } {
  const ourUnits = rows.reduce((sum, row) => sum + row.lastReportedTotal, 0);
  const stripeUnits = Math.round(stripeTotal / meter.toValue(1));
  return {
    line: {
      organizationId,
      stripeCustomerId,
      meter: meter.eventName,
      firstMonth: rows[0]?.billingMonth ?? "",
      lastMonth: rows.at(-1)?.billingMonth ?? "",
      ourTotal: meter.toValue(ourUnits),
      stripeTotal: meter.toValue(stripeUnits),
    },
    excessUnits: stripeUnits - ourUnits,
  };
}

/** What the task asks Stripe through, composed only when it runs; nothing without a key. */
export type MeterReconciliationStripe = Readonly<{
  meters: Pick<StripeMetersChannel, "listEventSummaries">;
  meterIds: StripeMeterMap;
}>;

/**
 * The task-launcher entry: `pnpm task meter-reconciliation-report [--organization <id>]`.
 * Lists each organization's meter where Stripe's total is above billing's recorded total.
 */
export class MeterReconciliationReportTask extends Task {
  readonly name = "meter-reconciliation-report";
  readonly description =
    "Read-only: reconciles each organization's Stripe meter totals with billing's recorded totals; writes nothing to Stripe or the database.";

  private constructor(
    private readonly peers: {
      checkpoints: Pick<
        BillingCheckpointRepository,
        "listOrganizationIds" | "findCheckpointsOfOrganization"
      >;
      organizations: Pick<BillingAccountFactsRepository, "findStripeCustomerId">;
      stripe: () => MeterReconciliationStripe | undefined;
    },
  ) {
    super();
  }

  static create(peers: {
    checkpoints: Pick<
      BillingCheckpointRepository,
      "listOrganizationIds" | "findCheckpointsOfOrganization"
    >;
    organizations: Pick<BillingAccountFactsRepository, "findStripeCustomerId">;
    stripe: () => MeterReconciliationStripe | undefined;
  }): MeterReconciliationReportTask {
    return new MeterReconciliationReportTask(peers);
  }

  async run({ args, signal }: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    const stripe = this.peers.stripe();
    if (!stripe) throw new Error("STRIPE_SECRET_KEY is required to read Stripe's meter summaries");
    const flag = args.indexOf("--organization");
    const report = await reconcileMeterTotals({
      checkpoints: this.peers.checkpoints,
      organizations: this.peers.organizations,
      meters: stripe.meters,
      reportedMeters: reportedMetersOf({ meterIds: stripe.meterIds }),
      organizationId: flag >= 0 ? args[flag + 1] : undefined,
      signal,
    });
    for (const line of report.stripeAbove) {
      logger.info(line, "Stripe meter total above billing's recorded total");
    }
    for (const line of report.recheck) logger.info(line, "meter to recheck");
    for (const failure of report.failed) logger.warn(failure, "could not read Stripe's summary");
    const { stripeAbove, recheck, failed, ...counts } = report;
    logger.info(
      {
        ...counts,
        stripeAbove: stripeAbove.length,
        recheck: recheck.length,
        failed: failed.length,
      },
      "meter reconciliation report",
    );
  }
}
