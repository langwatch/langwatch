/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
import { describe, expect, it } from "vitest";

import type { TestCallCost } from "../../../../rules/online-evaluation-test-spending.rules.ts";
import { OnlineEvaluationSpendingGate } from "../online-evaluation-spending-gate.service.ts";

const usd = (amount: number): TestCallCost => ({ kind: "known", usd: amount });
const UNKNOWN: TestCallCost = { kind: "unknown" };
const FAILED: TestCallCost = { kind: "failed" };

/** Calls that end when told to, run through one gate. */
function calls(gate: OnlineEvaluationSpendingGate) {
  const running: ((cost: TestCallCost) => void)[] = [];
  const start = (deadline?: AbortSignal) =>
    gate.run<TestCallCost | string>({
      call: () => new Promise<TestCallCost>((resolve) => running.push(resolve)),
      costOf: (cost) => cost as TestCallCost,
      refused: (reason) => reason,
      deadline,
    });
  const settled = async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  };
  return { running, start, settled };
}

describe("OnlineEvaluationSpendingGate", () => {
  /** @scenario "The first call runs alone when nothing prices it" */
  it("holds the others until the first call shows a price", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 1,
      costPerCallUsd: null,
    });
    const { running, start, settled } = calls(gate);

    void [start(), start(), start(), start()];
    await settled();
    expect(running).toHaveLength(1);

    running[0]?.(usd(0.1));
    await settled();
    expect(running).toHaveLength(4);
  });

  it("starts the others once the first call's cost turns out unreadable", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 0.01,
      costPerCallUsd: null,
    });
    const { running, start, settled } = calls(gate);

    void [start(), start(), start()];
    await settled();
    running[0]?.(UNKNOWN);
    await settled();

    expect(running).toHaveLength(3);
    expect(gate.totals()).toMatchObject({ totalCostUsd: null, unknownCostCalls: 1 });
  });

  /** @scenario "A failed call opens the way for one other, not for all" */
  it("starts one other call after a failure, and the rest once a price is seen", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 0.01,
      costPerCallUsd: null,
    });
    const { running, start, settled } = calls(gate);

    const all = [start(), start(), start(), start()];
    await settled();
    running[0]?.(FAILED);
    await settled();
    expect(running).toHaveLength(2);

    running[1]?.(usd(0.02));
    await expect(Promise.all(all)).resolves.toEqual([FAILED, usd(0.02), "limit", "limit"]);
    expect(gate.totals()).toMatchObject({ judgeCalls: 2, unknownCostCalls: 1 });
  });

  it("starts them all after a failure of a judge whose cost cannot be read", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: false,
      limitUsd: 0.01,
      costPerCallUsd: null,
    });
    const { running, start, settled } = calls(gate);

    void [start(), start(), start()];
    await settled();
    running[0]?.(FAILED);
    await settled();

    expect(running).toHaveLength(3);
  });

  it("counts a running call at the highest price seen", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 0.5,
      costPerCallUsd: 0.1,
    });
    const { running, start, settled } = calls(gate);

    const first = start();
    await settled();
    running[0]?.(usd(0.3));
    await first;

    await expect(start()).resolves.toBe("limit");
    expect(gate.totals()).toMatchObject({ totalCostUsd: 0.3, stoppedAtLimit: true });
  });

  it("counts a priced judge's failed call against the limit, not in the total", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 0.2,
      costPerCallUsd: 0.1,
    });
    const { running, start, settled } = calls(gate);

    const both = [start(), start()];
    await settled();
    running[0]?.(FAILED);
    running[1]?.(usd(0.1));
    await Promise.all(both);

    await expect(start()).resolves.toBe("limit");
    expect(gate.totals()).toMatchObject({ totalCostUsd: 0.1, unknownCostCalls: 1 });
  });

  it("ends a wait at the deadline and says a call is still running", async () => {
    const deadline = new AbortController();
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 1,
      costPerCallUsd: null,
    });
    const { start, settled } = calls(gate);

    void start();
    const waiting = start(deadline.signal);
    await settled();
    deadline.abort();

    await expect(waiting).resolves.toBe("out_of_time");
    expect(gate.totals()).toMatchObject({ judgeCalls: 1, hasLateCosts: true });
  });

  it("starts nothing once the caller hung up", async () => {
    const closed = new AbortController();
    const gate = OnlineEvaluationSpendingGate.create({
      limitUsd: 1,
      costPerCallUsd: null,
      isCostReadable: true,
      closed: closed.signal,
    });
    const { running, start, settled } = calls(gate);

    void start();
    const waiting = start();
    await settled();
    closed.abort();

    await expect(waiting).resolves.toBe("closed");
    expect(running).toHaveLength(1);
  });

  it("passes a call's failure on and counts its cost as unknown", async () => {
    const gate = OnlineEvaluationSpendingGate.create({
      isCostReadable: true,
      limitUsd: 1,
      costPerCallUsd: null,
    });

    const failure = new Error("no answer");
    const failed = gate.run<string>({
      call: () => Promise.reject(failure),
      costOf: () => UNKNOWN,
      refused: (reason) => reason,
    });

    await expect(failed).rejects.toBe(failure);
    expect(gate.totals()).toMatchObject({ unknownCostCalls: 1, hasLateCosts: false });
  });
});
