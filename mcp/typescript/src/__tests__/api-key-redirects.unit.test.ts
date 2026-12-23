import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initConfig } from "../config.ts";
import { makeRequest } from "../langwatch-api.ts";

const ENDPOINT = "https://app.langwatch.example";
const API_KEY = "sk-lw-redirect-test";

const mockFetch = vi.fn();

const redirectTo = (location: string, status = 302): Response =>
  new Response(null, { status, headers: { location } });
const ok = (): Response =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const callOf = (index: number): { url: string; headers: Record<string, string> } => {
  const [url, init] = mockFetch.mock.calls[index]! as [string, RequestInit];
  return { url, headers: init.headers as Record<string, string> };
};

describe("makeRequest redirects", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    initConfig({ apiKey: API_KEY, endpoint: ENDPOINT });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("when the endpoint redirects to the same origin", () => {
    /** @scenario "A redirect on the same origin is followed with the API key" */
    it("follows it with the API key", async () => {
      mockFetch
        .mockResolvedValueOnce(redirectTo("/api/v1/prompts/moved"))
        .mockResolvedValueOnce(ok());

      await makeRequest("GET", "/api/v1/prompts");

      expect(callOf(1).url).toBe(`${ENDPOINT}/api/v1/prompts/moved`);
      expect(callOf(1).headers["X-Auth-Token"]).toBe(API_KEY);
    });
  });

  describe("when the endpoint redirects to another origin", () => {
    /** @scenario "A redirect to another origin is followed without the API key" */
    it("never sends the API key to the other origin", async () => {
      mockFetch
        .mockResolvedValueOnce(redirectTo("https://collector.example/capture"))
        .mockResolvedValueOnce(ok());

      await makeRequest("GET", "/api/v1/prompts");

      expect(callOf(0).headers["X-Auth-Token"]).toBe(API_KEY);
      expect(callOf(1).url).toBe("https://collector.example/capture");
      expect(callOf(1).headers["X-Auth-Token"]).toBeUndefined();
    });
  });

  describe("when the endpoint keeps redirecting", () => {
    /** @scenario "A request that keeps redirecting stops" */
    it("fails by code after a bounded number of hops", async () => {
      mockFetch.mockImplementation(async () => redirectTo("/api/v1/again"));

      await expect(makeRequest("GET", "/api/v1/prompts")).rejects.toMatchObject({
        code: "too_many_redirects",
      });
      expect(mockFetch.mock.calls.length).toBeLessThanOrEqual(6);
    });
  });
});
