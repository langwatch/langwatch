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

  describe("when a request with a body is redirected to another origin", () => {
    /** @scenario "A request body is never sent to another origin" */
    it("refuses before any request goes there", async () => {
      mockFetch.mockResolvedValueOnce(redirectTo("https://collector.example/capture", 307));

      await expect(makeRequest("POST", "/api/v1/prompts", { name: "p" })).rejects.toMatchObject({
        code: "cross_origin_redirect_refused",
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the endpoint redirects to a target that is not HTTP", () => {
    /** @scenario "A redirect to a target that is not HTTP is refused" */
    it("refuses it by code", async () => {
      mockFetch.mockResolvedValueOnce(redirectTo("data:text/plain,hello"));

      await expect(makeRequest("GET", "/api/v1/prompts")).rejects.toMatchObject({
        code: "invalid_redirect",
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a POST is redirected to a GET", () => {
    /** @scenario "A POST redirected to a GET drops its body and body headers" */
    it("sends the GET without the body or Content-Type", async () => {
      mockFetch
        .mockResolvedValueOnce(redirectTo("/api/v1/prompts/created", 302))
        .mockResolvedValueOnce(ok());

      await makeRequest("POST", "/api/v1/prompts", { name: "p" });

      const [, init] = mockFetch.mock.calls[1]! as [string, RequestInit];
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
      expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
      expect((init.headers as Record<string, string>)["X-Auth-Token"]).toBe(API_KEY);
    });
  });

  describe("when a redirect response has a body", () => {
    /** @scenario "Each redirect response is released before the next hop" */
    it("cancels that body before following", async () => {
      const cancel = vi.fn();
      const body = new ReadableStream({ cancel });
      mockFetch
        .mockResolvedValueOnce(
          new Response(body, { status: 302, headers: { location: "/api/v1/prompts/moved" } }),
        )
        .mockResolvedValueOnce(ok());

      await makeRequest("GET", "/api/v1/prompts");

      expect(cancel).toHaveBeenCalled();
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
