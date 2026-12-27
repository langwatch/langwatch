/**
 * pii.usage_by_org: per organization and UTC day, the PII model's ledger with our estimated cost,
 * beside data-privacy's tallied usage. pii.presidio_by_org: what Presidio read instead (ADR-202).
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import {
  type DataPrivacyApi,
  PII_REDACTION_MODEL_ANSWERED_OUTCOMES,
  PII_REDACTION_MODEL_NO_PRESIDIO_OUTCOMES,
} from "@langwatch/data-privacy-contract";
import type { BillingApi, CreditPayer } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import {
  isoOfMs,
  pageInputOf,
  pageOf,
  PROJECT_READS_IN_FLIGHT,
  rangeOf,
} from "../rules/staff-access-function.rules.ts";
import { foldPresidioUsage } from "../rules/staff-access-pii-presidio.rules.ts";
import { foldPiiUsage, type PiiFigures } from "../rules/staff-access-pii-usage.rules.ts";
import { mostFirstKey } from "../rules/staff-access-platform-function.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NANO_USD_PER_MICRO_USD = 1_000;

type PiiUsageReadsDeps = Readonly<{
  dataPrivacy: Pick<DataPrivacyApi, "findPiiRedactionUsage">;
  gateway: Pick<GatewayApi, "findPiiRedactionSpendDays">;
  organizations: Pick<OrganizationApi, "findProvisioningSummary">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  billing: Pick<BillingApi, "getCreditPayer">;
}>;

type OrganizationFacts = {
  slug: string | null;
  plan: string | null;
  paid: boolean | null;
  payer: CreditPayer;
};

/** The PII usage read, through data-privacy's, gateway's and organization's `*Api` (§3). */
export class StaffAccessPiiUsageReadsService {
  private constructor(private readonly deps: PiiUsageReadsDeps) {}

  static create(deps: PiiUsageReadsDeps): StaffAccessPiiUsageReadsService {
    return new StaffAccessPiiUsageReadsService(deps);
  }

  /**
   * Both sources read the whole UTC days the range touches, so a day's ledger and tally agree.
   * Organizations page most estimated cost first; only the page's organizations are looked up.
   */
  async usageByOrg({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"pii.usage_by_org">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"pii.usage_by_org">> {
    const range = rangeOf({
      since: input.since,
      ...(input.until ? { until: input.until } : {}),
      at,
    });
    const since = range.since.epochMilliseconds;
    const until = range.until.epochMilliseconds;
    const fromMs = Math.floor(since / DAY_MS) * DAY_MS;
    const toMs = Math.floor((until - 1) / DAY_MS) * DAY_MS + DAY_MS;
    const [ledger, usage] = await Promise.all([
      this.deps.gateway.findPiiRedactionSpendDays({ fromMs, toMs }),
      this.deps.dataPrivacy.findPiiRedactionUsage({ since, until }),
    ]);
    const fold = foldPiiUsage({
      ledgerDays: ledger.days,
      usage,
      notPresidio: [
        ...PII_REDACTION_MODEL_ANSWERED_OUTCOMES,
        ...PII_REDACTION_MODEL_NO_PRESIDIO_OUTCOMES,
      ],
    });
    const organizations = pageOf({
      rows: fold.organizations,
      keyOf: (row) =>
        mostFirstKey({
          count: Math.round(row.costNanoUsd / NANO_USD_PER_MICRO_USD),
          id: row.organizationId,
        }),
      name: "pii.usage_by_org.organizations",
      ...pageInputOf(input),
    });
    const facts = await this.organizationFactsOf(
      organizations.items.map((row) => row.organizationId),
    );
    return {
      ledgerServersUnread: ledger.unreadServers,
      ...figuresOf(fold),
      days: pageOf({
        rows: fold.days.map((row) => ({
          day: isoOfMs(row.day),
          organizations: row.organizations,
          ...figuresOf(row),
        })),
        keyOf: (row) => row.day,
        name: "pii.usage_by_org.days",
      }),
      organizations: {
        ...organizations,
        items: organizations.items.map((row) => ({
          organizationId: row.organizationId,
          ...(facts.get(row.organizationId) ?? NO_FACTS),
          ...figuresOf(row),
          days: pageOf({
            rows: row.days.map((day) => ({ day: isoOfMs(day.day), ...figuresOf(day) })),
            keyOf: (day) => day.day,
            name: "pii.usage_by_org.organizations.days",
          }),
        })),
      },
    };
  }

  /** Organizations whose traces Presidio read, most batches first, with their levels and why. */
  async presidioByOrg({
    input,
    at,
  }: {
    input: StaffAccessFunctionInput<"pii.presidio_by_org">;
    at: Instant;
  }): Promise<StaffAccessFunctionOutput<"pii.presidio_by_org">> {
    const range = rangeOf({
      since: input.since,
      ...(input.until ? { until: input.until } : {}),
      at,
    });
    const usage = await this.deps.dataPrivacy.findPiiRedactionUsage({
      since: range.since.epochMilliseconds,
      until: range.until.epochMilliseconds,
    });
    const { days, organizations: rows, ...totals } = foldPresidioUsage(usage);
    const organizations = pageOf({
      rows,
      keyOf: (row) => mostFirstKey({ count: row.batches, id: row.organizationId }),
      name: "pii.presidio_by_org.organizations",
      ...pageInputOf(input),
    });
    const facts = await this.organizationFactsOf(
      organizations.items.map((row) => row.organizationId),
    );
    return {
      ...totals,
      days: pageOf({
        rows: days.map((row) => ({ ...row, day: isoOfMs(row.day) })),
        keyOf: (row) => row.day,
        name: "pii.presidio_by_org.days",
      }),
      organizations: {
        ...organizations,
        items: organizations.items.map((row) => {
          const { slug, plan, paid } = facts.get(row.organizationId) ?? NO_FACTS;
          const reasons = pageOf({
            rows: row.reasons.map((reason) => ({ ...reason, lastDay: isoOfMs(reason.lastDay) })),
            keyOf: ({ batches, level, reason }) =>
              mostFirstKey({ count: batches, id: `${level}:${reason}` }),
            name: "pii.presidio_by_org.organizations.reasons",
          });
          return { ...row, slug, plan, paid, lastDay: isoOfMs(row.lastDay), reasons };
        }),
      },
    };
  }

  /** Who pays through billing; a failed read is "unknown" and never breaks the listing. */
  private async payerOf(organizationId: string): Promise<CreditPayer> {
    try {
      return (await this.deps.billing.getCreditPayer({ organizationId })).payer;
    } catch {
      return "unknown";
    }
  }

  /** Each organization's slug, plan and payer; an organization since deleted answers nulls. */
  private async organizationFactsOf(
    organizationIds: string[],
  ): Promise<Map<string, OrganizationFacts>> {
    const facts = new Map<string, OrganizationFacts>();
    await pMapLimited({
      items: organizationIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (organizationId) => {
        const summary = await this.deps.organizations.findProvisioningSummary(organizationId);
        if (!summary) return;
        const plan = await this.deps.entitlements.getActivePlan({ organizationId });
        facts.set(organizationId, {
          slug: summary.slug,
          plan: plan.type,
          paid: !plan.free,
          payer: await this.payerOf(organizationId),
        });
      },
    });
    return facts;
  }
}

const NO_FACTS: OrganizationFacts = { slug: null, plan: null, paid: null, payer: "unknown" };

function figuresOf({ ledger, traceMasking, evaluator, guardrail, api }: PiiFigures): PiiFigures {
  return { ledger, traceMasking, evaluator, guardrail, api };
}
