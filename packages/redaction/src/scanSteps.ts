/** A scan that stops after each slice of a long text; a text of one slice has no stops. */
export type ScanSteps<Result> = Generator<undefined, Result, undefined>;

/** Runs a scan to its end without a stop. */
export function inOneGo<Result>(steps: ScanSteps<Result>): Result {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Runs a scan and lets the event loop take a turn at each stop, so a server stays responsive. */
export async function inTurns<Result>(steps: ScanSteps<Result>): Promise<Result> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}
