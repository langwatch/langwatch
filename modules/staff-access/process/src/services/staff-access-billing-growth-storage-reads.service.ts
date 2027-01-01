import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  INDEFINITE_RETENTION_DAYS,
  type DataRetentionApi,
  type RetentionCategory,
  type RetentionPolicy,
} from "@langwatch/data-retention-contract";
import type { BillingApi, BillingGrowthPlanFact } from "@langwatch/enterprise-billing-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import { isoOfMs, otherKeyOf, pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";

const NAME = "billing.growth_storage";

/** Organizations read at once; each costs one rule read and one project read. */
const ORGANIZATIONS_READ_AT_ONCE = 8;
const ID_ENDING_LENGTH = 6;

export type GrowthStorageReadsDeps = Readonly<{
  billing: Pick<BillingApi, "findActiveGrowthPlans">;
  dataRetention: Pick<
    DataRetentionApi,
    "getPlatformDefaultRetentionDays" | "listOrganizationRules"
  >;
  projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization">;
}>;

type Input = StaffAccessFunctionInput<typeof NAME>;
type Output = StaffAccessFunctionOutput<typeof NAME>;
type Row = Output["items"][number];
type StoredDays = Row["storedDays"][RetentionCategory];

/** A row with what its page and the totals need beside it; none of it leaves. */
type ReadOrganization = Readonly<{
  row: Row;
  sortKey: string;
  isAtDefault: boolean;
  isWithoutRules: boolean;
  isAtIncluded: boolean;
  isNarrowerAtDefault: boolean;
}>;

/**
 * billing.growth_storage (ADR-202): billing names the active Growth organizations, data-retention
 * answers their rules and project their projects. Days, dates and counts only.
 * Spec: modules/staff-access/specs/staff-access-functions-billing.feature
 */
export class StaffAccessBillingGrowthStorageReadsService {
  private constructor(private readonly deps: GrowthStorageReadsDeps) {}

  static create(deps: GrowthStorageReadsDeps): StaffAccessBillingGrowthStorageReadsService {
    return new StaffAccessBillingGrowthStorageReadsService(deps);
  }

  async growthStorage({ input }: { input: Input }): Promise<Output> {
    const defaultDays = this.deps.dataRetention.getPlatformDefaultRetentionDays();
    const read: ReadOrganization[] = [];
    await pMapLimited({
      items: await this.deps.billing.findActiveGrowthPlans(),
      concurrency: ORGANIZATIONS_READ_AT_ONCE,
      fn: async (plan) => {
        read.push(await this.organizationOf({ plan, defaultDays }));
      },
    });
    const count = (matches: (each: ReadOrganization) => boolean) => read.filter(matches).length;
    const page = pageOf({
      rows: read.filter((each) => input.includeAll === true || each.isAtDefault),
      keyOf: (each) => each.sortKey,
      name: NAME,
      ...pageInputOf(input),
    });
    return {
      ...page,
      items: page.items.map(({ row }) => row),
      platformDefaultDays: defaultDays,
      growthIncludedDays: GROWTH_INCLUDED_RETENTION_DAYS,
      totals: {
        organizations: read.length,
        atDefaultDays: count((each) => each.isAtDefault),
        atDefaultDaysWithoutRules: count((each) => each.isAtDefault && each.isWithoutRules),
        atDefaultDaysWithoutProjects: count(
          (each) => each.isAtDefault && each.row.activeProjects === 0,
        ),
        atIncludedDays: count((each) => each.isAtIncluded),
        atOwnDays: count((each) => !each.isAtDefault && !each.isAtIncluded),
        narrowerAtDefaultDays: count((each) => !each.isAtDefault && each.isNarrowerAtDefault),
      },
    };
  }

  private async organizationOf({
    plan,
    defaultDays,
  }: {
    plan: BillingGrowthPlanFact;
    defaultDays: number;
  }): Promise<ReadOrganization> {
    const { organizationId } = plan;
    const [rules, projectIds] = await Promise.all([
      this.deps.dataRetention.listOrganizationRules({ organizationId }),
      this.deps.projects.findLiveNonGovernanceIdsByOrganization({ organizationId }),
    ]);
    const own = rules.filter(({ scopeType }) => scopeType === "ORGANIZATION");
    const narrower = rules.filter(({ scopeType }) => scopeType !== "ORGANIZATION");
    const daysOf = (category: RetentionCategory): StoredDays => {
      const rule = own.find((each) => each.category === category);
      return rule
        ? { days: rule.retentionDays, from: "rule" }
        : { days: defaultDays, from: "default" };
    };
    const storedDays = {
      traces: daysOf("traces"),
      scenarios: daysOf("scenarios"),
      experiments: daysOf("experiments"),
    };
    const days = Object.values(storedDays).map((each) => each.days);
    const startedAt = isoOfMs(plan.startedAt ?? plan.createdAt);
    return {
      row: {
        organizationIdEnding: organizationId.slice(-ID_ENDING_LENGTH),
        plan: plan.plan,
        startedAt,
        startedAtFrom: plan.startedAt === null ? "created" : "start",
        storedDays,
        activeProjects: projectIds.length,
        shorterRules: shorterRulesOf(narrower),
      },
      // The cursor carries this key, so it names the organization by a digest.
      sortKey: `${startedAt}/${otherKeyOf(organizationId)}`,
      isAtDefault: days.includes(defaultDays),
      isWithoutRules: own.length === 0,
      isAtIncluded: days.every((each) => each === GROWTH_INCLUDED_RETENTION_DAYS),
      isNarrowerAtDefault: narrower.some((each) => each.retentionDays === defaultDays),
    };
  }
}

/** Team and project rules shorter than the days Growth includes, alike ones counted. */
function shorterRulesOf(rules: readonly RetentionPolicy[]): Row["shorterRules"] {
  const counted = new Map<string, Row["shorterRules"][number]>();
  for (const { scopeType, category, retentionDays: days } of rules) {
    if (days === INDEFINITE_RETENTION_DAYS || days >= GROWTH_INCLUDED_RETENTION_DAYS) continue;
    const level = scopeType === "TEAM" ? "team" : "project";
    const key = `${level}/${category}/${String(days).padStart(5, "0")}`;
    counted.set(key, { level, category, days, rules: (counted.get(key)?.rules ?? 0) + 1 });
  }
  return [...counted].toSorted(([a], [b]) => a.localeCompare(b)).map(([, rule]) => rule);
}
