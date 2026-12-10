/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import {
  JUDGE_TRACE_PIN_ACK_MESSAGE,
  JUDGE_TRACE_PIN_MESSAGE,
  JUDGE_TRACE_READ_MESSAGE,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import { describe, expect, it, vi } from "vitest";

import { getJudgeTraceReply } from "../judge-trace-handoff.channels.ts";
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

describe("getJudgeTraceReply", () => {
  describe("given a pin message", () => {
    it("answers a pin-ack carrying the session's outcome", async () => {
      const run = runSession();
      const onError = vi.fn();

      const result = await getJudgeTraceReply({ message: PIN, run, onError });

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

      const result = await getJudgeTraceReply({ message: PIN, run, onError });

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

      const result = await getJudgeTraceReply({ message: READ, run, onError });

      expect(result).toEqual({
        kind: "reply",
        reply: { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId: "r-2", status: 503 },
      });
      expect(onError).toHaveBeenCalledWith(failure);
    });
  });

  describe("given a message that is not a judge trace request", () => {
    it.each([
      { name: "a voice nonce message", message: { type: "voice-nonce:register", nonce: "n" } },
      { name: "a pin for an invalid trace id", message: { ...PIN, traceId: "not-a-trace" } },
      { name: "a non-object", message: "judge-trace:pin" },
    ])("ignores $name without touching the session", async ({ message }) => {
      const run = runSession();

      const result = await getJudgeTraceReply({ message, run, onError: vi.fn() });

      expect(result).toEqual({ kind: "ignored" });
      expect(run.pin).not.toHaveBeenCalled();
      expect(run.read).not.toHaveBeenCalled();
    });
  });
});
