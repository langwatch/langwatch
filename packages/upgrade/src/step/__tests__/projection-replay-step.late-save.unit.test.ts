import { afterEach, describe, expect, it } from "vitest";

import { type LaneReplayer, defineProjectionReplayStep } from "../projection-replay-step.ts";

const LANE = "analytics.traceAnalytics";

describe("defineProjectionReplayStep with a checkpoint save that rejects late", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    unhandled.length = 0;
  });

  it("leaves no unhandled rejection while the abandoned run is still going", async () => {
    process.on("unhandledRejection", onUnhandled);
    const refusal = new Error("passed its deadline; checkpoint refused");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const replayer: LaneReplayer = {
      async replayLane({ lane, onBatchComplete }) {
        onBatchComplete?.({ batchNum: 1, totalBatches: 2 });
        await gate;
        return {
          lane,
          kind: "fold",
          aggregatesReplayed: 0,
          totalEvents: 0,
          replayedThrough: "2026-10-07T12:00:00Z",
        };
      },
    };
    const step = defineProjectionReplayStep({
      id: "analytics:late-save",
      description: "Replays a lane whose checkpoint save is refused.",
      lane: LANE,
      replayer,
      needsOldWritersGone: true,
    });

    const run = step.run({
      checkpoint: {
        resumeFrom: null,
        save: async () => {
          throw refusal;
        },
      },
      dryRun: false,
      signal: new AbortController().signal,
      log: { info: () => undefined, warn: () => undefined },
    });
    const outcome = run.then(
      () => null,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(unhandled).toEqual([]);

    release();
    expect(await outcome).toBe(refusal);
  });
});
