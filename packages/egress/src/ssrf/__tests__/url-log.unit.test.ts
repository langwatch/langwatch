/** @see packages/egress/specs/egress-address-policy.feature */
import dns from "node:dns/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type * as observability from "@langwatch/observability";
import { NODE_LOG_SERIALIZERS } from "@langwatch/observability";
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

import { fetchValidatedDestination } from "../fenced-fetch.ts";
import { createSsrfUrlValidator, redactUrlForLog } from "../url-validator.ts";

const ADDRESS = "https://user:zq7marka@hooks.example.com:8443/services/zq7marka?key=zq7marka";
const validate = createSsrfUrlValidator({ blockLocal: true, allowedHosts: [] });

afterEach(() => {
  vi.restoreAllMocks();
  line.mockClear();
});

const NAME = "https://[redacted].example.com";

/** What the resolver answers for a name: addresses, or its failure. */
function resolverAnswers(answer: string[] | Error): void {
  vi.spyOn(dns, "resolve").mockImplementation((async (_host: string, type: string) => {
    if (answer instanceof Error) throw answer;
    return type === "A" ? answer : [];
  }) as never);
}

/** The lines as they are written, an error by its serializer. */
function written(): string {
  return JSON.stringify(line.mock.calls, (key, value) =>
    key === "error" ? NODE_LOG_SERIALIZERS.error(value) : value,
  );
}

describe("given a caller that names the address for log lines", () => {
  const outage = Object.assign(new Error("queryA ESERVFAIL zq7marka.example.com"), {
    code: "ESERVFAIL",
    hostname: "zq7marka.example.com",
  });
  const strict = { blockLocal: true, allowedHosts: [] };
  const relaxed = { blockLocal: false, allowedHosts: [] };

  describe("when the validator logs what it decided", () => {
    /** @scenario "A log line calls an outbound address by the name its caller gave" */
    it.each([
      ["is admitted", strict, ["93.184.216.34"]],
      ["is on the allowlist", { ...strict, allowedHosts: ["zq7marka.example.com"] }, ["10.0.5.3"]],
      ["resolves to a private address", strict, ["10.0.5.3"]],
      ["resolves to a metadata address", strict, ["169.254.169.254"]],
      ["has no records", strict, []],
      ["has no records where local addresses are allowed", relaxed, []],
      ["cannot be resolved", strict, outage],
      ["cannot be resolved where local addresses are allowed", relaxed, outage],
    ])("uses the name when the address %s", async (_outcome, policy, answer) => {
      resolverAnswers(answer);

      await createSsrfUrlValidator(policy)("https://zq7marka.example.com/hook", {
        logName: NAME,
      }).catch(() => undefined);

      expect(line).toHaveBeenCalledWith(
        expect.objectContaining({ url: NAME, hostname: NAME }),
        expect.any(String),
      );
      expect(written()).not.toContain("zq7marka");
    });
  });

  describe("when the address redirects to its own origin", () => {
    /** @scenario "A log line calls an outbound address by the name its caller gave" */
    it("uses the name for both hops", async () => {
      resolverAnswers(["127.0.0.1"]);
      const server = createServer((request, response) => {
        response.writeHead(request.url === "/hook" ? 302 : 200, { location: "/next" }).end();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const judge = (url: string) => createSsrfUrlValidator(relaxed)(url, { logName: NAME });

      const response = await fetchValidatedDestination(
        await judge(`http://zq7marka.example.com:${port}/hook`),
        { revalidate: judge },
        { rejectUnauthorized: true },
      );
      server.close();

      expect(response.status).toBe(200);
      expect(line).toHaveBeenCalledWith(
        expect.objectContaining({ originalUrl: NAME, redirectUrl: NAME }),
        expect.any(String),
      );
      expect(written()).not.toContain("zq7marka");
    });
  });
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
