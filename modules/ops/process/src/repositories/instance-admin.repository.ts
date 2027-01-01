import type { PlanSlotRow } from "@langwatch/enterprise-billing-contract";
import type {
  AdminDataResult,
  AdminOperationInput,
  AdminOperationResult,
} from "@langwatch/ops-contract";

/** Private persistence boundary for the Ops admin resource surface. */
export abstract class InstanceAdminRepository {
  abstract execute(input: AdminOperationInput): Promise<AdminOperationResult>;
  abstract findUserById(id: string): Promise<AdminDataResult>;
  /** The named subscriptions as stored; an id with no row is left out. */
  abstract findSubscriptionPlans(input: { ids: readonly string[] }): Promise<PlanSlotRow[]>;
}
