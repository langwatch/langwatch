/**
 * Waiting on a provider or the gateway only for as long as the caller does: the caller's stop or a
 * time limit ends the wait, and the answer itself goes on, so its usage can still be read.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 */

/** The answer, or the signal's reason once it fires first; the answer itself goes on. */
export function untilAborted<T>({
  answer,
  signal,
}: {
  answer: Promise<T>;
  signal: AbortSignal;
}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    // A signal that fired while the answer was starting raises no event any more.
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    void answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Resolves after `ms`, or rejects with the signal's reason as soon as it fires. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
