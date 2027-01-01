import type { DataRetentionRepositories } from "../data-retention.repositories.ts";
import { MemoryDataRetentionCacheRepository } from "./memory.data-retention-cache.repository.ts";
import { MemoryDataRetentionDirectoryRepository } from "./memory.data-retention-directory.repository.ts";
import { MemoryDataRetentionProjectScopeRepository } from "./memory.data-retention-project-scope.repository.ts";
import { MemoryDataRetentionRepository } from "./memory.data-retention.repository.ts";
import { MemoryPinnedTraceRepository } from "./memory.pinned-trace.repository.ts";
import { MemoryRetentionApplyStatusRepository } from "./memory.retention-apply-status.repository.ts";
import { MemoryRetentionRewriteLeaseRepository } from "./memory.retention-rewrite-lease.repository.ts";
import { MemoryRetroactiveRetentionRepository } from "./memory.retroactive-retention.repository.ts";
import { MemoryStorageMeterCacheRepository } from "./memory.storage-meter-cache.repository.ts";
import { MemoryStorageMeterRepository } from "./memory.storage-meter.repository.ts";
import { MemoryStoredRetentionRepairRepository } from "./memory.stored-retention-repair.repository.ts";
import { MemoryStoredRetentionRepository } from "./memory.stored-retention.repository.ts";

export class MemoryDataRetentionRepositories {
  static readonly requires = [] as const;

  static create(): DataRetentionRepositories {
    return {
      policies: MemoryDataRetentionRepository.create(),
      pins: MemoryPinnedTraceRepository.create(),
      directory: MemoryDataRetentionDirectoryRepository.create(),
      projectScopes: MemoryDataRetentionProjectScopeRepository.create(),
      retroactive: MemoryRetroactiveRetentionRepository.create(),
      rewriteLease: MemoryRetentionRewriteLeaseRepository.create(),
      storedRetention: MemoryStoredRetentionRepository.create(),
      storedRepair: MemoryStoredRetentionRepairRepository.create(),
      storageMeter: MemoryStorageMeterRepository.create(),
      cache: MemoryDataRetentionCacheRepository.create(),
      storageMeterCache: MemoryStorageMeterCacheRepository.create(),
      applyStatus: MemoryRetentionApplyStatusRepository.create(),
    };
  }
}
