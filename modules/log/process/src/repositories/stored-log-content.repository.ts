import type {
  CountedFieldGroup,
  DroppedFieldFilter,
  StoredContentQuery,
} from "@langwatch/data-privacy-contract";

export type StoredLogContentSearch = Pick<StoredContentQuery, "since" | "changedAt"> & {
  tenantId: string;
  filter: Pick<DroppedFieldFilter, "logFields" | "bodyEvents" | "bodyScopes">;
};

/** Counts a project's stored log records by the field names they hold, never reading a value. */
export abstract class StoredLogContentRepository {
  /** Refuses a project with more groups than one read holds, as its sum would be short. */
  abstract countFieldGroups(search: StoredLogContentSearch): Promise<CountedFieldGroup[]>;
}
