import { explainAnyError } from "@langwatch/handled-error/presentation";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
/**
 * @vitest-environment jsdom
 */
import { fetchEventSource } from "@microsoft/fetch-event-source";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeError } from "../errors.ts";
import { FetchSSERefusedError, fetchSSE } from "../query/fetch-sse.ts";

type Event = { type: string };

function streamResponse(chunks: string[], input: { close?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (input.close !== false) controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function stubFetch(response: () => Response) {
  const calls: RequestInit[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    calls.push(init);
    return response();
  });
  return calls;
}

function sse(events: Event[]): string[] {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchSSE", () => {
  describe("when the stream sends events and closes", () => {
    it("hands every event over and resolves", async () => {
      const calls = stubFetch(() => streamResponse(sse([{ type: "a" }, { type: "b" }])));
      const events: Event[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: { run: 1 },
        headers: { "X-Test": "1" },
        onEvent: (event) => events.push(event),
      });

      expect(events).toEqual([{ type: "a" }, { type: "b" }]);
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.body).toBe(JSON.stringify({ run: 1 }));
    });
  });

  describe("when the server writes a keep-alive comment between events", () => {
    it("hands over only the events and reports no error", async () => {
      const [first, second] = sse([{ type: "a" }, { type: "b" }]);
      stubFetch(() => streamResponse([first!, ": ping\n\n", ": ping\n\n", second!]));
      const events: Event[] = [];
      const errors: Error[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: (event) => events.push(event),
        onError: (error) => errors.push(error),
      });

      expect(errors).toEqual([]);
      expect(events).toEqual([{ type: "a" }, { type: "b" }]);
    });
  });

  describe("when the server writes the keep-alive as a lone comment line", () => {
    it("dispatches no message for it, so an older parser never reads an empty event", async () => {
      const [first, second] = sse([{ type: "a" }, { type: "b" }]);
      stubFetch(() => streamResponse([first!, ": ping\n", ": ping\n", second!]));
      const dispatched: string[] = [];

      await fetchEventSource("/sse", {
        onmessage: (message) => dispatched.push(message.data),
        onerror: (error) => {
          throw error;
        },
      });

      expect(dispatched).toEqual([JSON.stringify({ type: "a" }), JSON.stringify({ type: "b" })]);
    });
  });

  describe("when the connection drops mid-stream", () => {
    it("reports the failure once and never sends the request again", async () => {
      const streamRequests: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        // Count only the stream's own requests: other code in the page may fetch too.
        if (url === "/sse") streamRequests.push(url);
        const [first] = sse([{ type: "a" }]);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(first!));
            controller.error(new TypeError("network error"));
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      });
      const errors: Error[] = [];
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: () => undefined,
        onError: (error) => errors.push(error),
      });
      // fetch-event-source schedules a retry one second after an error it was not told to stop on.
      await vi.advanceTimersByTimeAsync(5_000);

      expect(errors.map((error) => error.message)).toEqual(["network error"]);
      expect(streamRequests).toHaveLength(1);
    });
  });

  describe("when an event says to stop", () => {
    it("resolves without waiting for the stream to close", async () => {
      stubFetch(() => streamResponse(sse([{ type: "a" }, { type: "done" }]), { close: false }));
      const events: Event[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: (event) => events.push(event),
        shouldStopProcessing: (event) => event.type === "done",
      });

      expect(events).toEqual([{ type: "a" }, { type: "done" }]);
    });
  });

  describe("when the server refuses the request", () => {
    it("reports the refusal's error text to onError and resolves", async () => {
      stubFetch(() => Response.json({ error: "Not allowed" }, { status: 403 }));
      const errors: string[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: () => undefined,
        onError: (error) => errors.push(error.message),
      });

      expect(errors).toEqual(["Not allowed"]);
    });

    it("keeps a coded refusal readable as the handled error it is", async () => {
      stubFetch(() =>
        Response.json(
          {
            type: "bad_request",
            code: "model_restricted_for_execution",
            message: "restricted",
            retryable: false,
            meta: { model: "openai_codex/gpt-5.6-terra" },
          },
          { status: 400 },
        ),
      );

      const refusal = await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: () => undefined,
      }).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(FetchSSERefusedError);
      expect(readHandledError(refusal)).toMatchObject({
        code: "model_restricted_for_execution",
        httpStatus: 400,
        meta: { model: "openai_codex/gpt-5.6-terra" },
      });
      expect(explainAnyError(refusal).title).toBe("This model can't run here");
      // What the experiments run shows for a refused run.
      expect(describeError({ error: refusal, fallbackTitle: "Couldn't run" })).toMatch(
        /^This model can't run here\. /,
      );
    });

    it("rejects with a server error when no onError is given", async () => {
      stubFetch(() => new Response("oops", { status: 500, statusText: "Internal Server Error" }));

      await expect(
        fetchSSE<Event>({ endpoint: "/sse", payload: {}, onEvent: () => undefined }),
      ).rejects.toMatchObject({ message: "Server error: 500 Internal Server Error" });
    });
  });

  describe("when the stream goes quiet", () => {
    it("fails with a timeout after the wait for the next event", async () => {
      stubFetch(() => streamResponse([], { close: false }));
      const errors: Error[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        timeout: 20,
        onEvent: () => undefined,
        onError: (error) => errors.push(error),
      });

      expect(errors.map((error) => error.message)).toEqual([
        "Connection timed out with timeout 20ms waiting for the next event",
      ]);
    });
  });

  describe("when the server never answers a request that limits the wait", () => {
    it("fails with a timeout and aborts the request", async () => {
      const signals: (AbortSignal | null | undefined)[] = [];
      vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
        signals.push(init.signal);
        return new Promise<Response>(() => undefined);
      });
      const errors: Error[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        answerTimeout: 20,
        onEvent: () => undefined,
        onError: (error) => errors.push(error),
      });

      expect(errors.map((error) => error.name)).toEqual(["Timeout"]);
      expect(signals[0]?.aborted).toBe(true);
    });
  });

  describe("when the caller's signal is already aborted", () => {
    it("resolves without opening a request", async () => {
      const calls = stubFetch(() => streamResponse([]));
      const controller = new AbortController();
      controller.abort();

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: () => undefined,
        signal: controller.signal,
      });

      expect(calls).toHaveLength(0);
    });
  });

  describe("when the caller aborts mid-stream", () => {
    it("resolves", async () => {
      stubFetch(() => streamResponse(sse([{ type: "a" }]), { close: false }));
      const controller = new AbortController();
      const events: Event[] = [];

      await fetchSSE<Event>({
        endpoint: "/sse",
        payload: {},
        onEvent: (event) => {
          events.push(event);
          controller.abort();
        },
        signal: controller.signal,
      });

      expect(events).toEqual([{ type: "a" }]);
    });
  });
});
