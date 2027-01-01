import type { LogRepositories } from "../log.repositories.ts";
import { MemoryCanonicalLogRecordAppendRepository } from "./memory.canonical-log-record-append.repository.ts";
import { MemoryStoredLogContentRepository } from "./memory.stored-log-content.repository.ts";

/** The memory tier: the canonical log records held in the process, with no store. */
export class MemoryLogRepositories {
  static readonly requires = [] as const;

  static create(): LogRepositories {
    const logRecords = MemoryCanonicalLogRecordAppendRepository.create();
    return { logRecords, storedContent: MemoryStoredLogContentRepository.create(logRecords) };
  }
}
