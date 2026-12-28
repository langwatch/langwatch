import { createLogger } from "@langwatch/observability";

import type { DatasetChunkRepository } from "../repositories/dataset-chunk.repository.ts";
import {
  type DatasetMutationRecord,
  isChunkLine,
  readOffsets,
} from "../rules/dataset-chunk-lines.rules.ts";
import type { ChunkOffset } from "../rules/dataset-chunking.rules.ts";

/** What the off-lock read saw: the chunks it covered, and where each found id sat. */
export type HeldIdsScan = Readonly<{
  /** False when a chunk could not be read off the lock: the confirm then rereads every chunk. */
  readable: boolean;
  chunkCount: number;
  offsets: readonly ChunkOffset[];
  foundIn: ReadonlyMap<string, number>;
}>;

const logger = createLogger("langwatch:datasets:mutations");

type ChunkSource = Readonly<{ storage: DatasetChunkRepository; projectId: string }>;

/**
 * Which chunks of a chunked dataset hold given ids. For a redelivered append, chunks are read
 * newest first until every id is found, off the lock; under it, only the chunks ids were found
 * in and the chunks written since are read again, unless the older chunks changed.
 */
export class DatasetChunkHeldIdsService {
  static create(): DatasetChunkHeldIdsService {
    return new DatasetChunkHeldIdsService();
  }

  private constructor() {}

  async scan(
    input: ChunkSource & { dataset: DatasetMutationRecord; ids: ReadonlySet<string> },
  ): Promise<HeldIdsScan> {
    const chunkCount = input.dataset.chunkCount ?? 0;
    try {
      const found = await this.readNewestFirst({
        ...input,
        datasetId: input.dataset.id,
        indices: range(0, chunkCount),
      });
      const foundIn = new Map([...found].map(([id, { index }]) => [id, index] as const));
      return { readable: true, chunkCount, offsets: readOffsets(input.dataset), foundIn };
    } catch {
      logger.warn(
        { projectId: input.projectId, datasetId: input.dataset.id },
        "off-lock chunk read failed during held-id scan; falling back to full in-lock scan",
      );
      return { readable: false, chunkCount, offsets: [], foundIn: new Map() };
    }
  }

  /** Under the lock: the ids of `ids` the dataset holds now, each with its stored entry. */
  async confirm(
    input: ChunkSource & {
      current: DatasetMutationRecord;
      ids: ReadonlySet<string>;
      scan: HeldIdsScan | null;
    },
  ): Promise<Map<string, unknown>> {
    const chunkCount = input.current.chunkCount ?? 0;
    const scan = input.scan;
    const indices =
      scan?.readable && olderChunksKept({ scan, current: input.current })
        ? [...new Set(scan.foundIn.values()), ...range(scan.chunkCount, chunkCount)]
        : range(0, chunkCount);
    const foundIn = await this.readNewestFirst({
      ...input,
      datasetId: input.current.id,
      indices: indices.toSorted((a, b) => a - b),
    });
    return new Map([...foundIn].map(([id, { entry }]) => [id, entry] as const));
  }

  /**
   * Pre-lock locate scan (no lock held): finds which chunk holds each of `ids`. A hint, never
   * authoritative: the caller re-validates under the lock and bails to a full scan on any
   * discrepancy, including the empty hint an unreadable chunk leaves.
   */
  async locate({
    storage,
    projectId,
    datasetId,
    ids,
    chunkCount,
  }: {
    storage: DatasetChunkRepository;
    projectId: string;
    datasetId: string;
    ids: Set<string>;
    chunkCount: number;
  }): Promise<{ affectedIndices: number[]; locatedIds: Set<string> }> {
    const affected = new Set<number>();
    const locatedIds = new Set<string>();
    const remaining = new Set(ids);
    for (let index = 0; index < chunkCount && remaining.size > 0; index++) {
      let rows: unknown[];
      try {
        rows = await storage.readChunk({ projectId, datasetId, index });
      } catch {
        // Couldn't read this chunk off the lock (e.g. racing a rewrite). An empty hint
        // sends the caller to the proven full in-lock scan, never a partial locate.
        logger.warn(
          { projectId, datasetId, index },
          "off-lock chunk read failed during id locate; abandoning fast-path hint, falling back to full in-lock scan",
        );

        return { affectedIndices: [], locatedIds: new Set() };
      }

      for (const line of rows) {
        if (isChunkLine(line) && remaining.has(line.id)) {
          affected.add(index);
          locatedIds.add(line.id);
          remaining.delete(line.id);
        }
      }
    }

    return { affectedIndices: [...affected].toSorted((a, b) => a - b), locatedIds };
  }

  private async readNewestFirst(
    input: ChunkSource & { datasetId: string; ids: ReadonlySet<string>; indices: number[] },
  ): Promise<Map<string, { index: number; entry: unknown }>> {
    const foundIn = new Map<string, { index: number; entry: unknown }>();
    for (const index of input.indices.toReversed()) {
      if (foundIn.size === input.ids.size) break;
      const rows = await input.storage.readChunk({
        projectId: input.projectId,
        datasetId: input.datasetId,
        index,
      });
      for (const line of rows) {
        if (isChunkLine(line) && input.ids.has(line.id)) {
          foundIn.set(line.id, { index, entry: line.entry });
        }
      }
    }
    return foundIn;
  }
}

/** The chunks the scan read still hold the same rows: none was rewritten, removed or moved. */
function olderChunksKept({
  scan,
  current,
}: {
  scan: HeldIdsScan;
  current: DatasetMutationRecord;
}): boolean {
  const offsets = readOffsets(current);
  if (scan.offsets.length !== scan.chunkCount) return false;
  if (offsets.length !== (current.chunkCount ?? 0) || offsets.length < scan.chunkCount) {
    return false;
  }
  return scan.offsets.every((seen, index) => {
    const now = offsets[index];
    return (
      now !== undefined &&
      now.startRow === seen.startRow &&
      now.endRow === seen.endRow &&
      now.byteSize === seen.byteSize
    );
  });
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, offset) => from + offset);
}
