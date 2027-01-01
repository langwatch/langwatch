import type {
  ClickHouseTarget,
  EvaluationStoredSizeRepository,
  PartitionTarget,
  SizeMaterialisation,
  UnstoredPartition,
} from "../evaluation-stored-size.repository.ts";

/**
 * A real twin: each target holds its partitions with parts without stored sizes and each
 * partition's materialisations. A started materialisation finishes at once and stores every size.
 */
export class MemoryEvaluationStoredSizeRepository implements EvaluationStoredSizeRepository {
  static create(): MemoryEvaluationStoredSizeRepository {
    return new MemoryEvaluationStoredSizeRepository();
  }

  /** The private dataplanes this twin routes to; tests set them. */
  privateOrganizations: readonly string[] = [];
  /** Every materialisation started, in order, as `<target>/<partition>`; tests read it. */
  readonly started: string[] = [];
  readonly #unstored = new Map<string, Map<string, UnstoredPartition>>();
  readonly #materialisations = new Map<string, SizeMaterialisation[]>();
  readonly #readsUntilDone = new Map<string, number>();
  readonly #endsUnstored = new Set<string>();
  #nextId = 1;

  private constructor() {}

  /** Sets how many parts of one partition lack stored sizes; tests call it. */
  setPartsWithoutStoredSizes(
    input: PartitionTarget & { parts: number; bytesOnDisk?: number },
  ): void {
    const partitions = this.#unstored.get(targetKey(input)) ?? new Map();
    if (input.parts === 0) partitions.delete(input.partitionId);
    else {
      partitions.set(input.partitionId, {
        partitionId: input.partitionId,
        parts: input.parts,
        unstoredParts: input.parts,
        bytesOnDisk: input.bytesOnDisk ?? input.parts * 1024,
        compactBytesOnDisk: 0,
      });
    }
    this.#unstored.set(targetKey(input), partitions);
  }

  /**
   * Records a materialisation ClickHouse already lists for a partition; tests call it. A running
   * one given `finishesAfterReads` reads as done after that many reads; `storesSizes: false` makes
   * it end with the parts still unstored, as a killed mutation would.
   */
  recordMaterialisation(
    input: PartitionTarget & {
      materialisation: SizeMaterialisation;
      finishesAfterReads?: number;
      storesSizes?: boolean;
    },
  ): void {
    const key = partitionKey(input);
    if (input.finishesAfterReads !== undefined) {
      this.#readsUntilDone.set(key, input.finishesAfterReads);
    }
    if (input.storesSizes === false) this.#endsUnstored.add(key);
    this.#materialisations.set(key, [
      input.materialisation,
      ...(this.#materialisations.get(key) ?? []),
    ]);
  }

  targets(): readonly ClickHouseTarget[] {
    return [{}, ...this.privateOrganizations.map((organizationId) => ({ organizationId }))];
  }

  async findUnstoredPartitions(input: ClickHouseTarget): Promise<UnstoredPartition[]> {
    return [...(this.#unstored.get(targetKey(input))?.values() ?? [])].toSorted((a, b) =>
      a.partitionId.localeCompare(b.partitionId),
    );
  }

  async findSizeMaterialisations(input: PartitionTarget): Promise<SizeMaterialisation[]> {
    const key = partitionKey(input);
    const left = this.#readsUntilDone.get(key);
    if (left !== undefined) {
      if (left <= 0) this.#finish(input);
      else this.#readsUntilDone.set(key, left - 1);
    }
    return [...(this.#materialisations.get(key) ?? [])];
  }

  async startSizeMaterialisation(input: PartitionTarget): Promise<void> {
    this.started.push(partitionKey(input));
    this.recordMaterialisation({
      ...input,
      materialisation: {
        mutationId: `mutation_${this.#nextId++}.txt`,
        isDone: true,
        partsToDo: 0,
        latestFailReason: "",
        cancelledPartReason: "",
      },
    });
    this.setPartsWithoutStoredSizes({ ...input, parts: 0 });
  }

  #finish(input: PartitionTarget): void {
    const key = partitionKey(input);
    this.#readsUntilDone.delete(key);
    const [latest, ...older] = this.#materialisations.get(key) ?? [];
    if (latest)
      this.#materialisations.set(key, [{ ...latest, isDone: true, partsToDo: 0 }, ...older]);
    if (!this.#endsUnstored.delete(key)) this.setPartsWithoutStoredSizes({ ...input, parts: 0 });
  }
}

function targetKey(target: ClickHouseTarget): string {
  return target.organizationId ?? "shared";
}

function partitionKey(input: PartitionTarget): string {
  return `${targetKey(input)}/${input.partitionId}`;
}
