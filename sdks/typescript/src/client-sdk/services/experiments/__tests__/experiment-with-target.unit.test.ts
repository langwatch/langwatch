import { afterEach, describe, expect, it, vi } from "vitest";

import { LangWatch } from "@/client-sdk";

type LoggedDatasetEntry = {
  index: number;
  target_id?: string | null;
  error?: string | null;
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

describe("Experiment.withTarget failure recording", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("records the failed target row and fails printSummary when withTarget throws", async () => {
    const loggedDataset: LoggedDatasetEntry[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};

      if (url.includes("/api/v1/experiment/init")) {
        return new Response(
          JSON.stringify({
            slug: "with-target-failure",
            path: "/acme/experiments/with-target-failure",
            id: "exp-1",
          }),
          { status: 200 },
        );
      }

      if (url.includes("log_results")) {
        loggedDataset.push(...((body.dataset ?? []) as LoggedDatasetEntry[]));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      return new Response("not found", { status: 404 });
    }) as typeof globalThis.fetch;

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    const langwatch = new LangWatch({
      apiKey: "sk-lw-test",
      endpoint: "https://example.test",
    });
    const experiment = await langwatch.experiments.init("with-target-failure");

    let propagated: unknown;
    await experiment.run([{ question: "2+2?" }], async () => {
      try {
        await experiment.withTarget("gpt-4", async () => {
          throw new Error("upstream 503");
        });
      } catch (error) {
        propagated = error;
        throw error;
      }
    });

    expect(propagated).toBeInstanceOf(Error);
    expect((propagated as Error).message).toBe("upstream 503");
    expect(loggedDataset).toHaveLength(1);
    expect(loggedDataset[0]).toMatchObject({
      index: 0,
      target_id: "gpt-4",
      error: "upstream 503",
    });

    experiment.printSummary(true);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(logSpy).toHaveBeenCalled();
  });

  it("stores a non-empty error and fails printSummary when withTarget throws an empty-message Error", async () => {
    const loggedDataset: LoggedDatasetEntry[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};

      if (url.includes("/api/v1/experiment/init")) {
        return new Response(
          JSON.stringify({
            slug: "with-target-empty-error",
            path: "/acme/experiments/with-target-empty-error",
            id: "exp-2",
          }),
          { status: 200 },
        );
      }

      if (url.includes("log_results")) {
        loggedDataset.push(...((body.dataset ?? []) as LoggedDatasetEntry[]));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      return new Response("not found", { status: 404 });
    }) as typeof globalThis.fetch;

    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    const langwatch = new LangWatch({
      apiKey: "sk-lw-test",
      endpoint: "https://example.test",
    });
    const experiment = await langwatch.experiments.init("with-target-empty-error");

    await experiment.run([{ question: "2+2?" }], async () => {
      await experiment.withTarget("gpt-4", async () => {
        throw new Error();
      });
    });

    expect(loggedDataset).toHaveLength(1);
    expect(loggedDataset[0]).toMatchObject({
      index: 0,
      target_id: "gpt-4",
      error: "Error",
    });

    experiment.printSummary(true);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
