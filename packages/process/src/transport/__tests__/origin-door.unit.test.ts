import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { OriginCheck } from "@langwatch/api/policy";
import { afterEach, describe, expect, it, vi } from "vitest";

import { originGuarded } from "../origin-door.ts";

const SECRET = "s3cr3t-value-of-some-length-0123456789";
const HEADER = "x-origin-check";

let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

async function serve(mode: "off" | "log" | "enforce", exemptAddresses: string[] = []) {
  const warn = vi.fn();
  const served = vi.fn();
  const check = OriginCheck.create({ mode, header: HEADER, secret: SECRET, exemptAddresses });
  server = createServer(
    originGuarded({
      check,
      logger: { warn } as never,
      listener: (_request, response) => {
        served();
        response.end("ok");
      },
    }),
  );
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health`;
  return { url, warn, served };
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

  describe("when the mode is log", () => {
    /** @scenario "A request that would be refused is counted and served in log mode" */
    it("serves, and logs the verdict without the value or the header", async () => {
      const { url, warn } = await serve("log");
      const response = await fetch(url, { headers: { [HEADER]: "not-the-secret" } });
      expect(response.status).toBe(200);
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("not-the-secret");
      expect(warn.mock.calls[0]?.[0]).toEqual({ verdict: "wrong", mode: "log" });
    });
  });

  describe("when the mode is off", () => {
    /** @scenario "No mode set means no check" */
    it("serves and logs nothing", async () => {
      const { url, warn } = await serve("off");
      expect((await fetch(url)).status).toBe(200);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
