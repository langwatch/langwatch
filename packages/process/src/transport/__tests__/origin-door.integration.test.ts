import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { WebSocketHost } from "@langwatch/api";
import { OriginCheck } from "@langwatch/api/policy";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { originAdmits, originGuarded } from "../origin-door.ts";

const SECRET = "s3cr3t-value-of-some-length-0123456789";
const HEADER = "x-origin-check";

const METRIC = "http_origin_check_total";
let meter = createRecordingMeterProvider();
beforeEach(() => {
  meter = createRecordingMeterProvider();
  meter.install();
});
afterEach(() => meter.uninstall());

let clock = 0;
let seen: Record<string, unknown> = {};
let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

/** The warn lines the guard wrote, as the objects it logged. */
function warnings(lines: ReturnType<typeof createTestLogger>["lines"]) {
  return lines
    .filter((line) => line.level === 40)
    .map(({ verdict, mode, path, userAgent, cfWorker, cfRay, suppressed }) =>
      Object.fromEntries(
        Object.entries({ verdict, mode, path, userAgent, cfWorker, cfRay, suppressed }).filter(
          ([, value]) => value !== undefined,
        ),
      ),
    );
}

async function serve(mode: "off" | "log" | "enforce", exemptAddresses: string[] = []) {
  const { logger, lines } = createTestLogger();
  const served = vi.fn();
  const check = OriginCheck.create({ mode, header: HEADER, secret: SECRET, exemptAddresses });
  const sockets = WebSocketHost.create();
  clock = 1_000_000;
  const admits = originAdmits({ check, logger, now: () => clock });
  if (admits) sockets.guardUpgrades(admits);
  sockets.register("/ws", (_request, socket) => {
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  server = createServer(
    originGuarded({
      admits,
      listener: (request, response) => {
        seen = {
          ...request.headers,
          rawNames: request.rawHeaders
            .filter((_value, index) => index % 2 === 0)
            .map((name) => name.toLowerCase()),
        };
        served();
        response.end("ok");
      },
    }),
  );
  server.on("upgrade", (request, socket, head) => sockets.upgrade(request, socket, head));
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/api/health`;
  return { url, port, warn: () => warnings(lines), lines, served };
}

function upgradeStatus(port: number, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      port,
      host: "127.0.0.1",
      path: "/ws",
      headers: { Connection: "Upgrade", Upgrade: "websocket", ...headers },
    });
    req.once("response", (response) => {
      resolve(response.statusCode ?? 0);
      response.resume();
    });
    req.once("upgrade", (_response, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.once("error", reject);
    req.end();
  });
}

describe("originGuarded", () => {
  describe("when the mode is enforce", () => {
    /** @scenario "A request without the header is refused" */
    it("answers 403 with no body and never reaches the listener", async () => {
      const { url, served } = await serve("enforce");
      const response = await fetch(url);
      expect([response.status, await response.text(), served.mock.calls.length]).toEqual([
        403,
        "",
        0,
      ]);
    });

    /** @scenario "A request carrying the value is valid" */
    it("serves a request carrying the secret", async () => {
      const { url } = await serve("enforce");
      const response = await fetch(url, { headers: { [HEADER]: SECRET } });
      expect(response.status).toBe(200);
    });

    /** @scenario "A peer inside an exempt range is served without the header" */
    it("serves an exempt peer without the header", async () => {
      const { url } = await serve("enforce", ["127.0.0.0/8"]);
      expect((await fetch(url)).status).toBe(200);
    });
  });

  describe("when a WebSocket upgrade arrives", () => {
    /** @scenario "A WebSocket upgrade without the header is refused" */
    it("refuses an upgrade without the header in enforce mode", async () => {
      const { port } = await serve("enforce");
      expect(await upgradeStatus(port)).toBe(403);
    });

    it("admits an upgrade carrying the secret in enforce mode", async () => {
      const { port } = await serve("enforce");
      expect(await upgradeStatus(port, { [HEADER]: SECRET })).toBe(101);
    });

    it("admits and logs an upgrade without the header in log mode", async () => {
      const { port, warn } = await serve("log");
      expect(await upgradeStatus(port)).toBe(101);
      expect(warn()[0]).toMatchObject({ verdict: "missing", mode: "log", path: "/ws" });
    });
  });

  describe("when the mode is log", () => {
    /** @scenario "A request that would be refused is counted and served in log mode" */
    it("serves, and logs the verdict without the value or the header", async () => {
      const { url, warn, lines } = await serve("log");
      const response = await fetch(url, { headers: { [HEADER]: "not-the-secret" } });
      expect(response.status).toBe(200);
      expect(warn()).toHaveLength(1);
      expect(JSON.stringify(lines)).not.toContain("not-the-secret");
      expect(warn()[0]).toMatchObject({ verdict: "wrong", mode: "log" });
    });

    /** @scenario "A refused or flagged request is logged with who it says it came from" */
    it("logs the Worker zone, ray id, path and user agent, and no query or secret", async () => {
      const { url, warn, lines } = await serve("log");
      await fetch(`${url}?token=hunter2`, {
        headers: {
          "cf-worker": "example-zone.test",
          "cf-ray": "8a1b2c3d4e5f-AMS",
          "user-agent": "probe/1",
        },
      });
      expect(warn()[0]).toEqual({
        verdict: "missing",
        mode: "log",
        path: "/api/health",
        userAgent: "probe/1",
        cfWorker: "example-zone.test",
        cfRay: "8a1b2c3d4e5f-AMS",
      });
      expect(JSON.stringify(lines)).not.toContain("hunter2");
    });

    it("bounds and cleans what the caller chose", async () => {
      const { url, warn } = await serve("log");
      await fetch(url, { headers: { "cf-worker": "a".repeat(500), "user-agent": "x\ty" } });
      const logged = warn()[0] as { cfWorker: string; userAgent: string };
      expect([logged.cfWorker.length, logged.userAgent]).toEqual([200, "x y"]);
    });
  });

  describe("when requests are counted", () => {
    /** @scenario "A request that would be refused is counted and served in log mode" */
    it("counts each flagged request by verdict and mode, and nothing for a valid one", async () => {
      const { url } = await serve("enforce");
      await fetch(url);
      await fetch(url, { headers: { [HEADER]: "nope" } });
      await fetch(url, { headers: { [HEADER]: SECRET } });
      expect([
        meter.valueOf(METRIC, { verdict: "missing", mode: "enforce" }),
        meter.valueOf(METRIC, { verdict: "wrong", mode: "enforce" }),
        meter.valueOf(METRIC),
      ]).toEqual([1, 1, 2]);
    });

    it("counts in log mode and records nothing for an exempt peer", async () => {
      const logged = await serve("log");
      await fetch(logged.url);
      expect(meter.valueOf(METRIC, { verdict: "missing", mode: "log" })).toBe(1);
      const exempt = await serve("enforce", ["127.0.0.0/8"]);
      await fetch(exempt.url);
      expect(meter.valueOf(METRIC)).toBe(1);
    });
  });

  describe("when many flagged requests arrive", () => {
    /** @scenario "Flagged requests are logged at most once a minute per verdict" */
    it("writes one line a minute per verdict, then says how many it skipped", async () => {
      const { url, warn } = await serve("log");
      await fetch(url);
      await fetch(url);
      await fetch(url);
      expect(warn()).toHaveLength(1);
      expect(meter.valueOf(METRIC)).toBe(3);
      clock += 60_000;
      await fetch(url);
      expect(warn()).toHaveLength(2);
      expect(warn()[1]).toMatchObject({ suppressed: 2 });
    });
  });

  describe("when a request is admitted with the header", () => {
    /** @scenario "The app behind the check never sees the secret" */
    it("removes the header before the app reads the request", async () => {
      const { url } = await serve("enforce");
      await fetch(url, { headers: { [HEADER]: SECRET, "x-other": "kept" } });
      expect([seen[HEADER], seen["x-other"]]).toEqual([undefined, "kept"]);
      expect(seen.rawNames).not.toContain(HEADER);
      expect(seen.rawNames).toContain("x-other");
    });

    it.each([
      ["log", "a wrong value", "wrong-value", []],
      ["enforce", "an exempt peer", "anything", ["127.0.0.0/8"]],
    ] as const)("removes it in %s mode for %s too", async (mode, _case, value, exempt) => {
      const { url } = await serve(mode, [...exempt]);
      await fetch(url, { headers: { [HEADER]: value } });
      expect([seen[HEADER], (seen.rawNames as string[]).includes(HEADER)]).toEqual([
        undefined,
        false,
      ]);
    });
  });

  describe("when the mode is off", () => {
    /** @scenario "No mode set means no check" */
    it("serves and logs nothing", async () => {
      const { url, warn } = await serve("off");
      expect((await fetch(url)).status).toBe(200);
      expect(warn()).toHaveLength(0);
    });
  });
});
