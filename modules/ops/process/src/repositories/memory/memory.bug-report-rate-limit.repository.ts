import { nowInstant } from "@langwatch/time";

import type {
  BugReportRateLimitRepository,
  BugReportRateLimitWindow,
} from "../bug-report.repository.ts";

/** Expired windows are swept past this many keys, so a stream of distinct callers cannot leak. */
const SWEEP_THRESHOLD = 1_000;

/** The intake's buckets, counted by this process alone. */
export class MemoryBugReportRateLimitRepository implements BugReportRateLimitRepository {
  readonly #windows = new Map<string, { count: number; expiresAt: number }>();
  readonly #sets = new Map<string, { members: Set<string>; expiresAt: number }>();

  private constructor() {}

  static create(): MemoryBugReportRateLimitRepository {
    return new MemoryBugReportRateLimitRepository();
  }

  consume({
    key,
    windowSeconds,
    max,
  }: BugReportRateLimitWindow): Promise<Readonly<{ allowed: boolean; count: number }>> {
    const now = nowInstant().epochMilliseconds;
    this.#sweep(now);
    const open = this.#windows.get(key);
    const window =
      open !== undefined && open.expiresAt > now
        ? open
        : { count: 0, expiresAt: now + windowSeconds * 1000 };
    window.count += 1;
    this.#windows.set(key, window);
    return Promise.resolve({ allowed: window.count <= max, count: window.count });
  }

  /** In memory the process's own count is the shared one. */
  consumeShared(
    window: BugReportRateLimitWindow,
  ): Promise<Readonly<{ allowed: boolean; count: number }>> {
    return this.consume(window);
  }

  countDistinct({
    key,
    member,
    windowSeconds,
  }: {
    key: string;
    member: string;
    windowSeconds: number;
  }): Promise<Readonly<{ distinct: number }>> {
    const now = nowInstant().epochMilliseconds;
    this.#sweep(now);
    const open = this.#sets.get(key);
    const set =
      open !== undefined && open.expiresAt > now
        ? open
        : { members: new Set<string>(), expiresAt: now + windowSeconds * 1000 };
    set.members.add(member);
    this.#sets.set(key, set);
    return Promise.resolve({ distinct: set.members.size });
  }

  #sweep(now: number): void {
    for (const windows of [this.#windows, this.#sets]) {
      if (windows.size < SWEEP_THRESHOLD) continue;
      for (const [key, window] of windows) {
        if (window.expiresAt <= now) windows.delete(key);
      }
    }
  }
}
