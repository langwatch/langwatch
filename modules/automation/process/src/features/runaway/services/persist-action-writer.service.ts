import type { AnnotationApi } from "@langwatch/annotation-contract";
import { AutomationDatasetUnavailableError } from "@langwatch/automation-contract";
import type { DatasetApi, DatasetRecordEntry } from "@langwatch/dataset-contract";
import { DispatchError } from "@langwatch/eventing";
import { createLogger, type Logger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import { AutomationPersistActionRepository } from "../../../repositories/automation-persist-action.repository.ts";

const ANNOTATOR_REFERENCE_INVALID = "annotation_annotator_reference_invalid";

type DatasetPeer = Pick<DatasetApi, "batchCreateRecords" | "findBySlugOrId">;
type LabelPeer = Pick<TraceApi, "setTraceLabels">;

/** The persist writes, through the dataset, annotation and trace owners' own operations. */
export class PersistActionWriterService extends AutomationPersistActionRepository {
  static create(peers: {
    datasets: DatasetPeer;
    annotations: Pick<AnnotationApi, "queueTraces">;
    labels: LabelPeer;
    logger?: Logger;
  }): PersistActionWriterService {
    return new PersistActionWriterService(
      peers,
      peers.logger ?? createLogger("langwatch:automation:persist-action-writer"),
    );
  }

  private constructor(
    private readonly peers: Readonly<{
      datasets: DatasetPeer;
      annotations: Pick<AnnotationApi, "queueTraces">;
      labels: LabelPeer;
    }>,
    private readonly logger: Logger,
  ) {
    super();
  }

  async addToAnnotationQueue(input: {
    traceIds: string[];
    projectId: string;
    annotators: string[];
    userId: string;
  }): Promise<void> {
    try {
      await this.peers.annotations.queueTraces(input);
    } catch (error) {
      // The annotator is saved on the automation, so a malformed one fails every redelivery.
      if (readCode(error) !== ANNOTATOR_REFERENCE_INVALID) throw error;
      throw new DispatchError({
        message:
          "This automation names an annotator that parses as neither a queue nor a member, so a queue item " +
          "cannot be written for it. Re-save the automation with a queue or a member that still exists.",
        retryable: false,
      });
    }
  }

  async setTraceLabels(input: {
    projectId: string;
    traceId: string;
    source: string;
    add?: string[];
    remove?: string[];
  }): Promise<void> {
    await this.peers.labels.setTraceLabels(input);
  }

  async addToDataset(input: {
    datasetId: string;
    projectId: string;
    datasetRecords: DatasetRecordEntry[];
    triggerId: string;
    traceId: string;
    matchesLooseNames?: boolean;
  }): Promise<void> {
    const dataset = await this.peers.datasets.findBySlugOrId({
      slugOrId: input.datasetId,
      projectId: input.projectId,
    });
    if (!dataset) {
      throw new AutomationDatasetUnavailableError({
        datasetId: input.datasetId,
        reason: "it is gone or archived",
      });
    }

    // A mapping saved before a column was removed still names it; the row is kept without it.
    const columns = columnsByLooseName({
      names: dataset.columnTypes.map((column) => column.name),
      matchesLooseNames: input.matchesLooseNames ?? false,
    });
    const dropped = new Set<string>();
    const entries = input.datasetRecords.map((record) => keepDefined({ record, columns, dropped }));
    if (dropped.size > 0) {
      this.logger.warn(
        {
          triggerId: input.triggerId,
          datasetId: input.datasetId,
          droppedColumns: [...dropped],
        },
        "ADD_TO_DATASET mapping names columns the dataset no longer has; they were dropped",
      );
    }

    // A record left with only its id would be stored as an all-empty row and reported as a success.
    const leftEmpty = entries.some(holdsOnlyId);
    if (leftEmpty) {
      throw new AutomationDatasetUnavailableError({
        datasetId: input.datasetId,
        reason: "none of the mapped columns exist in it any more",
      });
    }

    try {
      const written = await this.peers.datasets.batchCreateRecords({
        slugOrId: input.datasetId,
        projectId: input.projectId,
        entries,
        // Record ids are deterministic per trigger, trace and row, so a page retry that
        // re-runs a trace whose rows already landed is already done, not a failure.
        skipDuplicates: true,
        // The dataset owner compares normalized content inside the write transaction;
        // a conflict must not leave new expansion rows behind.
        readBackExisting: true,
        verifyExisting: true,
      });
      // DatasetRecord.id is globally unique, but the readback is scoped to this dataset:
      // an id that already belongs to a different dataset is skipped by skipDuplicates and
      // never comes back, so the automation would report a row it never added.
      const requested = new Set(entries.map((entry) => entry.id));
      const storedById = new Map(written.map((record) => [record.id, record]));
      const missing = [...requested].filter((id) => !storedById.has(id));
      if (missing.length > 0) {
        throw new DispatchError({
          message:
            `The dataset write skipped ${missing.length} row(s) whose id already belongs to another ` +
            `dataset (${missing.slice(0, 3).join(", ")}); retarget this automation's dataset or clear those ids.`,
          retryable: false,
        });
      }
    } catch (error) {
      if (readCode(error) === "dataset_record_conflict") {
        throw new DispatchError({
          message:
            "The dataset or mapping changed; restore it or clear conflicting rows before retrying.",
          retryable: false,
          cause: error,
        });
      }
      // A column refusal here means one was removed since the trim: a redelivery re-reads them.
      // It is a customer-fault handled error, which the outbox would retire as dead, so it is
      // rethrown as a retryable dispatch failure.
      if (readCode(error) === "dataset_invalid_column") {
        throw new DispatchError({
          message:
            `The dataset "${input.datasetId}" this automation appends to lost a column while the ` +
            "rows were written; the redelivery reads its columns again.",
          retryable: true,
          cause: error,
        });
      }
      if (readCode(error) !== "dataset_not_found") throw error;
      throw new AutomationDatasetUnavailableError({
        datasetId: input.datasetId,
        reason: "it is gone or archived",
        cause: error instanceof Error ? error : undefined,
      });
    }
  }
}

type DatasetColumns = Readonly<{ exact: ReadonlySet<string>; loose: ReadonlyMap<string, string> }>;

/** "TraceId", "trace_id" and "traceId" read as one name; letters of any script are kept. */
function looseNameOf(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** Only a loose name one column alone answers is matched; two columns sharing it match none. */
function columnsByLooseName({
  names,
  matchesLooseNames,
}: {
  names: readonly string[];
  matchesLooseNames: boolean;
}): DatasetColumns {
  if (!matchesLooseNames) return { exact: new Set(names), loose: new Map() };
  const counts = new Map<string, number>();
  for (const name of names) counts.set(looseNameOf(name), (counts.get(looseNameOf(name)) ?? 0) + 1);
  const loose = new Map<string, string>();
  for (const name of names) {
    const looseName = looseNameOf(name);
    if (looseName !== "" && counts.get(looseName) === 1) loose.set(looseName, name);
  }
  return { exact: new Set(names), loose };
}

/** Keeps the keys the dataset has a column for; a key written another way lands in its column. */
function keepDefined({
  record,
  columns,
  dropped,
}: {
  record: DatasetRecordEntry;
  columns: DatasetColumns;
  dropped: Set<string>;
}): DatasetRecordEntry {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "id" || columns.exact.has(key)) kept[key] = value;
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "id" || columns.exact.has(key)) continue;
    const column = columns.loose.get(looseNameOf(key));
    if (column !== undefined && !Object.hasOwn(kept, column)) kept[column] = value;
    else dropped.add(key);
  }

  return kept as DatasetRecordEntry;
}

function readCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function holdsOnlyId(entry: Record<string, unknown>): boolean {
  return Object.keys(entry).every((key) => key === "id");
}
