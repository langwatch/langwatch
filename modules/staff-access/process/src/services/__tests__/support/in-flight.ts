/** Counts the reads running at once: `track` holds each one open for a turn of the event loop. */
export function inFlightCounter() {
  const counter = { now: 0, most: 0 };
  const track = async <Value>(value: Value): Promise<Value> => {
    counter.now += 1;
    counter.most = Math.max(counter.most, counter.now);
    await new Promise((resolve) => setTimeout(resolve, 0));
    counter.now -= 1;
    return value;
  };
  return { counter, track };
}
