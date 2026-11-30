import {
  TraceIndexMaterialisationRepository,
  type MaterialisationMutation,
  type MaterialisationTarget,
} from "../trace-index-materialisation.repository.ts";

/** One materialisation's `system.mutations` rows and how many times it was started. */
class MemoryMaterialisation {
  readonly mutations: MaterialisationMutation[] = [];
  issued = 0;

  record(mutation: MaterialisationMutation): void {
    const at = this.mutations.findIndex((each) => each.mutationId === mutation.mutationId);
    if (at >= 0) this.mutations.splice(at, 1);
    this.mutations.unshift(mutation);
  }

  start(): void {
    this.issued += 1;
    this.record({
      mutationId: `mutation_memory_${this.issued}.txt`,
      isDone: false,
      partsToDo: 1,
      latestFailReason: "",
    });
  }
}

/** One target's Origin column: its mutations, and its parts written before goose 00137. */
class MemoryOriginColumn extends MemoryMaterialisation {
  partsMissing = 1;
}

/**
 * In-memory `system.mutations` for the index, the metadata columns and, per target, the Origin
 * column: seeded by a test. Targets are named by key; any but `shared` routes privately.
 */
export class MemoryTraceIndexMaterialisationRepository extends TraceIndexMaterialisationRepository {
  readonly #index = new MemoryMaterialisation();
  readonly #metadataColumns = new MemoryMaterialisation();
  /** One part written before goose 00126 until a test says the columns are on disk. */
  #partsMissingMetadataColumns = 1;
  readonly #originColumn: ReadonlyMap<string, MemoryOriginColumn>;

  static create({
    originTargets = ["shared"],
  }: { originTargets?: readonly string[] } = {}): MemoryTraceIndexMaterialisationRepository {
    return new MemoryTraceIndexMaterialisationRepository(originTargets);
  }

  private constructor(originTargets: readonly string[]) {
    super();
    this.#originColumn = new Map(originTargets.map((key) => [key, new MemoryOriginColumn()]));
  }

  /** Records a target's Origin mutation as its newest, or replaces the one with the same id. */
  recordOriginColumn({
    target,
    mutation,
  }: {
    target: string;
    mutation: MaterialisationMutation;
  }): void {
    this.#origin(target).record(mutation);
  }

  /** Sets how many of a target's active parts do not yet store Origin; 0 means all do. */
  holdPartsMissingOriginColumn({ target, parts }: { target: string; parts: number }): void {
    this.#origin(target).partsMissing = parts;
  }

  /** How many times a target's Origin materialisation was started. */
  issuedOriginColumn({ target }: { target: string }): number {
    return this.#origin(target).issued;
  }

  originColumnTargets(): readonly MaterialisationTarget[] {
    return [...this.#originColumn.keys()].map((key) =>
      key === "shared" ? { key } : { key, organizationId: key },
    );
  }

  async findOriginColumnMutations({
    target,
  }: {
    target: MaterialisationTarget;
  }): Promise<MaterialisationMutation[]> {
    return [...this.#origin(target.key).mutations];
  }

  async countPartsMissingOriginColumn({
    target,
  }: {
    target: MaterialisationTarget;
  }): Promise<number> {
    return this.#origin(target.key).partsMissing;
  }

  async materialiseOriginColumn({ target }: { target: MaterialisationTarget }): Promise<void> {
    this.#origin(target.key).start();
  }

  #origin(target: string): MemoryOriginColumn {
    const column = this.#originColumn.get(target);
    if (!column) throw new Error(`no ClickHouse target "${target}" in this memory twin`);
    return column;
  }

  /** Records an index mutation as the newest, or replaces the one with the same id. */
  record(mutation: MaterialisationMutation): void {
    this.#index.record(mutation);
  }

  /** How many times the index materialisation was started. */
  issued(): number {
    return this.#index.issued;
  }

  /** Records a metadata-column mutation as the newest, or replaces the one with the same id. */
  recordAnalyticsMetadataColumns(mutation: MaterialisationMutation): void {
    this.#metadataColumns.record(mutation);
  }

  /** Sets how many active parts do not yet store every metadata column; 0 means all do. */
  holdPartsMissingAnalyticsMetadataColumns(parts: number): void {
    this.#partsMissingMetadataColumns = parts;
  }

  /** How many times the metadata columns' materialisation was started. */
  issuedAnalyticsMetadataColumns(): number {
    return this.#metadataColumns.issued;
  }

  async findUpdatedAtIndexMutations(): Promise<MaterialisationMutation[]> {
    return [...this.#index.mutations];
  }

  async materialiseUpdatedAtIndex(): Promise<void> {
    this.#index.start();
  }

  async findAnalyticsMetadataColumnMutations(): Promise<MaterialisationMutation[]> {
    return [...this.#metadataColumns.mutations];
  }

  async countPartsMissingAnalyticsMetadataColumns(): Promise<number> {
    return this.#partsMissingMetadataColumns;
  }

  async materialiseAnalyticsMetadataColumns(): Promise<void> {
    this.#metadataColumns.start();
  }
}
