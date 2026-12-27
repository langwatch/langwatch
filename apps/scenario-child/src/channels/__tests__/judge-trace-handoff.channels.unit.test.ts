/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import { EventEmitter } from "node:events";

import {
  JUDGE_TRACE_PIN_ACK_MESSAGE,
  JUDGE_TRACE_READ_RESULT_MESSAGE,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import { describe, expect, it } from "vitest";

import { JudgeTraceHandoffChannel } from "../judge-trace-handoff.channels.ts";

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

type Answer = (message: { requestId: string }) => unknown[];

/** The child's `process`: records each sent message, and emits the worker's answers to it. */
class FakeWorkerProcess extends EventEmitter {
  readonly sent: { requestId: string }[] = [];

  constructor(
    private readonly answer: Answer = () => [],
    private readonly sendError: Error | null = null,
  ) {
    super();
  }

  send(message: unknown, callback?: (error: Error | null) => void): boolean {
    const request = message as { requestId: string };
    this.sent.push(request);
    queueMicrotask(() => {
      callback?.(this.sendError);
      for (const reply of this.answer(request)) this.emit("message", reply);
    });
    return true;
  }
}

function channel(proc: FakeWorkerProcess, timeoutMs = 1_000) {
  return JudgeTraceHandoffChannel.create({ proc, timeoutMs });
}

const pinAck = (requestId: string, ok: boolean, error?: string) => ({
  type: JUDGE_TRACE_PIN_ACK_MESSAGE,
  requestId,
  ok,
  ...(error ? { error } : {}),
});

describe("JudgeTraceHandoffChannel", () => {
  describe("when the worker accepts the pin", () => {
    it("answers ok and stops listening", async () => {
      const proc = new FakeWorkerProcess(({ requestId }) => [pinAck(requestId, true)]);

      await expect(channel(proc).pin(RUN_TRACE)).resolves.toEqual({ ok: true });
      expect(proc.listenerCount("message")).toBe(0);
    });
  });

  describe("when the worker refuses the pin", () => {
    it("answers the refusal with the worker's reason", async () => {
      const proc = new FakeWorkerProcess(({ requestId }) => [
        pinAck(requestId, false, "already holds spans"),
      ]);

      await expect(channel(proc).pin(RUN_TRACE)).resolves.toEqual({
        ok: false,
        error: "already holds spans",
      });
    });
  });

  describe("when a reply for another request arrives first", () => {
    it("ignores it and answers with its own reply", async () => {
      const proc = new FakeWorkerProcess(({ requestId }) => [
        { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId: "someone-else", status: 403 },
        { type: JUDGE_TRACE_READ_RESULT_MESSAGE, requestId, status: 200, spans: [] },
      ]);

      await expect(channel(proc).read({ traceId: RUN_TRACE, signal: undefined })).resolves.toEqual({
        status: 200,
        spans: [],
      });
    });
  });

  describe("when the worker never answers", () => {
    it("refuses the pin and answers a read 504 once the timeout passes", async () => {
      const proc = new FakeWorkerProcess();
      const handoff = channel(proc, 10);

      await expect(handoff.pin(RUN_TRACE)).resolves.toEqual({
        ok: false,
        error: "the worker did not answer",
      });
      await expect(handoff.read({ traceId: RUN_TRACE, signal: undefined })).resolves.toEqual({
        status: 504,
      });
      expect(proc.listenerCount("message")).toBe(0);
    });
  });

  describe("when the judge's fetch is aborted", () => {
    it("rejects with the abort reason before sending anything", async () => {
      const proc = new FakeWorkerProcess();
      const controller = new AbortController();
      const reason = new Error("aborted before");
      controller.abort(reason);

      await expect(
        channel(proc).read({ traceId: RUN_TRACE, signal: controller.signal }),
      ).rejects.toBe(reason);
      expect(proc.sent).toHaveLength(0);
    });

    it("rejects with the abort reason while the read is waiting", async () => {
      const proc = new FakeWorkerProcess();
      const controller = new AbortController();
      const reason = new Error("aborted during");

      const read = channel(proc).read({ traceId: RUN_TRACE, signal: controller.signal });
      controller.abort(reason);

      await expect(read).rejects.toBe(reason);
      expect(proc.listenerCount("message")).toBe(0);
    });
  });

  describe("when sending to the worker fails", () => {
    it("refuses the pin with the send error and answers a read 504", async () => {
      const cause = new Error("channel closed");
      const proc = new FakeWorkerProcess(() => [], cause);
      const handoff = channel(proc);

      await expect(handoff.pin(RUN_TRACE)).resolves.toEqual({
        ok: false,
        error: "the message could not be sent to the worker",
        cause,
      });
      await expect(handoff.read({ traceId: RUN_TRACE, signal: undefined })).resolves.toEqual({
        status: 504,
      });
    });
  });
});
