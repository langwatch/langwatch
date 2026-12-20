import { afterEach, describe, expect, it, vi } from "vitest";

import { NoOpLogger } from "@/logger";

import { EVALUATE_ACCEPT, settledEvaluateResponse } from "../evaluate-stream";
import { EvaluationsFacade } from "../evaluations.facade";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

vi.mock("@/observability-sdk/span/implementation", () => ({
  createLangWatchSpan: vi.fn(() => ({
    setType: vi.fn().mockReturnThis(),
    setInput: vi.fn().mockReturnThis(),
    setOutput: vi.fn().mockReturnThis(),
  })),
}));

function streamed(status: number, body: unknown): Response {
  const data = JSON.stringify({ status, body });
  return new Response(`: keep-alive\n\n: keep-alive\n\nevent: result\ndata: ${data}\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

const facade = () =>
  new EvaluationsFacade({
    endpoint: "https://api.langwatch.test",
    apiKey: "test-key",
    logger: new NoOpLogger(),
  });

afterEach(() => {
  mockFetch.mockReset();
});

describe("evaluate() over the event stream", () => {
  it("asks for the event stream and reads the result event", async () => {
    mockFetch.mockResolvedValueOnce(streamed(200, { status: "processed", passed: true, score: 1 }));

    const result = await facade().evaluate("langevals/llm_boolean", {
      data: { input: "q", output: "a" },
    });

    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("accept")).toBe(EVALUATE_ACCEPT);
    expect(result).toMatchObject({ status: "processed", passed: true, score: 1 });
  });

  it("reads a plain JSON answer from a server that predates the stream", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "skipped", details: "nothing to judge" }), {
        headers: { "content-type": "application/json" },
      }),
    );

    const result = await facade().evaluate("langevals/llm_boolean", {
      data: { input: "q", output: "a" },
    });

    expect(result.status).toBe("skipped");
  });

  it("surfaces a refusal inside the stream by its own status", async () => {
    mockFetch.mockResolvedValueOnce(streamed(400, { error: "Invalid settings" }));

    await expect(
      facade().evaluate("langevals/llm_boolean", { data: { input: "q", output: "a" } }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe("settledEvaluateResponse()", () => {
  it("reads a stream that closes without a result as a retryable 502", async () => {
    const settled = await settledEvaluateResponse(
      new Response(": keep-alive\n\n", { headers: { "content-type": "text/event-stream" } }),
    );

    expect(settled.status).toBe(502);
    await expect(settled.json()).resolves.toMatchObject({ retryable: true });
  });

  it("reads a result cut mid-JSON as a retryable 502", async () => {
    const settled = await settledEvaluateResponse(
      new Response('event: result\ndata: {"status":200,"body":', {
        headers: { "content-type": "text/event-stream" },
      }),
    );

    expect(settled.status).toBe(502);
  });
});
