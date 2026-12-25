/** Settles with the work, or rejects as soon as the signal aborts even if the work ignores it. */
export function untilAborted<T>({
  work,
  signal,
}: {
  work: Promise<T>;
  signal: AbortSignal;
}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work
      .finally(() => signal.removeEventListener("abort", onAbort))
      .then(resolve)
      .catch(reject);
  });
}
