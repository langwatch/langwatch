import { once } from "node:events";

/** Resolves with `work`, or rejects with the signal's reason once it aborts. */
export async function settleBefore<T>({
  work,
  signal,
}: {
  work: Promise<T>;
  signal: AbortSignal;
}): Promise<T> {
  // A late rejection from abandoned work has nobody waiting for it.
  work.catch(() => undefined);
  signal.throwIfAborted();
  const settled = await Promise.race([
    work.then((value) => ({ value })),
    once(signal, "abort").then(() => undefined),
  ]);
  if (!settled) throw signal.reason;
  return settled.value;
}
