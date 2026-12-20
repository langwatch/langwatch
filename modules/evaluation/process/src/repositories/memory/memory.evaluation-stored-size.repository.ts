import type {
  ClickHouseTarget,
  EvaluationStoredSizeRepository,
  SizeMaterialisation,
} from "../evaluation-stored-size.repository.ts";

/**
 * A real twin: each target holds a count of parts without stored sizes and its materialisations.
 * A started materialisation finishes at once and stores every size, as a small table would.
 */
export class MemoryEvaluationStoredSizeRepository implements EvaluationStoredSizeRepository {
  static create(): MemoryEvaluationStoredSizeRepository {
    return new MemoryEvaluationStoredSizeRepository();
  }

  /** The private dataplanes this twin routes to; tests set them. */
  privateOrganizations: readonly string[] = [];
  readonly #partsWithout = new Map<string, number>();
  readonly #materialisations = new Map<string, SizeMaterialisation[]>();
  readonly #readsUntilDone = new Map<string, number>();
  readonly #endsUnstored = new Set<string>();
  #nextId = 1;

  private constructor() {}

  /** Sets how many parts on a target lack stored sizes; tests call it. */
  setPartsWithoutStoredSizes(input: ClickHouseTarget & { parts: number }): void {
    this.#partsWithout.set(keyOf(input), input.parts);
  }

  /**
   * Records a materialisation ClickHouse already lists on a target; tests call it. A running one
   * given `finishesAfterReads` reads as done after that many reads; `storesSizes: false` makes it
   * end with every part still unstored, as a killed mutation would.
   */
  recordMaterialisation(
    input: ClickHouseTarget & {
      materialisation: SizeMaterialisation;
      finishesAfterReads?: number;
      storesSizes?: boolean;
    },
  ): void {
    const key = keyOf(input);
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

  async countPartsWithoutStoredSizes(input: ClickHouseTarget): Promise<number> {
    return this.#partsWithout.get(keyOf(input)) ?? 0;
  }

  async findSizeMaterialisations(input: ClickHouseTarget): Promise<SizeMaterialisation[]> {
    const key = keyOf(input);
    const left = this.#readsUntilDone.get(key);
    if (left !== undefined) {
      if (left <= 0) this.#finish(key);
      else this.#readsUntilDone.set(key, left - 1);
    }
    return [...(this.#materialisations.get(key) ?? [])];
  }

  async startSizeMaterialisation(input: ClickHouseTarget): Promise<void> {
    this.recordMaterialisation({
      ...input,
      materialisation: {
        mutationId: `mutation_${this.#nextId++}.txt`,
        isDone: true,
        partsToDo: 0,
        latestFailReason: "",
      },
    });
    this.#partsWithout.set(keyOf(input), 0);
  }

  #finish(key: string): void {
    this.#readsUntilDone.delete(key);
    const [latest, ...older] = this.#materialisations.get(key) ?? [];
    if (latest)
      this.#materialisations.set(key, [{ ...latest, isDone: true, partsToDo: 0 }, ...older]);
    if (!this.#endsUnstored.delete(key)) this.#partsWithout.set(key, 0);
  }
}

function keyOf(target: ClickHouseTarget): string {
  return target.organizationId ?? "";
}
