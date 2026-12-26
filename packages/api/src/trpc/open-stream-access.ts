/**
 * An open stream asks the decision that opened it again, and ends once it is refused
 * (ADR-272, decision 5). Every subscription passes here, so a new one is held to it by default.
 */
import { createLogger } from "@langwatch/observability";

import {
  OPEN_ACCESS_CHECK_LIMIT_MS,
  OPEN_ACCESS_MAX_AGE_MS,
} from "../access/open-socket-access.ts";

/** With one failed check between two turns, a stream still ends inside five minutes. */
const TURN_MIN_MS = 90_000;

const logger = createLogger("langwatch:trpc:open-stream");

type AccessTurnsOptions = Readonly<{
  /** Resolves while the reader is still let in; rejects with the refusal, or with a failure. */
  askAgain: () => Promise<void>;
  /** Tells a refusal from a check that could not be made. */
  isRefusal: (failure: unknown) => boolean;
  onRefused: (refusal: unknown) => void;
  onFailed: (failure: unknown) => void;
}>;

/** One stream's turns, on one timer. A failed check says nothing, so the last answer stands. */
class AccessTurns {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(private readonly options: AccessTurnsOptions) {}

  /** Spread over the turn's width, so streams opened together do not all ask together. */
  next(): void {
    if (this.#stopped) return;
    this.#arm({
      afterMs: TURN_MIN_MS + Math.floor(Math.random() * (OPEN_ACCESS_MAX_AGE_MS - TURN_MIN_MS)),
      run: () => void this.#turn(),
    });
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  async #turn(): Promise<void> {
    try {
      await this.#askWithinLimit();
    } catch (failure) {
      if (this.#stopped) return;
      if (this.options.isRefusal(failure)) {
        this.stop();
        this.options.onRefused(failure);
        return;
      }
      this.options.onFailed(failure);
    }
    this.next();
  }

  #askWithinLimit(): Promise<void> {
    const limit = new Promise<never>((_resolve, reject) => {
      this.#arm({
        afterMs: OPEN_ACCESS_CHECK_LIMIT_MS,
        run: () => reject(new Error(`no answer within ${OPEN_ACCESS_CHECK_LIMIT_MS} ms`)),
      });
    });
    return Promise.race([this.options.askAgain(), limit]);
  }

  #arm({ afterMs, run }: { afterMs: number; run: () => void }): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(run, afterMs);
    this.#timer.unref();
  }
}

/**
 * The values `open` answers, for as long as `askAgain` lets their reader in. A refusal aborts the
 * signal `open` was handed and is thrown to the reader.
 */
export async function* streamWhileAllowed({
  open,
  askAgain,
  isRefusal,
  signal,
  procedure,
}: Pick<AccessTurnsOptions, "askAgain" | "isRefusal"> &
  Readonly<{
    open: (signal: AbortSignal) => Promise<AsyncIterable<unknown>>;
    /** The reader's own: aborted when they go. */
    signal: AbortSignal | undefined;
    procedure: string;
  }>): AsyncGenerator<unknown> {
  const lost = new AbortController();
  const turns = new AccessTurns({
    askAgain,
    isRefusal,
    onRefused: (refusal) => lost.abort(refusal),
    onFailed: (error) =>
      logger.warn(
        { error, endpoint: procedure },
        "an open stream's access could not be checked; its last answer stands until the next turn",
      ),
  });
  const stop = () => turns.stop();
  signal?.addEventListener("abort", stop, { once: true });

  try {
    if (!signal?.aborted) turns.next();
    const source = await open(signal ? AbortSignal.any([signal, lost.signal]) : lost.signal);
    yield* untilLost({ source, lost: lost.signal });
  } finally {
    stop();
    signal?.removeEventListener("abort", stop);
  }
}

/** The same values, failing with the refusal the moment `lost` aborts, whoever is waiting. */
function untilLost({
  source,
  lost,
}: {
  source: AsyncIterable<unknown>;
  lost: AbortSignal;
}): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]() {
      const values = source[Symbol.asyncIterator]();

      return {
        next: () => nextUnlessLost({ values, lost }),
        return: async () => {
          await values.return?.();

          return { done: true, value: undefined };
        },
      };
    },
  };
}

/** A race per value rather than one shared race, which would hold every value it lost to. */
async function nextUnlessLost({
  values,
  lost,
}: {
  values: AsyncIterator<unknown>;
  lost: AbortSignal;
}): Promise<IteratorResult<unknown>> {
  // Not awaited: a handler that ignores its signal answers this only at its next value.
  const leave = () => void values.return?.().catch(() => {});
  if (lost.aborted) {
    leave();
    throw lost.reason;
  }

  let end = leave;
  const ended = new Promise<never>((_resolve, reject) => {
    end = () => {
      leave();
      reject(lost.reason);
    };
  });
  lost.addEventListener("abort", end, { once: true });
  try {
    return await Promise.race([values.next(), ended]);
  } finally {
    lost.removeEventListener("abort", end);
  }
}
