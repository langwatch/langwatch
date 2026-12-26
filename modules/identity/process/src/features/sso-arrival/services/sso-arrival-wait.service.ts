/** The longest a sign-in waits for everything its single sign-on arrival does. */
export const ARRIVAL_WAIT_MS = 8_000;

/** Whether the work settled within the wait. The work goes on either way, so it must not reject. */
export async function settlesInTime({
  work,
  waitMs,
}: {
  work: Promise<void>;
  waitMs: number;
}): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), waitMs);
  });
  try {
    return await Promise.race([work.then(() => true), waited]);
  } finally {
    clearTimeout(timer);
  }
}
