import { UI_READ_TIMEOUT_MS } from "@langwatch/browser-host/read-timeout";
import { describe, expect, it, vi } from "vitest";

import {
  createUiFeatureApiClient,
  UI_BACKGROUND_READ_HEADER,
  type UiFeatureApiClientOptions,
} from "../wire/transport.ts";

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) return "";
  return input instanceof Request ? input.url : input.toString();
}

type Call = { url: string; method: string };

function transportOver(
  bodies: unknown[],
  options: Omit<UiFeatureApiClientOptions, "fetch"> = {},
): {
  client: ReturnType<typeof createUiFeatureApiClient>;
  calls: Call[];
} {
  const calls: Call[] = [];
  const queue = [...bodies];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: requestUrl(input), method: init?.method ?? "GET" });
    const body = queue.shift();
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;

  return { client: createUiFeatureApiClient({ fetch, ...options }), calls };
}

/** One tRPC result, in the shape JSON transport sends back. */
function resultOf(data: unknown): unknown {
  return { result: { data: data } };
}

describe("given the browser transport a feature package's hooks run on", () => {
  describe("when a feature queries a procedure", () => {
    it("sends it to the same-origin platform API and decodes the answer", async () => {
      const { client, calls } = transportOver([resultOf({ id: "prompt_1" })]);

      const output = await client.query("prompts.getById", { id: "prompt_1" });

      expect(output).toEqual({ id: "prompt_1" });
      expect(calls[0]?.url.startsWith("/api/trpc/prompts.getById")).toBe(true);
    });

    it("sends each call as its own request, with no batch parameter", async () => {
      const { client, calls } = transportOver([resultOf("a"), resultOf("b")]);

      const outputs = await Promise.all([
        client.query("prompts.getById", { id: "a" }),
        client.query("prompts.getAll", { projectId: "p" }),
      ]);

      expect(outputs).toEqual(["a", "b"]);
      expect(calls).toHaveLength(2);
      expect(calls.some((call) => call.url.includes("batch="))).toBe(false);
    });
  });

  describe("when one of two calls in the same tick fails", () => {
    /** @scenario "One failing call does not fail another" */
    it("resolves the other with its own data", async () => {
      const fetch = (async (input: RequestInfo | URL) => {
        const failing = requestUrl(input).includes("prompts.getById");
        const body = failing
          ? { error: { message: "internal", code: -32603, data: { httpStatus: 500 } } }
          : resultOf("ok");
        return new Response(JSON.stringify(body), {
          status: failing ? 500 : 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof globalThis.fetch;
      const client = createUiFeatureApiClient({ fetch });
      const outcomes = await Promise.allSettled([
        client.query("prompts.getById", { id: "a" }),
        client.query("prompts.getAll", { projectId: "p" }),
      ]);
      expect(outcomes[0]?.status).toBe("rejected");
      expect(outcomes[1]).toEqual({ status: "fulfilled", value: "ok" });
    });
  });

  describe("when a feature mutates", () => {
    it("posts to the same endpoint", async () => {
      const { client, calls } = transportOver([resultOf({ id: "prompt_2" })]);

      await client.mutation("prompts.create", { name: "New" });

      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.url.startsWith("/api/trpc/prompts.create")).toBe(true);
    });
  });

  describe("when the platform API answers with an error", () => {
    it("surfaces it to the caller rather than resolving with nothing", async () => {
      const { client } = transportOver([
        { error: { message: "not_found", code: -32004, data: {} } },
      ]);

      await expect(client.query("prompts.getById", { id: "missing" })).rejects.toThrow("not_found");
    });
  });
});

describe("when a feature sends an answer on its way out of the document", () => {
  /** @scenario "A write sent as the document goes away still lands" */
  it("keeps the request alive past navigation and sends the other call on its own", async () => {
    const inits: RequestInit[] = [];
    const urls: string[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(input instanceof Request ? input.url : input.toString());
      inits.push(init ?? {});
      const answer = inits.length === 1 ? "kept" : "other";
      return new Response(JSON.stringify(resultOf(answer)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;
    const client = createUiFeatureApiClient({ fetch });
    const outputs = await Promise.all([
      client.mutation("onboarding.dismiss", { id: "n" }, { context: { keepalive: true } }),
      client.query("prompts.getAll", { projectId: "p" }),
    ]);
    expect(outputs).toEqual(["kept", "other"]);
    expect(inits[0]?.keepalive).toBe(true);
    expect(urls[0]).not.toContain("batch=1");
    expect(inits[1]?.keepalive).toBeUndefined();
  });
});

describe("when a feature polls a read in the background", () => {
  /** @scenario "A polling read is marked as one" */
  it("marks only the polling read with the background-read header", async () => {
    const headers: Headers[] = [];
    const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      headers.push(new Headers(init?.headers));
      return new Response(JSON.stringify(resultOf("ok")), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;
    const client = createUiFeatureApiClient({ fetch });

    await client.query("analytics.getTimeseries", {}, { context: { background: true } });
    await client.query("prompts.getAll", { projectId: "p" });

    expect(headers.map((sent) => sent.get(UI_BACKGROUND_READ_HEADER))).toEqual(["1", null]);
  });
});

describe("when a feature asks for a read whose input is too long for a URL", () => {
  /** @scenario "A read whose input is too long for a URL is sent in a body" */
  it("posts that read with its input in the body, and leaves other calls as they are", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: requestUrl(input), init: init ?? {} });
      return new Response(JSON.stringify(resultOf("ok")), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;
    const client = createUiFeatureApiClient({ fetch });
    const draft = { prompt: "p".repeat(40_000) };

    await client.query("evaluations.estimate", draft, { context: { longInput: true } });
    await client.query("prompts.getAll", { projectId: "p" });
    await client.mutation("prompts.create", { name: "New" }, { context: { longInput: true } });

    const [long, plain, write] = sent;
    expect(long?.url).toBe("/api/trpc/evaluations.estimate");
    expect(long?.init.method).toBe("POST");
    expect(long?.init.body).toBe(JSON.stringify(draft));
    expect(plain?.init.method ?? "GET").toBe("GET");
    expect(write?.init.method).toBe("POST");
  });

  /** @scenario "A read whose input is too long for a URL is sent in a body" */
  it("gives up on it after the time limit of any read", async () => {
    vi.useFakeTimers();
    try {
      const fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        })) as typeof globalThis.fetch;
      const client = createUiFeatureApiClient({ fetch });
      const outcome = client
        .query("evaluations.estimate", {}, { context: { longInput: true } })
        .catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(UI_READ_TIMEOUT_MS);

      expect(String(await outcome)).toContain("did not answer this read");
    } finally {
      vi.useRealTimers();
    }
  });
});
