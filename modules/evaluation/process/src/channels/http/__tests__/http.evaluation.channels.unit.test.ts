/**
 * Which addresses an agent judge's pages may come from, whatever the deployment allows elsewhere.
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import dns from "node:dns/promises";
import http from "node:http";

import { createSsrfUrlValidator, type SsrfUrlValidator } from "@langwatch/egress";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { EVALUATION_TEST_CONFIG } from "../../../app/__tests__/evaluation.fixture.ts";
import { HttpEvaluationMediaLinkChannel } from "../http.evaluation-media-link.channel.ts";
import { HttpEvaluationChannels } from "../http.evaluation.channels.ts";

const STRICT = { blockLocal: true, allowedHosts: [] };
const NOT_AVAILABLE = { kind: "not_available" };

let server: http.Server;
let origin = "";
let requested: (string | undefined)[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requested.push(req.url);
    if (req.url === "/moved") return res.writeHead(302, { location: "/inside" }).end();
    return res.writeHead(200, { "content-type": "text/html" }).end("<p>inside</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server is not listening");
  origin = `127.0.0.1:${address.port}`;
});

beforeEach(() => {
  requested = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

/** The pages of a deployment whose other calls may reach private addresses, and this host. */
const pagesOfOpenDeployment = () =>
  HttpEvaluationChannels.create({
    config: {
      ...EVALUATION_TEST_CONFIG,
      blockLocalHttpCalls: false,
      allowedProxyHosts: ["127.0.0.1", "inside.example"],
      isSaas: false,
    },
    bound: createApiFixture<Parameters<typeof HttpEvaluationChannels.create>[0]["bound"]>({}),
  }).pageLinks;

const readPage = (url: string) => pagesOfOpenDeployment().read({ url, maxBytes: 1024 });

describe("given a deployment that lets its other calls reach private addresses", () => {
  /** @scenario "The judge opens public addresses alone, whatever the deployment allows elsewhere" */
  it("gives a loopback address of the judged content no request", async () => {
    expect(await readPage(`http://${origin}/inside`)).toEqual(NOT_AVAILABLE);
    expect(requested).toEqual([]);
  });

  /** @scenario "The judge opens public addresses alone, whatever the deployment allows elsewhere" */
  it.each([
    ["a private", "http://10.0.0.8/"],
    ["a private", "http://172.16.4.1/"],
    ["a private", "http://192.168.1.1/"],
    ["a loopback", "http://[::1]/"],
    ["a loopback", "http://localhost/"],
    ["a link-local", "http://169.254.10.1/"],
    ["a cloud metadata", "http://169.254.169.254/latest/meta-data/"],
    ["a cloud metadata", "http://metadata.google.internal/"],
  ])("does not read %s address, %s", async (_kind, url) => {
    expect(await readPage(url)).toEqual(NOT_AVAILABLE);
  });

  /** @scenario "The judge opens public addresses alone, whatever the deployment allows elsewhere" */
  it.each(["10.20.1.21", "127.0.0.1", "169.254.169.254"])(
    "does not read a name that resolves to %s",
    async (address) => {
      const resolve = vi
        .spyOn(dns, "resolve")
        .mockImplementation((async (_hostname: string, recordType: string) =>
          recordType === "A" ? [address] : []) as typeof dns.resolve);

      expect(await readPage("http://inside.example/")).toEqual(NOT_AVAILABLE);
      expect(resolve).toHaveBeenCalled();
      expect(requested).toEqual([]);
    },
  );
});

describe("given a page that redirects into the network", () => {
  /** @scenario "The judge opens public addresses alone, whatever the deployment allows elsewhere" */
  it("checks the address it redirects to and gives it no request", async () => {
    const isPublic = createSsrfUrlValidator({ blockLocal: false, allowedHosts: [] });
    const strict = createSsrfUrlValidator(STRICT);
    // The first address stands for a public one, which no test can serve.
    const validate: SsrfUrlValidator = (url, options) =>
      url.endsWith("/moved") ? isPublic(url, options) : strict(url, options);

    const answer = await HttpEvaluationMediaLinkChannel.create({
      policy: { ...STRICT, verifyTls: true },
      validate,
    }).read({ url: `http://${origin}/moved`, maxBytes: 1024 });

    expect(answer).toEqual(NOT_AVAILABLE);
    expect(requested).toEqual(["/moved"]);
  });
});
