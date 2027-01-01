import { moduleApi } from "@langwatch/module";

import type {
  OrganizationRetention,
  OrganizationStorageEstimate,
  RetentionPolicySnapshot,
  RetentionStorageUsage,
  StoredPastRetention,
} from "./data-retention.snapshot.ts";
import type { StoredRetentionReport } from "./data-retention.stored-count.ts";
import type {
  IdIndexRetentionRaiseInput,
  KillRetroactiveMutationInput,
  PinTraceInput,
  PinnedTrace,
  RetroactiveMutationProgress,
  RetroactiveMutationProjectInput,
  ResolvedRetention,
  RetentionCategory,
  RetentionPolicy,
  ScopeAssignment,
  StorageMeterTenantInput,
  StorageMeterTenantsInput,
  UnpinTraceInput,
} from "./data-retention.ts";

/**
 * The signed-in person a governed retention operation is decided for. Only the
 * id travels: the profile is resolved server-side from it, never taken from the
 * caller.
 */
export type RetentionCallerInput = { userId: string };

/** The callable server boundary for retention policy, pins, and metering. */
export interface DataRetentionApi {
  /**
   * The days a row with no override in its cascade is kept for, which is this
   * deployment's own fact: a peer stamping a TTL reads it here rather than
   * claiming `LANGWATCH_DEFAULT_RETENTION_DAYS` a second time.
   */
  getPlatformDefaultRetentionDays(): number;
  getResolvedForProject(input: { projectId: string }): Promise<ResolvedRetention>;
  getRetentionDays(input: { projectId: string; category: RetentionCategory }): Promise<number>;
  listOrganizationRules(input: { organizationId: string }): Promise<RetentionPolicy[]>;
  /** The system write, for a plan change that resets an organization's window. */
  setForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<RetentionPolicy>;
  /**
   * Gives an organization whose Growth plan starts without a payment the retention a paid start
   * gives: the days Growth includes where no organization rule is set. Every rule it has stays.
   */
  applyGrowthRetention(input: { organizationId: string }): Promise<void>;
  pin(input: PinTraceInput): Promise<PinnedTrace>;
  unpin(input: UnpinTraceInput): Promise<void>;
  autoPin(input: UnpinTraceInput): Promise<PinnedTrace>;
  autoUnpin(input: UnpinTraceInput): Promise<void>;
  isPinned(input: UnpinTraceInput): Promise<boolean>;
  findPin(input: UnpinTraceInput): Promise<PinnedTrace | null>;
  listByProject(input: { projectId: string }): Promise<PinnedTrace[]>;
  getPinnedTraceIds(input: { projectId: string }): Promise<string[]>;
  getRetroactiveMutationProgress(
    input: RetroactiveMutationProjectInput,
  ): Promise<RetroactiveMutationProgress[]>;
  /**
   * Raises one ClickHouse target's id index rows to each tenant's current retention, never
   * lowering one; run per target after its index is filled and before its marker is written, so a
   * retention lengthened mid-fill leaves no short-lived row (Q4, id-index-2026-10-10.md).
   */
  raiseIdIndexRetention(input: IdIndexRetentionRaiseInput): Promise<{ tables: string[] }>;
  /**
   * Each named project's stored rows per table and stamped days, beside its setting now. Reads
   * every partition of every table with a retention column, so it takes a bounded set of projects.
   * What is not read by `deadlineAtMs` is named in `unread`.
   */
  countStoredRetention(input: {
    projectIds: readonly string[];
    deadlineAtMs: number;
  }): Promise<StoredRetentionReport>;
  getTotalStorageBytes(input: StorageMeterTenantInput): Promise<number>;
  getTotalStorageBytesForTenants(input: StorageMeterTenantsInput): Promise<number>;

  /**
   * The retention settings surface. The door authorises each scope write on its
   * target; these refuse a target outside `organizationId` and plan-gate on it. Without
   * `organizationId` they take the organisation the approved target's own row places it in.
   */
  getPolicySnapshot(
    input: { projectId: string } & RetentionCallerInput,
  ): Promise<RetentionPolicySnapshot>;
  getScopeStorageUsage(
    input: { projectId: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<RetentionStorageUsage>;
  getStoredPastRetention(
    input: { projectId: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<StoredPastRetention>;
  /** Asks the worker to rewrite every project's stored rows under the scope to its period. */
  applyScopeRetentionToStoredData(
    input: { organizationId?: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<void>;
  /** Asked `subscription:upgrade` at the door; the total spans all the organization's projects. */
  getOrganizationStorageEstimate(input: {
    organizationId: string;
  }): Promise<OrganizationStorageEstimate>;
  /** Asked `organization:view` at the door: the organization rule's traces days, or the default. */
  getOrganizationRetention(input: { organizationId: string }): Promise<OrganizationRetention>;
  previewScopeRemoval(
    input: { organizationId?: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<ResolvedRetention>;
  changeScopeRetention(
    input: {
      organizationId?: string;
      scope: ScopeAssignment;
      category: RetentionCategory;
      retentionDays: number;
    } & RetentionCallerInput,
  ): Promise<RetentionPolicy>;
  /** Asked `subscription:manage` at the door: any length, a billed one included. */
  changeBilledScopeRetention(
    input: {
      organizationId: string;
      scope: ScopeAssignment;
      category: RetentionCategory;
      retentionDays: number;
    } & RetentionCallerInput,
  ): Promise<RetentionPolicy>;
  removeForScope(
    input: {
      organizationId?: string;
      scope: ScopeAssignment;
      category: RetentionCategory;
    } & RetentionCallerInput,
  ): Promise<void>;
  /**
   * Rewrites the project's existing rows to the retention the cascade resolves,
   * never to a caller-supplied value: a `project:update` caller must not be
   * able to contract data to any number it names.
   */
  applyRetentionToExistingData(
    input: { projectId: string; category: RetentionCategory } & RetentionCallerInput,
  ): Promise<{ tables: string[]; appliedRetentionDays: number }>;
  killRetroactiveMutation(
    input: KillRetroactiveMutationInput & RetentionCallerInput,
  ): Promise<void>;
}

export const DataRetentionApi = moduleApi<DataRetentionApi>()("data-retention");
