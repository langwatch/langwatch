import { MAX_SCAN_LENGTH } from "./jsonEscapes.ts";

/** A scan that stops between the steps of a long text; a shorter text has no stops. */
export type ScanSteps<Result> = Generator<undefined, Result, undefined>;

/** A stop before the next step, when the text is long. */
export function* pauseIn(text: string): ScanSteps<void> {
  if (text.length > MAX_SCAN_LENGTH) yield;
}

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
