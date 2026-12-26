import { describe, expect, it } from "vitest";

import { HttpWorkflowNlpRuntimeAdapter } from "../http.workflow-nlp-runtime.channel.ts";

/**
 * Unit tests for the W3C traceparent header formatting in nlpgoFetch. Why this matters: the NLP
 * runtime adapter is the dispatch boundary between TS (eval-execution.service) and the nlpgo
 * subprocess.
 */
describe("formatTraceparent", () => {
  /** @scenario formatTraceparent builds a valid W3C traceparent header */
  it("formats a valid W3C traceparent header", () => {
    const header = HttpWorkflowNlpRuntimeAdapter.formatTraceparent({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      parentSpanId: "b7ad6b7169203331",
    });
    expect(header).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  });

  it("lowercases hex input so producers can pass either case", () => {
    const header = HttpWorkflowNlpRuntimeAdapter.formatTraceparent({
      traceId: "0AF7651916CD43DD8448EB211C80319C",
      parentSpanId: "B7AD6B7169203331",
    });
    expect(header).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  });

  /** @scenario formatTraceparent rejects malformed traceId */
  it("rejects a traceId that is not 32 hex chars (loud failure beats silent broken header)", () => {
    expect(() =>
      HttpWorkflowNlpRuntimeAdapter.formatTraceparent({
        traceId: "trace_legacy_format",
        parentSpanId: "b7ad6b7169203331",
      }),
    ).toThrow(/invalid traceId/);
  });

  /** @scenario formatTraceparent rejects malformed parentSpanId */
  it("rejects a parentSpanId that is not 16 hex chars", () => {
    expect(() =>
      HttpWorkflowNlpRuntimeAdapter.formatTraceparent({
        traceId: "0af7651916cd43dd8448eb211c80319c",
        parentSpanId: "not-16-hex",
      }),
    ).toThrow(/invalid parentSpanId/);
  });

  it("rejects non-hex characters disguised as right length", () => {
    expect(() =>
      HttpWorkflowNlpRuntimeAdapter.formatTraceparent({
        traceId: "ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ",
        parentSpanId: "b7ad6b7169203331",
      }),
    ).toThrow(/invalid traceId/);
  });
});

describe("a call that names no time of its own", () => {
  const call = {
    projectId: "project_1",
    body: { type: "is_alive", payload: {} },
    origin: "workflow",
  } as const;

  /** @scenario "A workflow run names how long its engine call can take" */
  it("names the 300 seconds a call to the shared service can take", async () => {
    const sent: Headers[] = [];
    const runtime = HttpWorkflowNlpRuntimeAdapter.create({
      serviceUrl: "http://nlpgo.test",
      fetch: async (_url, init) => {
        sent.push(new Headers(init?.headers));
        return new Response("{}");
      },
    });

    await runtime.dispatch(call);
    await runtime.dispatch({ ...call, timeoutMs: 12_000 });

    expect(sent.map((headers) => headers.get("X-LangWatch-Timeout-Ms"))).toEqual([
      "300000",
      "12000",
    ]);
  });

  /** @scenario "A queued online evaluation says that nobody waits for it" */
  it("names a background run, and leaves the header out of any other", async () => {
    const sent: Headers[] = [];
    const runtime = HttpWorkflowNlpRuntimeAdapter.create({
      serviceUrl: "http://nlpgo.test",
      fetch: async (_url, init) => {
        sent.push(new Headers(init?.headers));
        return new Response("{}");
      },
    });

    await runtime.dispatch({ ...call, isBackground: true });
    await runtime.dispatch(call);

    expect(sent.map((headers) => headers.get("X-LangWatch-Run-Priority"))).toEqual([
      "background",
      null,
    ]);
  });

  /** @scenario "A workflow run names how long its engine call can take" */
  it("names the 900 seconds a project's own function can take", async () => {
    const payloads: string[] = [];
    const runtime = HttpWorkflowNlpRuntimeAdapter.onProjectFunctions({
      functions: { arnFor: async () => "arn:aws:lambda:eu-central-1:1:function:nlpgo" },
      lambda: {
        invoke: async ({ payload }) => {
          payloads.push(payload);
          return { statusCode: 200, payload: "{}" };
        },
      },
    });

    await runtime.dispatch(call);

    expect(JSON.parse(payloads[0] ?? "").headers).toMatchObject({
      "X-LangWatch-Timeout-Ms": "900000",
    });
  });
});
