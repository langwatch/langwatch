/** Runs `run` over every item, at most `atOnce` at a time; the first failure stops the rest. */
export async function eachAtOnce<Item, Result>({
  items,
  atOnce,
  run,
}: {
  items: readonly Item[];
  atOnce: number;
  run: (item: Item) => Promise<Result>;
}): Promise<Result[]> {
  const results = new Map<number, Result>();
  const queue = items.entries();
  let isStopped = false;
  const worker = async () => {
    for (const [index, item] of queue) {
      if (isStopped) return;
      try {
        results.set(index, await run(item));
      } catch (error) {
        isStopped = true;
        throw error;
      }
    }
  };
  // Every worker is waited for, so no statement still runs when a failure is reported.
  const ends = await Promise.allSettled(
    Array.from({ length: Math.max(1, Math.min(atOnce, items.length)) }, worker),
  );
  const failed = ends.find((end) => end.status === "rejected");
  if (failed !== undefined) throw failed.reason;
  return [...results].toSorted(([left], [right]) => left - right).map(([, result]) => result);
}
