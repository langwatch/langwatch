/** How long a loop may keep the process to itself: far under the 30 s a store waits for a write. */
const LONGEST_RUN_MS = 25;

/**
 * Lets other work of the process run in between the steps of a long loop, so folding a trace of
 * thousands of spans holds up neither a write that is under way nor an answer to a request.
 */
export class LoopTurns {
  static start(): LoopTurns {
    return new LoopTurns();
  }

  private runningSince = performance.now();

  private constructor() {}

  /** A turn for other work when this loop ran long enough, else nothing to wait for. */
  whenDue(): Promise<void> | undefined {
    if (performance.now() - this.runningSince < LONGEST_RUN_MS) return undefined;
    return new Promise((resolve) => {
      setImmediate(() => {
        this.runningSince = performance.now();
        resolve();
      });
    });
  }
}
