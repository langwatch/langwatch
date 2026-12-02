/**
 * @vitest-environment node
 * The sign-up challenge through better-auth's own Turnstile verifier, against a local
 * siteverify that answers as Cloudflare does for its published test secrets (ADR-211).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type * as Observability from "@langwatch/observability";
import type * as TestHarness from "@langwatch/test-harness";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { TURNSTILE_TEST_SECRETS } from "../../memory/memory.sign-up-challenge.channel.ts";
import { HttpSignUpChallengeChannel } from "../http.sign-up-challenge.channel.ts";

const challengeLog = vi.hoisted(() => ({
  loggerName: "langwatch:auth:sign-up-challenge",
  lines: [] as { level: number; msg?: string; [field: string]: unknown }[],
}));

vi.mock("@langwatch/observability", async (importOriginal) => {
  const original = await importOriginal<typeof Observability>();
  const harness = await vi.importActual<typeof TestHarness>("@langwatch/test-harness");
  const captured = harness.createTestLogger();
  challengeLog.lines = captured.lines;
  return {
    ...original,
    createLogger: (name: string, options?: Parameters<typeof original.createLogger>[1]) =>
      name === challengeLog.loggerName ? captured.logger : original.createLogger(name, options),
  };
});

const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
/** The words an outage alert keys on: changing them silences the alert. */
const UNAVAILABLE_LOG_MESSAGE =
  "sign-up challenge unavailable: Turnstile siteverify did not answer";
const ERROR_LEVEL = 50;

/** A loopback address that refuses every connection: a port just bound and released. */
async function unreachableSiteVerifyUrl(): Promise<string> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return `http://127.0.0.1:${port}/turnstile/v0/siteverify`;
}

const siteVerifyBody = z.object({ secret: z.string(), response: z.string() });

/** What the local siteverify was sent, and whether it answers at all. */
const siteVerify = {
  received: [] as z.infer<typeof siteVerifyBody>[],
  down: false,
};

let server: Server;
let siteVerifyUrl: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    request.on("end", () => {
      if (siteVerify.down) {
        response.writeHead(503).end();
        return;
      }
      const body = siteVerifyBody.parse(JSON.parse(raw));
      siteVerify.received.push(body);
      const success = body.secret === TURNSTILE_TEST_SECRETS.alwaysPasses;
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(
          JSON.stringify(
            success
              ? { success: true, "error-codes": [], hostname: "localhost" }
              : { success: false, "error-codes": ["invalid-input-response"] },
          ),
        );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  siteVerifyUrl = `http://127.0.0.1:${port}/turnstile/v0/siteverify`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  siteVerify.received = [];
  siteVerify.down = false;
  challengeLog.lines.splice(0);
});

const channelWith = (secretKey: string) =>
  HttpSignUpChallengeChannel.create({ secretKey, siteVerifyUrl });

describe("the sign-up challenge's Turnstile verifier", () => {
  describe("given Cloudflare's always-pass test secret", () => {
    /** @scenario "The challenge is verified by better-auth's own Turnstile verifier" */
    it("passes the token, after sending it and the secret to siteverify", async () => {
      await expect(
        channelWith(TURNSTILE_TEST_SECRETS.alwaysPasses).verify({ token: DUMMY_TOKEN }),
      ).resolves.toBe("passed");

      expect(siteVerify.received).toEqual([
        { secret: TURNSTILE_TEST_SECRETS.alwaysPasses, response: DUMMY_TOKEN },
      ]);
    });
  });

  describe("given Cloudflare's always-fail test secret", () => {
    /** @scenario "The challenge is verified by better-auth's own Turnstile verifier" */
    it("fails the same token", async () => {
      await expect(
        channelWith(TURNSTILE_TEST_SECRETS.alwaysFails).verify({ token: DUMMY_TOKEN }),
      ).resolves.toBe("failed");

      expect(siteVerify.received).toHaveLength(1);
    });
  });

  describe("when no token is offered", () => {
    /** @scenario "The challenge is verified by better-auth's own Turnstile verifier" */
    it("answers missing without calling siteverify", async () => {
      await expect(
        channelWith(TURNSTILE_TEST_SECRETS.alwaysPasses).verify({ token: undefined }),
      ).resolves.toBe("missing");
      await expect(
        channelWith(TURNSTILE_TEST_SECRETS.alwaysPasses).verify({ token: "" }),
      ).resolves.toBe("missing");

      expect(siteVerify.received).toEqual([]);
    });
  });

  describe("when siteverify is down", () => {
    /** @scenario "A challenge Cloudflare cannot answer fails the sign-up closed" */
    it("refuses as briefly unavailable rather than passing, and logs the alert's line", async () => {
      siteVerify.down = true;

      await expect(
        channelWith(TURNSTILE_TEST_SECRETS.alwaysPasses).verify({ token: DUMMY_TOKEN }),
      ).rejects.toMatchObject({
        code: "auth_sign_up_challenge_unavailable",
        httpStatus: 503,
        fault: "provider",
      });

      expect(
        challengeLog.lines.filter(
          (line) => line.level === ERROR_LEVEL && line.msg === UNAVAILABLE_LOG_MESSAGE,
        ),
      ).toHaveLength(1);
    });
  });

  describe("when siteverify cannot be reached at all", () => {
    /** @scenario "A challenge Cloudflare cannot answer fails the sign-up closed" */
    it("refuses as briefly unavailable and logs the alert's line", async () => {
      const channel = HttpSignUpChallengeChannel.create({
        secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
        siteVerifyUrl: await unreachableSiteVerifyUrl(),
      });

      await expect(channel.verify({ token: DUMMY_TOKEN })).rejects.toMatchObject({
        code: "auth_sign_up_challenge_unavailable",
        httpStatus: 503,
      });

      expect(
        challengeLog.lines.filter(
          (line) => line.level === ERROR_LEVEL && line.msg === UNAVAILABLE_LOG_MESSAGE,
        ),
      ).toHaveLength(1);
    });
  });
});
