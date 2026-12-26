import type {
  InstantEvalPageAttempts,
  InstantEvalPageAttemptsRepository,
} from "../instant-eval-page-attempts.repository.ts";

/** The failed attempts held in this process alone, for the memory tier and tests. */
export class MemoryInstantEvalPageAttemptsRepository implements InstantEvalPageAttemptsRepository {
  readonly #runs = new Map<string, Map<number, number>>();

  private constructor() {}

  static create(): MemoryInstantEvalPageAttemptsRepository {
    return new MemoryInstantEvalPageAttemptsRepository();
  }

  async add({
    runId,
    page,
    usedNanoUsd,
  }: { runId: string } & InstantEvalPageAttempts): Promise<void> {
    const pages = this.#runs.get(runId) ?? new Map<number, number>();
    pages.set(page, (pages.get(page) ?? 0) + Math.ceil(usedNanoUsd));
    this.#runs.set(runId, pages);
  }

  async findByRun({ runId }: { runId: string }): Promise<InstantEvalPageAttempts[]> {
    return [...(this.#runs.get(runId) ?? [])].map(([page, usedNanoUsd]) => ({ page, usedNanoUsd }));
  }
}
