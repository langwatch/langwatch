/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import {
  JUDGE_TRACE_PIN_ACK_MESSAGE,
  JUDGE_TRACE_PIN_MESSAGE,
  JUDGE_TRACE_READ_MESSAGE,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
  JUDGE_TRACE_READ_WINDOW_MS,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import { describe, expect, it, vi } from "vitest";

import { getJudgeTraceReply, JudgeTraceReadBudget } from "../judge-trace-handoff.channels.ts";
import type { ScenarioChildJudgeTraceRun } from "../scenario-child.channel.ts";

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const PIN = { type: JUDGE_TRACE_PIN_MESSAGE, requestId: "r-1", traceId: RUN_TRACE };
const READ = { type: JUDGE_TRACE_READ_MESSAGE, requestId: "r-2", traceId: RUN_TRACE };

function runSession(overrides: Partial<ScenarioChildJudgeTraceRun> = {}) {
  return {
    pin: vi.fn(async () => ({ ok: true })),
    read: vi.fn(async () => ({ status: 200, spans: [] })),
    ...overrides,
  };
}

const budget = () => JudgeTraceReadBudget.create();

describe("getJudgeTraceReply", () => {
  describe("given a pin message", () => {
    it("answers a pin-ack carrying the session's outcome", async () => {
      const run = runSession();
      const onError = vi.fn();

      const result = await getJudgeTraceReply({ message: PIN, run, budget: budget(), onError });

      expect(result).toEqual({
        kind: "reply",
        reply: { type: JUDGE_TRACE_PIN_ACK_MESSAGE, requestId: "r-1", ok: true },
      });
      expect(run.pin).toHaveBeenCalledWith(RUN_TRACE);
      expect(onError).not.toHaveBeenCalled();
    });

    it("answers ok: false and reports the error when the pin throws", async () => {
      const failure = new Error("store down");
      const run = runSession({ pin: vi.fn(async () => Promise.reject(failure)) });
      const onError = vi.fn();

      const result = await getJudgeTraceReply({ message: PIN, run, budget: budget(), onError });

      expect(result).toEqual({
        kind: "reply",
        reply: {
          type: JUDGE_TRACE_PIN_ACK_MESSAGE,
          requestId: "r-1",
          ok: false,
          error: "the trace pin could not be checked",
        },
      });
      expect(onError).toHaveBeenCalledWith(failure);
    });
  });

  describe("given a read message", () => {
    it("answers 503 and reports the error when the read throws", async () => {
      const failure = new Error("store down");
      const run = runSession({ read: vi.fn(async () => Promise.reject(failure)) });
      const onError = vi.fn();

      const result = await getJudgeTraceReply({ message: READ, run, budget: budget(), onError });

      expect(result).toEqual({
        kind: "reply",
        reply: { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId: "r-2", status: 503 },
      });
      expect(onError).toHaveBeenCalledWith(failure);
    });
  });

  describe("given reads past the child's read budget", () => {
    const TOO_MANY = { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId: "r-2", status: 429 };
    const reply = (run: ScenarioChildJudgeTraceRun, shared: JudgeTraceReadBudget) =>
      getJudgeTraceReply({ message: READ, run, budget: shared, onError: vi.fn() });

    /** @scenario "A child past its read budget is answered 429" */
    it("answers 429 while the in-flight limit is taken, then reads once one ends", async () => {
      let release: () => void = () => {};
      const held = new Promise<{ status: number }>((resolve) => {
        release = () => resolve({ status: 200 });
      });
      const run = runSession({ read: vi.fn(() => held) });
      const shared = JudgeTraceReadBudget.create({
        inFlight: 1,
        perWindow: 10,
        windowMs: 60_000,
      });

      const first = reply(run, shared);
      await expect(reply(run, shared)).resolves.toEqual({ kind: "reply", reply: TOO_MANY });
      release();
      await first;

      await expect(reply(run, shared)).resolves.toMatchObject({ reply: { status: 200 } });
      expect(run.read).toHaveBeenCalledTimes(2);
    });

    /** @scenario "A child past its read budget is answered 429" */
    it("answers 429 once the window's reads are spent, then reads in the next", async () => {
      const run = runSession();
      let now = 0;
      const shared = JudgeTraceReadBudget.create(
        { inFlight: 2, perWindow: 2, windowMs: 60_000 },
        () => now,
      );

      await reply(run, shared);
      await reply(run, shared);

      await expect(reply(run, shared)).resolves.toEqual({ kind: "reply", reply: TOO_MANY });
      expect(run.read).toHaveBeenCalledTimes(2);

      now = 60_000;
      await expect(reply(run, shared)).resolves.toMatchObject({ reply: { status: 200 } });
      expect(run.read).toHaveBeenCalledTimes(3);
    });

    it("lets a run with many verdicts poll once a second for the longest wait each", async () => {
      const run = runSession();
      let now = 0;
      const shared = JudgeTraceReadBudget.create(undefined, () => now);
      const verdicts = 3;
      const pollsPerVerdict = JUDGE_TRACE_READ_WINDOW_MS / 1_000;

      for (let poll = 0; poll < verdicts * pollsPerVerdict; poll++) {
        await expect(reply(run, shared)).resolves.toMatchObject({ reply: { status: 200 } });
        now += 1_000;
      }
    });

    it("still frees the slot when a read throws", async () => {
      const run = runSession({ read: vi.fn(async () => Promise.reject(new Error("down"))) });
      const shared = JudgeTraceReadBudget.create({
        inFlight: 1,
        perWindow: 10,
        windowMs: 60_000,
      });

      await reply(run, shared);

      await expect(reply(run, shared)).resolves.toMatchObject({ reply: { status: 503 } });
    });
  });

  describe("given a message that is not a judge trace request", () => {
    it.each([
      { name: "a voice nonce message", message: { type: "voice-nonce:register", nonce: "n" } },
      { name: "a pin for an invalid trace id", message: { ...PIN, traceId: "not-a-trace" } },
      { name: "a non-object", message: "judge-trace:pin" },
    ])("ignores $name without touching the session", async ({ message }) => {
      const run = runSession();

      const result = await getJudgeTraceReply({
        message,
        run,
        budget: budget(),
        onError: vi.fn(),
      });

      expect(result).toEqual({ kind: "ignored" });
      expect(run.pin).not.toHaveBeenCalled();
      expect(run.read).not.toHaveBeenCalled();
    });
  });
});
