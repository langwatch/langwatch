/**
 * Asks again for the texts a passing refusal left unsent, after a wait each time.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */
import { InstantEvalClassifierUnavailableError } from "@langwatch/instant-eval-judge-contract";

/** How long a page waits before each time it asks again. */
export const INSTANT_EVAL_REASK_WAITS_MS = [500, 2_000, 5_000] as const;

export class InstantEvalReaskService<T> {
  readonly #unsent: T[] = [];

  private constructor(private readonly signal: AbortSignal | null) {}

  static create<T>({ signal }: { signal: AbortSignal | null }): InstantEvalReaskService<T> {
    return new InstantEvalReaskService<T>(signal);
  }

  /** Holds an item that was refused unsent, to be asked for again. */
  add(item: T): void {
    this.#unsent.push(item);
  }

  /**
   * Asks for the items held after each wait in turn, until none is left or a stop comes; answers
   * whether one came. `ask` adds back what is refused again.
   */
  async drain(ask: (items: readonly T[]) => Promise<boolean>): Promise<boolean> {
    for (const waitMs of INSTANT_EVAL_REASK_WAITS_MS) {
      if (this.signal?.aborted || this.#unsent.length === 0) break;
      await this.#wait(waitMs);
      await ask(this.#unsent.splice(0));
    }
    return this.signal?.aborted === true;
  }

  /** Throws where an item is still unsent after every wait, and no stop is why. */
  assertAllSent(): void {
    if (this.#unsent.length === 0 || this.signal?.aborted) return;
    throw new InstantEvalClassifierUnavailableError();
  }

  /** A wait a stop ends early. */
  async #wait(waitMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      this.signal?.addEventListener("abort", done, { once: true });
    });
  }
}
