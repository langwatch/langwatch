/** Shared stores, hooks, and decisions (migration resolution, cohort sampling) across surface. */

import type { RecordAuditLogCommand } from "@langwatch/audit-log-contract";
import type { OpsMigrationEnrollmentRecord, OpsMigrationOverview } from "@langwatch/ops-contract";
import type {
  HeldReason,
  MigrationPassSummary,
  TenantMigrationRecord,
  TenantMigrationStatus,
} from "@langwatch/system-migrations";
import type { CodeStepId } from "@langwatch/upgrade/step";
import type {
  TenantStepStateQuery,
  TenantStepStateRow,
} from "@langwatch/upgrade/step/tenant-state";

import type { OldWritersState } from "../services/old-writers-gone.service.ts";

/** The identity and authz migrations ops held, now their owners' steps. Never edit (S6-COPY). */
export const MOVED_TO_OWNERS = {
  "authz-engine": "authz:engine",
  "identity-d01-identifier-backfill": "identity:identifier-backfill",
  "identity-d01-secret-heal": "identity:secret-heal",
  "identity-d04-connection-grandfather": "identity:connection-grandfather",
  "identity-sso-domain-ownership-backfill": "identity:sso-domain-ownership-backfill",
} as const satisfies Record<string, CodeStepId>;

/**
 * The statuses a tenant may be rolled back from. What `migrated` means is each migration's own
 * business — the cutover parks tenants there while they merely wait on prerequisites — so the
 * status check here is only the generic floor, per-migration preconditions living in the guards.
 */
export const ROLLBACK_EFFECT_STATUSES: readonly TenantMigrationStatus[] = [
  "migrated",
  "finalized",
  "rolled_back",
];

/**
 * One enrollment row as the ops page lists it.
 */
export type MigrationEnrollmentRecord = OpsMigrationEnrollmentRecord;

/**
 * The enrollment store the ops actions write through. Uniqueness refusals
 * (duplicate enroll, withdraw of nothing) are the store's - the unique key
 * is the only race-free check - and both surface as handled errors.
 */
export interface SystemMigrationEnrollmentStore {
  findAll(): Promise<MigrationEnrollmentRecord[]>;
  /** Throws `organization_not_found` when the id names no organization. */
  getOrganizationById(args: { organizationId: string }): Promise<{ id: string; name: string }>;
  isEnrolled(args: { organizationId: string; migrationName: string }): Promise<boolean>;
  countEnrolledByMigration(): Promise<Map<string, number>>;
  countOrganizations(): Promise<number>;
  searchOrganizations(args: { query: string }): Promise<{ id: string; name: string }[]>;
  create(args: {
    organizationId: string;
    migrationName: string;
    enrolledByUserId: string;
  }): Promise<void>;
  findCohortEligibleOrganizations(args: {
    migrationName: string;
    /** When set, the pool is restricted to organizations already enrolled
     *  for this migration - a later step samples the step before it. */
    enrolledForMigrationName?: string;
    excludeOrganizationIds: string[];
    /** Lift the enterprise-subscription exclusion for this draw. Defaults to
     *  false at the repository, so a caller that says nothing gets the safe
     *  pool rather than the wide one. */
    includeEnterprise?: boolean;
  }): Promise<{ id: string; name: string }[]>;
  createMany(args: {
    organizationIds: string[];
    migrationName: string;
    enrolledByUserId: string;
  }): Promise<{ insertedCount: number }>;
  delete(args: { organizationId: string; migrationName: string }): Promise<void>;
}

/** The declared tenant steps' state, the framework's table beside the ledger. */
export interface SystemMigrationStateReader {
  findStatusCounts(args: { migrationName: string }): Promise<Record<TenantMigrationStatus, number>>;

  /** Newest movement first; no `migrationName` reads every step's rows. */
  findRecordsByStatus(args: TenantStepStateQuery): Promise<TenantStepStateRow[]>;

  /** How many of one step's tenants are held for this reason. */
  countHeld(args: { migrationName: string; heldReason: HeldReason }): Promise<number>;

  getRecord(args: { migrationName: string; tenantId: string }): Promise<TenantMigrationRecord>;

  upsertRecord(record: TenantMigrationRecord): Promise<void>;
}

/** How many attention rows one migration lists before the page truncates. */

export type SystemMigrationsServiceDependencies = {
  state: SystemMigrationStateReader;
  /** Every registered migration's listing-facing declaration, cutover last. */
  migrations: () => {
    name: string;
    title: string;
    description: string;
    requiresOperatorConfirmation: boolean;
    runsAutomaticallyOnSelfHosted: boolean;
    /**
     * Whether cloud puts every organization in this migration's cohort
     * with no enrollment row. The enrollment actions refuse for such a
     * migration rather than writing rows nothing reads.
     */
    enrolledAutomatically: boolean;
    /** Organization or user axis; omitted means organization. See ADR-101 §6. */
    tenant?: "organization" | "user";
    /** Its `migrated` tenants are kept in step, never held (Alex, 2026-10-12); omitted, false. */
    migratedIsSteady?: boolean;
  }[];
  /** Read per call, so the answer is never a boot-time capture. */
  isSaaS: () => boolean;
  enrollments: SystemMigrationEnrollmentStore;
  /**
   * The organizations whose data plane is a private ClickHouse instance, read
   * from the environment's routing table. A cohort must never sweep one up, and
   * the environment - not a list in code - is what names them.
   */
  privateDataplaneOrganizationIds: () => string[];
  /** Ops audit trail; records enrollment, backfill, and listing actions. */
  audit: (entry: {
    userId: string;
    organizationId?: string;
    action: string;
    args?: RecordAuditLogCommand["args"];
  }) => Promise<void>;
  /** One full pass over both axes, where a worker executes it. */
  runPass: (input: { signal?: AbortSignal; full?: boolean }) => Promise<MigrationPassSummary>;
  /** Asks a worker for one pass, sent as the operator; resolves once the request is recorded. */
  requestPass: (args: { actorUserId: string; delayMs?: number }) => Promise<void>;
  /** Whether a pass on this installation could still move a tenant: the re-drive's gate. */
  hasTenantAwaitingRedrive: () => Promise<boolean>;
  /** Whether a step the last pass skipped for an older image can run now: a wake then runs one. */
  hasSkippedStepReady: () => Promise<boolean>;
  /** One migration for one organization; composition scopes runner to (tenant, migration) pair. */
  runTargetedPass: (args: {
    organizationId: string;
    migrationName: string;
  }) => Promise<MigrationPassSummary>;
  /** Whether an older release may still run beside a step that needs them gone. */
  oldWritersState?: (args: { migrationName: string }) => Promise<OldWritersState>;
  /** Checks if report means WAITED vs held; only migration composition can distinguish. */
  waitingReports?: Record<string, (report: unknown) => boolean>;
  /** Records the rollback as ops' fact for the step's owner, after the pin (Alex, 2026-10-12). */
  recordRolledBack?: (args: {
    migrationName: string;
    tenantId: string;
    actorUserId: string;
    decidedAt: string;
  }) => Promise<void>;
  /**
   * What else a rollback has to DO, per migration name. The generic rollback is a state write; a
   * migration whose finalization changed how the running fleet behaves needs that undone too, and
   * only its own composition knows how. Migrations with nothing to undo have no entry.
   */
  rollbackEffects?: Record<
    string,
    (args: { tenantId: string; actorUserId: string; decidedAt: string }) => Promise<void>
  >;
  /**
   * What must HOLD before a rollback may even be pinned, per migration name. The generic service
   * knows the state machine, not that one migration's state depends on another's; that is domain
   * knowledge and lives in the composition. A guard refuses by throwing, before the pin is written.
   */
  rollbackGuards?: Record<
    string,
    (args: {
      tenantId: string;
      /** Null when nothing has run for this tenant yet - the operator is
       *  pinning it OUT of a rollout ahead of the pass, and a guard that
       *  needs a record has to say so itself rather than assume one. */
      record: TenantMigrationRecord | null;
    }) => Promise<void>
  >;
};

export const ATTENTION_LIMIT = 50;

/** One migration as the operator dashboard lists it. */
export type MigrationOverview = OpsMigrationOverview;

/**
 * A uniform sample without replacement: Fisher-Yates over a copy, first `count` entries. A pool
 * smaller than the ask returns the whole pool — the caller reports how many it got rather than
 * erroring.
 */
export function sample<T>({ pool, count }: { pool: T[]; count: number }): T[] {
  const copy = [...pool];
  const size = Math.min(count, copy.length);
  for (let index = 0; index < size; index++) {
    const swap = index + Math.floor(Math.random() * (copy.length - index));
    [copy[index], copy[swap]] = [copy[swap] as T, copy[index] as T];
  }

  return copy.slice(0, size);
}

/**
 * One status for a targeted run over an organization's members: the worst outcome wins, because
 * the operator is deciding whether the organization needs attention, and null when no member was
 * in the cohort. Members already terminal before the run keep their terminal colour.
 */
export function deriveStatusOfMemberSummary(
  summary: MigrationPassSummary,
): TenantMigrationStatus | null {
  if (summary.parked > 0) {
    return "parked";
  }

  if (summary.held > 0 || summary.claimed > 0) {
    return "migrated";
  }

  if (summary.alreadyRolledBack > 0) {
    return "rolled_back";
  }

  if (summary.finalized > 0 || summary.alreadyFinalized > 0) {
    return "finalized";
  }

  return null;
}
