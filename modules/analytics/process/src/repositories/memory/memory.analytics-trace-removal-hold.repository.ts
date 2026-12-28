import { nowInstant } from "@langwatch/time";

import { AnalyticsTraceRemovalHoldRepository } from "../analytics-trace-removal-hold.repository.ts";

/** The Redis hold's memory twin: the same expiry, held in this process. */
export class MemoryAnalyticsTraceRemovalHoldRepository extends AnalyticsTraceRemovalHoldRepository {
  static create(): MemoryAnalyticsTraceRemovalHoldRepository {
    return new MemoryAnalyticsTraceRemovalHoldRepository();
  }

  readonly #until = new Map<string, number>();

  private constructor() {
    super();
  }

  hold({ projectIds, ms }: { projectIds: readonly string[]; ms: number }): Promise<void> {
    const until = nowInstant().epochMilliseconds + ms;
    for (const projectId of projectIds) this.#until.set(projectId, until);
    return Promise.resolve();
  }

  findHeld({ projectIds }: { projectIds: readonly string[] }): Promise<string[]> {
    const now = nowInstant().epochMilliseconds;
    return Promise.resolve(
      projectIds.filter((projectId) => (this.#until.get(projectId) ?? 0) > now),
    );
  }
}
