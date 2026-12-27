import type {
  CountedFieldGroup,
  DroppedFieldFilter,
  StoredContentQuery,
} from "@langwatch/data-privacy-contract";

export type StoredMetricContentSearch = Pick<StoredContentQuery, "since" | "changedAt"> & {
  tenantId: string;
  filter: Pick<DroppedFieldFilter, "metricFields">;
};

/** Counts a project's stored metric points by the field names they hold, never reading a value. */
export abstract class StoredMetricContentRepository {
  /** Refuses a project with more groups than one read holds, as its sum would be short. */
  abstract countFieldGroups(search: StoredMetricContentSearch): Promise<CountedFieldGroup[]>;
}
