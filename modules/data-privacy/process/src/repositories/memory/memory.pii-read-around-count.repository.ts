import {
  addedCounts,
  NO_READ_AROUND_COUNTS,
  type ReadAroundCounts,
} from "../../rules/pii-read-around-counts.rules.ts";
import {
  type CountedDay,
  type CountsOfDay,
  type DaysAsked,
  PiiReadAroundCountRepository,
} from "../pii-read-around-count.repository.ts";

/** In-memory twin of the Redis day counts. */
export class MemoryPiiReadAroundCountRepository extends PiiReadAroundCountRepository {
  readonly #counts = new Map<string, ReadAroundCounts>();

  static create(): MemoryPiiReadAroundCountRepository {
    return new MemoryPiiReadAroundCountRepository();
  }

  async add({ projectId, day, counts }: CountedDay & { counts: ReadAroundCounts }): Promise<void> {
    const key = `${projectId}:${day}`;
    this.#counts.set(key, addedCounts(this.#counts.get(key) ?? NO_READ_AROUND_COUNTS, counts));
  }

  async findDays({ projectId, days }: DaysAsked): Promise<CountsOfDay[]> {
    return days.flatMap((day) => {
      const counts = this.#counts.get(`${projectId}:${day}`);
      return counts ? [{ day, counts }] : [];
    });
  }
}
