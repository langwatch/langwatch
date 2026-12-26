/** @see packages/egress/specs/egress-address-policy.feature */
import dns from "node:dns/promises";

import type * as observability from "@langwatch/observability";
import { afterEach, describe, expect, it, vi } from "vitest";

const line = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), {
      debug: line,
      info: line,
      warn: line,
      error: line,
    });
  return { ...actual, createLogger };
});

import { createSsrfUrlValidator, redactUrlForLog } from "../url-validator.ts";

const ADDRESS = "https://user:zq7marka@hooks.example.com:8443/services/zq7marka?key=zq7marka";
const validate = createSsrfUrlValidator({ blockLocal: true, allowedHosts: [] });

afterEach(() => {
  vi.restoreAllMocks();
  line.mockClear();
});

describe("given an address that holds a token", () => {
  describe("when the validator logs what it decided", () => {
    /** @scenario "A log line names an outbound address by its origin" */
    it.each([
      ["admits", "93.184.216.34"],
      ["refuses", "10.0.5.3"],
    ])("names the origin when it %s the address", async (_verdict, ip) => {
      vi.spyOn(dns, "resolve").mockImplementation((async (_host: string, type: string) =>
        type === "A" ? [ip] : []) as never);

      await validate(ADDRESS).catch(() => undefined);

      expect(line).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://hooks.example.com:8443" }),
        expect.any(String),
      );
      expect(JSON.stringify(line.mock.calls)).not.toContain("zq7marka");
    });
  });

  describe("when the address does not parse", () => {
    it("is not repeated", () => {
      expect(redactUrlForLog("not a url?key=zq7marka")).toBe("<unparseable url>");
    });
  });
});
