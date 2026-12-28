import {
  ClickHouseMutationRunningError,
  ClickHouseWritesHeldError,
} from "@langwatch/clickhouse-client";
import { GroupQueueError } from "@langwatch/group-queue";
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import { backOffWhenOverloaded } from "../groupQueueFactory.ts";

/** Spec: packages/group-queue/specs/batch-bisection.feature */

const failed = (error: unknown) =>
  backOffWhenOverloaded({
    queueName: "{event-sourcing/jobs}",
    run: () => Promise.reject(error),
  }).catch((caught: unknown) => caught);

/** The client's refusal for a statement it shed, as the process store raises it. */
class ShedStatement extends HandledError {
  constructor({ reasons }: { reasons: readonly Error[] }) {
    super("clickhouse_overloaded", "clickhouse_overloaded", { reasons });
  }
}

const clickHouseError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/** The retry delay a failure names, read off whatever the queue was handed. */
const retryAfterMsOf = (error: unknown): unknown =>
  error instanceof GroupQueueError ? error.retryAfterMs : undefined;

/** Work refused a statement slot waits a randomised 2 to 5 seconds. */
const expectNoSlotWait = (error: unknown) => {
  const wait = retryAfterMsOf(error);
  expect(wait).toBeGreaterThanOrEqual(2_000);
  expect(wait).toBeLessThan(5_000);
};

/** A server out of memory is waited out for a randomised 30 to 60 seconds. */
const expectMemoryOverloadWait = (error: unknown) => {
  const wait = retryAfterMsOf(error);
  expect(wait).toBeGreaterThanOrEqual(30_000);
  expect(wait).toBeLessThan(60_000);
};

describe("backOffWhenOverloaded", () => {
  describe("when ClickHouse answers code 159", () => {
    it("names a retry delay so the queue backs the batch off whole", async () => {
      const cause = clickHouseError("159", "TIMEOUT_EXCEEDED");

      const error = await failed(cause);

      expect(error).toBeInstanceOf(GroupQueueError);
      expect(error).toMatchObject({ retryable: true, retryAfterMs: 0, cause });
      expect(error).toMatchObject({ message: expect.stringContaining("code 159") });
    });
  });

  describe.each([
    ["MEMORY_LIMIT_EXCEEDED"],
    ["(total) memory limit exceeded: would use 2.50 GiB, maximum: 4.25 GiB"],
    ["Memory limit (total) exceeded: would use 7.90 GiB, maximum: 7.80 GiB"],
  ])("when the server is out of memory (code 241, %s)", (message) => {
    /** @scenario "A server out of memory backs the work off for at least half a minute" */
    it("names a wait of 30 to 60 seconds, so the refused work does not storm the server", async () => {
      const cause = clickHouseError("241", message);

      const error = await failed(cause);

      expect(error).toBeInstanceOf(GroupQueueError);
      expect(error).toMatchObject({ retryable: true, cause });
      expect(error).toMatchObject({ message: expect.stringContaining("code 241") });
      expectMemoryOverloadWait(error);
    });
  });

  /** @scenario "A server out of memory backs the work off for at least half a minute" */
  it("floors a single job's wait the same way, under the resilient client's refusal", async () => {
    const handled = new ShedStatement({
      reasons: [clickHouseError("241", "Memory limit (total) exceeded: would use 7.90 GiB")],
    });

    const errors = await Promise.all(
      Array.from({ length: 20 }, () =>
        backOffWhenOverloaded({
          queueName: "{event-sourcing/jobs}",
          unit: "job",
          run: () => Promise.reject(handled),
        }).catch((caught: unknown) => caught),
      ),
    );

    errors.forEach(expectMemoryOverloadWait);
    expect(new Set(errors.map(retryAfterMsOf)).size).toBeGreaterThan(1);
  });

  describe("when ClickHouse has no statement slot for the batch (code 202)", () => {
    /** @scenario "A job refused for want of a statement slot waits a jittered 2 to 5 seconds" */
    it("names a wait of 2 to 5 seconds, so the refused jobs do not take the slots back at once", async () => {
      const cause = clickHouseError("202", "Too many simultaneous queries");

      const error = await failed(cause);

      expect(error).toBeInstanceOf(GroupQueueError);
      expect(error).toMatchObject({ retryable: true, cause });
      expectNoSlotWait(error);
      expect(error).toMatchObject({ cause: { code: "202" } });
    });

    /** @scenario "A job refused for want of a statement slot waits a jittered 2 to 5 seconds" */
    it("spreads the waits of jobs refused together", async () => {
      const cause = clickHouseError("202", "Too many simultaneous queries");

      const errors = await Promise.all(Array.from({ length: 20 }, () => failed(cause)));
      const waits = errors.map(retryAfterMsOf);

      expect(new Set(waits).size).toBeGreaterThan(1);
    });
  });

  it("finds the overload under a wrapping error", async () => {
    const wrapped = new Error("fold failed", {
      cause: clickHouseError("241", "MEMORY_LIMIT_EXCEEDED"),
    });

    const error = await failed(wrapped);

    expect(error).toMatchObject({ cause: wrapped });
    expectMemoryOverloadWait(error);
  });

  describe("when one statement outgrows its own memory limit", () => {
    const overQueryLimit = clickHouseError(
      "241",
      "Query memory limit exceeded: would use 3.50 GiB (attempt to allocate chunk of 9.00 MiB), maximum: 3.50 GiB",
    );

    /** @scenario "A statement over its own memory limit splits the batch" */
    it("names no retry delay, so the queue splits the batch", async () => {
      const error = await failed(overQueryLimit);

      expect(error).toBeInstanceOf(GroupQueueError);
      expect(error).toMatchObject({ retryable: true, retryAfterMs: undefined });
      expect(error).toMatchObject({ cause: overQueryLimit });
    });

    it("recognises the older wording under a wrapping error", async () => {
      const wrapped = new Error("fold failed", {
        cause: clickHouseError("241", "Memory limit (for query) exceeded: would use 9.3 GiB"),
      });

      const error = await failed(wrapped);

      expect(error).toMatchObject({ retryAfterMs: undefined, cause: wrapped });
    });

    /** @scenario "A statement over its own memory limit splits the batch" */
    it("finds it among a handled refusal's reasons, as the resilient client raises it", async () => {
      const handled = new ShedStatement({
        reasons: [clickHouseError("241", "Memory limit (for query) exceeded: would use 9.3 GiB")],
      });

      const error = await failed(handled);

      expect(error).toMatchObject({ retryable: true, retryAfterMs: undefined, cause: handled });
    });
  });

  describe("when the client sheds an insert before it reaches the server", () => {
    it("names a retry delay, so the batch is retried whole and its writes are not lost", async () => {
      const shed = new ShedStatement({ reasons: [new Error("statement queue full")] });

      const error = await failed(shed);

      expect(error).toMatchObject({ retryable: true, cause: shed });
      expectNoSlotWait(error);
    });
  });

  describe("when a single job fails on an overloaded server", () => {
    /** @scenario "A single job on an overloaded server takes the overload retry budget" */
    it("names a retry delay, so the job takes the overload retry budget", async () => {
      const cause = clickHouseError("202", "Too many simultaneous queries");

      const error = await backOffWhenOverloaded({
        queueName: "{event-sourcing/jobs}",
        unit: "job",
        run: () => Promise.reject(cause),
      }).catch((caught: unknown) => caught);

      expect(error).toMatchObject({ retryable: true, operation: "process" });
      expectNoSlotWait(error);
    });
  });

  describe("when a write is held while its organization moves between servers", () => {
    /** @scenario "A job that writes for a held organization goes back to the queue" */
    it("names a planned wait of a second or two, so the job spends no attempt", async () => {
      const held = new ClickHouseWritesHeldError("org_1");

      const error = await failed(new Error("the fold store refused", { cause: held }));

      expect(error).toMatchObject({ retryable: true, waiting: true });
      expect(retryAfterMsOf(error)).toBeGreaterThanOrEqual(1_000);
      expect(retryAfterMsOf(error)).toBeLessThan(2_000);
    });
  });

  describe("when a job waits for a delete the server still runs", () => {
    /** @scenario A queued job whose delete still runs waits without spending an attempt */
    it("names a planned wait with the delay the delete asked for", async () => {
      const running = new ClickHouseMutationRunningError({
        tables: ["event_log"],
        runningForMs: 60_000,
      });

      const error = await failed(new Error("the erasure stopped", { cause: running }));

      expect(error).toMatchObject({ retryable: true, waiting: true });
      expect(retryAfterMsOf(error)).toBe(running.retryAfterMs);
    });
  });

  it("leaves a failure a smaller batch may fix unchanged, so it still splits", async () => {
    const failure = new Error("payload rejected by the fold");

    const error = await failed(failure);

    expect(error).toBe(failure);
  });
});
