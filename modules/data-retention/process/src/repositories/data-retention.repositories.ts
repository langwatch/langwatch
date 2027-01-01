import type { DataRetentionDirectoryReader } from "../app/data-retention.app.ts";
import type { DataRetentionCacheRepository } from "./data-retention-cache.repository.ts";
import type { DataRetentionProjectScopeRepository } from "./data-retention-project-scope.repository.ts";
import type { DataRetentionRepository } from "./data-retention.repository.ts";
import type { PinnedTraceRepository } from "./pinned-trace.repository.ts";
import type { RetentionApplyStatusRepository } from "./retention-apply-status.repository.ts";
import type { RetentionRewriteLeaseRepository } from "./retention-rewrite-lease.repository.ts";
import type { RetroactiveRetentionRepository } from "./retroactive-retention.repository.ts";
import type { StorageMeterCacheRepository } from "./storage-meter-cache.repository.ts";
import type { StorageMeterRepository } from "./storage-meter.repository.ts";
import type { StoredRetentionRepairRepository } from "./stored-retention-repair.repository.ts";
import type { StoredRetentionRepository } from "./stored-retention.repository.ts";

export interface DataRetentionRepositories {
  readonly policies: DataRetentionRepository;
  readonly pins: PinnedTraceRepository;
  /** Which organization owns a scope, what it is called, what it resolves to. */
  readonly directory: DataRetentionDirectoryReader;
  /** Where each project sits, read through project's and organization's shares (R40). */
  readonly projectScopes: DataRetentionProjectScopeRepository;
  /** The rewrite of rows already captured, when a retention change applies to them. */
  readonly retroactive: RetroactiveRetentionRepository;
  /** Who may start a rewrite on the shared ClickHouse servers, across every process. */
  readonly rewriteLease: RetentionRewriteLeaseRepository;
  /** The retention stamps rows were stored with, per table. */
  readonly storedRetention: StoredRetentionRepository;
  /** The operator's raise of rows stored below their project's setting. */
  readonly storedRepair: StoredRetentionRepairRepository;
  /** The bytes a tenant holds, as the storage card and the plan meter read them. */
  readonly storageMeter: StorageMeterRepository;
  /** Resolved retention per project, shared across processes. */
  readonly cache: DataRetentionCacheRepository;
  /** Measured storage per tenant, and who may refresh it. */
  readonly storageMeterCache: StorageMeterCacheRepository;
  /** Per scope, whether its last saved change reached stored data. */
  readonly applyStatus: RetentionApplyStatusRepository;
}
