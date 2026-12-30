/**
 * A listed dispatcher wakes on its own listed signal instead of waiting out its poll.
 * Spec: specs/listed-run-wake.feature.
 */
import { createTestLogger } from "@langwatch/test-harness";
import fastq from "fastq";
import { describe, expect, it, vi } from "vitest";

import { GroupQueueDispatcher } from "../dispatcher.ts";
import type { ClaimedBatch } from "../scripts.ts";

const LISTED_SIGNAL = "{test}:gq:signal:listed";

function listedDispatcher({
  brpop,
  claimBatch,
}: {
  brpop: (key: string, timeout: number) => Promise<unknown>;
  claimBatch: () => Promise<ClaimedBatch>;
}) {
  return new GroupQueueDispatcher({
    scripts: {
      getSignalKey: () => "{test}:gq:signal",
      getEarliestReadyScore: async () => null,
      getEarliestCandidateScore: async () => null,
      claimBatch,
    },
    processingQueue: fastq.promise(async () => {}, 1),
    blockingConnection: { brpop, del: vi.fn(async () => 0) },
    queueName: "{test}",
    globalConcurrency: 1,
    activeTtlSec: 300,
    signalTimeoutSec: 0.4,
    logger: createTestLogger().logger,
    listedGroupsKeys: async () => ["{test}:gq:listed:a"],
    listedSignalKey: LISTED_SIGNAL,
  });
}

describe("GroupQueueDispatcher running listed groups", () => {
  describe("given it waits for its next poll", () => {
    describe("when the listed signal is pushed", () => {
      /** @scenario "A listed signal ends the listed consumer's wait for its next poll" */
      it("claims at once, blocking only on the listed signal", async () => {
        const claimedAt: number[] = [];
        let push: (() => void) | undefined;
        const brpop = vi.fn(
          (_key: string, _timeout: number) =>
            new Promise<unknown>((resolve) => {
              push = () => resolve([LISTED_SIGNAL, "1"]);
            }),
        );
        const dispatcher = listedDispatcher({
          brpop,
          claimBatch: async () => {
            claimedAt.push(Date.now());
            return { claims: [], passedOverUntilMs: null };
          },
        });

        dispatcher.start();
        await vi.waitFor(() => expect(claimedAt).toHaveLength(1), { timeout: 2_000, interval: 5 });
        await vi.waitFor(() => expect(push).toBeDefined(), { timeout: 2_000, interval: 5 });
        const pushedAt = Date.now();
        push!();
        await vi.waitFor(() => expect(claimedAt).toHaveLength(2), { timeout: 2_000, interval: 5 });
        dispatcher.requestShutdown();
        await dispatcher.waitUntilStopped();

        // The idle poll is 400 ms: a claim well before it came from the signal.
        expect(claimedAt[1]! - pushedAt).toBeLessThan(200);
        expect(brpop.mock.calls.every(([key]) => key === LISTED_SIGNAL)).toBe(true);
      });
    });
  });

  describe("given its wait on the listed signal fails", () => {
    describe("when its next poll comes due", () => {
      /** @scenario "A listed consumer whose signal wait fails still claims at its poll" */
      it("claims as before", async () => {
        const claimBatch = vi.fn(async (): Promise<ClaimedBatch> => ({
          claims: [],
          passedOverUntilMs: null,
        }));
        const dispatcher = listedDispatcher({
          brpop: async () => {
            throw new Error("Connection is closed.");
          },
          claimBatch,
        });

        dispatcher.start();
        await vi.waitFor(() => expect(claimBatch.mock.calls.length).toBeGreaterThanOrEqual(3), {
          timeout: 3_000,
          interval: 10,
        });
        dispatcher.requestShutdown();
        await dispatcher.waitUntilStopped();
      });
    });
  });
});
