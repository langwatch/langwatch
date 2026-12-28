import {
  PRIVACY_DROPPED_MARKER_ATTR,
  type CountedFieldGroup,
} from "@langwatch/data-privacy-contract";

import {
  StoredLogContentRepository,
  type StoredLogContentSearch,
} from "../stored-log-content.repository.ts";
import type { MemoryCanonicalLogRecordAppendRepository } from "./memory.canonical-log-record-append.repository.ts";

/** The count over the records the memory append repository holds, one group per record. */
export class MemoryStoredLogContentRepository extends StoredLogContentRepository {
  private constructor(
    private readonly logs: Pick<MemoryCanonicalLogRecordAppendRepository, "records">,
  ) {
    super();
  }

  static create(
    logs: Pick<MemoryCanonicalLogRecordAppendRepository, "records">,
  ): MemoryStoredLogContentRepository {
    return new MemoryStoredLogContentRepository(logs);
  }

  async countFieldGroups({
    tenantId,
    filter,
    since,
    changedAt,
  }: StoredLogContentSearch): Promise<CountedFieldGroup[]> {
    const counted = new Map(
      this.logs
        .records()
        .filter((record) => record.tenantId === tenantId && record.timeUnixMs >= since)
        .map((record) => [record.recordId, record]),
    );
    return [...counted.values()].flatMap((record): CountedFieldGroup[] => {
      if (record.attributeKeys.includes(PRIVACY_DROPPED_MARKER_ATTR)) return [];
      const isContentBody =
        record.bodyType !== "empty" &&
        (filter.bodyEvents.includes(record.eventName) ||
          filter.bodyScopes.includes(record.scopeName));
      const bases = record.attributeKeys.map((key) => key.replace(/\.\d+(?:\..*)?$/, ""));
      const fieldNames = [...new Set(bases)]
        .filter((field) => filter.logFields.includes(field))
        .toSorted();
      if (fieldNames.length === 0 && !isContentBody) return [];
      return [
        {
          signal: "log",
          scopeName: record.scopeName,
          recordName: record.eventName,
          fieldNames,
          hasBody: record.bodyType !== "empty",
          records: 1,
          recordsSinceChange: record.timeUnixMs >= changedAt ? 1 : 0,
          oldestAt: record.timeUnixMs,
        },
      ];
    });
  }
}
