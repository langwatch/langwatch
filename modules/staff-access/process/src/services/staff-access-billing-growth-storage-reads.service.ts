import type { DataRetentionApi, RetentionCategory } from "@langwatch/data-retention-contract";
import type { BillingApi, BillingGrowthPlanFact } from "@langwatch/enterprise-billing-contract";
import { pMapLimited } from "@langwatch/eventing";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import { isoOfMs, otherKeyOf, pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";

const NAME = "billing.growth_storage";

/** Organizations read at once; each costs one rule read. */
const ORGANIZATIONS_READ_AT_ONCE = 8;
const ID_ENDING_LENGTH = 6;

export type GrowthStorageReadsDeps = Readonly<{
  billing: Pick<BillingApi, "findActiveGrowthPlans">;
  dataRetention: Pick<
    DataRetentionApi,
    "getPlatformDefaultRetentionDays" | "listOrganizationRules"
  >;
}>;

type Input = StaffAccessFunctionInput<typeof NAME>;
type Output = StaffAccessFunctionOutput<typeof NAME>;
type Row = Output["items"][number];
type StoredDays = Row["storedDays"][RetentionCategory];

/**
 * billing.growth_storage (ADR-202): billing names the active Growth organizations and
 * data-retention answers their rules. An id ending, a start and days only.
 * Spec: modules/staff-access/specs/staff-access-functions-billing.feature
 */
export class StaffAccessBillingGrowthStorageReadsService {
  private constructor(private readonly deps: GrowthStorageReadsDeps) {}

  static create(deps: GrowthStorageReadsDeps): StaffAccessBillingGrowthStorageReadsService {
    return new StaffAccessBillingGrowthStorageReadsService(deps);
  }

  async growthStorage({ input }: { input: Input }): Promise<Output> {
    const defaultDays = this.deps.dataRetention.getPlatformDefaultRetentionDays();
    const read: { row: Row; sortKey: string }[] = [];
    await pMapLimited({
      items: await this.deps.billing.findActiveGrowthPlans(),
      concurrency: ORGANIZATIONS_READ_AT_ONCE,
      fn: async (plan) => {
        const row = await this.rowOf({ plan, defaultDays });
        // The cursor carries this key, so it names the organization by a digest.
        read.push({ row, sortKey: `${row.startedAt}/${otherKeyOf(plan.organizationId)}` });
      },
    });
    const page = pageOf({
      rows: read.filter(
        ({ row }) =>
          input.includeAll === true ||
          Object.values(row.storedDays).some(({ days }) => days === defaultDays),
      ),
      keyOf: (each) => each.sortKey,
      name: NAME,
      ...pageInputOf(input),
    });
    return { ...page, items: page.items.map(({ row }) => row) };
  }

  private async rowOf({
    plan,
    defaultDays,
  }: {
    plan: BillingGrowthPlanFact;
    defaultDays: number;
  }): Promise<Row> {
    const { organizationId } = plan;
    const rules = await this.deps.dataRetention.listOrganizationRules({ organizationId });
    const daysOf = (category: RetentionCategory): StoredDays => {
      const rule = rules.find(
        (each) => each.scopeType === "ORGANIZATION" && each.category === category,
      );
      return rule
        ? { days: rule.retentionDays, from: "rule" }
        : { days: defaultDays, from: "default" };
    };
    return {
      organizationIdEnding: organizationId.slice(-ID_ENDING_LENGTH),
      startedAt: isoOfMs(plan.startedAt ?? plan.createdAt),
      startedAtFrom: plan.startedAt === null ? "created" : "start",
      storedDays: {
        traces: daysOf("traces"),
        scenarios: daysOf("scenarios"),
        experiments: daysOf("experiments"),
      },
    };
  }
}
