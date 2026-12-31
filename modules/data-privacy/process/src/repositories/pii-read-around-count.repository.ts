import type { ReadAroundCounts } from "../rules/pii-read-around-counts.rules.ts";

export type CountedDay = Readonly<{ projectId: string; day: string }>;

export type CountsOfDay = Readonly<{ day: string; counts: ReadAroundCounts }>;

export type DaysAsked = Readonly<{ projectId: string; days: readonly string[] }>;

/** What `pii.readAround` in count mode saw of a project per UTC day: numbers, no text. */
export abstract class PiiReadAroundCountRepository {
  abstract add(input: CountedDay & Readonly<{ counts: ReadAroundCounts }>): Promise<void>;

  /** The counts of the days asked for that have any, in the order asked. */
  abstract findDays(input: DaysAsked): Promise<CountsOfDay[]>;
}
