import type {
  EvalResultsFillCopy,
  EvalResultsFillRepository,
  EvalResultsFillTarget,
} from "../eval-results-fill.repository.ts";

/**
 * The memory tier keeps one results store and no copy, so there is nothing to fill: one target
 * with no partitions, which the fill marks filled. Suites seed partitions to drive the fill.
 */
export class MemoryEvalResultsFillRepository implements EvalResultsFillRepository {
  readonly copied: { partition: string; slice: number; slices: number }[] = [];
  readonly #filled = new Set<string>();

  private constructor(private readonly sourcePartitions: readonly string[]) {}

  static create({
    partitions = [],
  }: { partitions?: readonly string[] } = {}): MemoryEvalResultsFillRepository {
    return new MemoryEvalResultsFillRepository(partitions);
  }

  targets(): readonly EvalResultsFillTarget[] {
    return [{ key: "shared" }];
  }

  async partitions(): Promise<readonly string[]> {
    return this.sourcePartitions;
  }

  async copy({
    partition,
    slice,
    slices,
  }: {
    target: EvalResultsFillTarget;
    partition: string;
    slice: number;
    slices: number;
  }): Promise<EvalResultsFillCopy> {
    this.copied.push({ partition, slice, slices });
    return { ok: true };
  }

  async isFilled({ target }: { target: EvalResultsFillTarget }): Promise<boolean> {
    return this.#filled.has(target.key);
  }

  async eraseDeletedTraces(): Promise<void> {}

  async realignRetention(): Promise<void> {}

  async markFilled({ target }: { target: EvalResultsFillTarget }): Promise<void> {
    this.#filled.add(target.key);
  }
}
