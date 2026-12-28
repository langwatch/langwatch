import { nowInstant } from "@langwatch/time";

import type {
  EvaluationLateCallRepository,
  LateCallState,
} from "../evaluation-late-call.repository.ts";

type Mark = { holder: string; body: string | null; expiresAtMs: number };

type HeldMark = Readonly<{ key: string; holder: string; ttlMs: number }>;

/** The Redis marks in one process, with a clock a test moves. */
export class MemoryEvaluationLateCallRepository implements EvaluationLateCallRepository {
  readonly #marks = new Map<string, Mark>();

  private constructor(private readonly nowMs: () => number) {}

  static create({
    nowMs = () => nowInstant().epochMilliseconds,
  }: { nowMs?: () => number } = {}): MemoryEvaluationLateCallRepository {
    return new MemoryEvaluationLateCallRepository(nowMs);
  }

  mark({ key, holder, ttlMs }: HeldMark): Promise<boolean> {
    if (this.#live(key)) return Promise.resolve(false);
    this.#marks.set(key, { holder, body: null, expiresAtMs: this.nowMs() + ttlMs });
    return Promise.resolve(true);
  }

  read({ key }: Readonly<{ key: string }>): Promise<LateCallState> {
    const mark = this.#live(key);
    if (!mark) return Promise.resolve({ kind: "none" });
    return Promise.resolve(
      mark.body === null
        ? { kind: "running", holder: mark.holder }
        : { kind: "answered", holder: mark.holder, body: mark.body },
    );
  }

  renew({ key, holder, ttlMs }: HeldMark): Promise<void> {
    const mark = this.#live(key);
    const expiresAtMs = this.nowMs() + ttlMs;
    if (!mark) this.#marks.set(key, { holder, body: null, expiresAtMs });
    else if (mark.holder === holder && mark.body === null) mark.expiresAtMs = expiresAtMs;
    return Promise.resolve();
  }

  settle({
    key,
    holder,
    body,
    ttlMs,
  }: HeldMark & Readonly<{ body: string | null }>): Promise<void> {
    const mark = this.#live(key);
    if (mark && mark.holder !== holder) return Promise.resolve();
    if (body === null) this.#marks.delete(key);
    else this.#marks.set(key, { holder, body, expiresAtMs: this.nowMs() + ttlMs });
    return Promise.resolve();
  }

  #live(key: string): Mark | undefined {
    const mark = this.#marks.get(key);
    if (mark && mark.expiresAtMs > this.nowMs()) return mark;
    this.#marks.delete(key);
    return undefined;
  }
}
