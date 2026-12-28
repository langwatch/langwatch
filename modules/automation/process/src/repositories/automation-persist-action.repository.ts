import type { DatasetRecordEntry } from "@langwatch/dataset-contract";

export abstract class AutomationPersistActionRepository {
  abstract addToAnnotationQueue(input: {
    traceIds: string[];
    projectId: string;
    annotators: string[];
    userId: string;
  }): Promise<void>;

  abstract addToDataset(input: {
    datasetId: string;
    projectId: string;
    triggerId: string;
    datasetRecords: DatasetRecordEntry[];
    /** A statement's selected columns may land in a column written another way; a mapping never. */
    matchesLooseNames?: boolean;
    /** A redelivery: rows the dataset already holds under these ids are kept, not added twice. */
    redelivered?: boolean;
  }): Promise<void>;

  abstract setTraceLabels(input: {
    projectId: string;
    traceId: string;
    source: string;
    add?: string[];
    remove?: string[];
  }): Promise<void>;
}
