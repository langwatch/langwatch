import { request as httpRequest } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";

import type * as observability from "@langwatch/observability";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const failed = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), { error: failed });
  return { ...actual, createLogger };
});

import { RawSocketHost, RawSocketProtocol, type RawSocketUpgrade } from "../raw-socket.ts";

type MediaApp = { received: { nonce: string | undefined; head: number }[] };

const app: MediaApp = { received: [] };

function upgradeStatus(port: number, path: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      port,
      path,
      headers: { connection: "Upgrade", upgrade: "websocket" },
    });
    req.on("response", (response) => resolve(response.statusCode));
    req.on("upgrade", (response) => resolve(response.statusCode));
    req.on("error", reject);
    req.end();
  });
}

function getStatus(port: number, path: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    httpRequest({ port, path }, (response) => {
      response.resume();
      resolve(response.statusCode);
    })
      .on("error", reject)
      .end();
  });
}

/** Sends one upgrade with the target exactly as written and reads the status line until close. */
function rawUpgrade(port: number, target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: "127.0.0.1" });
    let answer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      answer += chunk;
    });
    socket.on("close", () => resolve(answer.split("\r\n")[0] ?? ""));
    socket.on("error", reject);
    socket.write(
      `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
  });
}

/** Sends one upgrade, waits until the door holds it, then resets the connection. */
async function resetAfterUpgrade(port: number, target: string, held: Promise<void>): Promise<void> {
  const socket: Socket = connect({ port, host: "127.0.0.1" });
  socket.on("error", () => {});
  socket.write(
    `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
  );
  await held;
  socket.resetAndDestroy();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("RawSocketHost", () => {
  const host = RawSocketHost.create({ port: 0 });
  let address: AddressInfo | undefined;
  let holding = () => {};
  const held = new Promise<void>((resolve) => {
    holding = resolve;
  });

  beforeAll(async () => {
    host.mount(
      RawSocketProtocol.create<MediaApp>({
        path: "/twilio/:nonce",
        handle: (target, upgrade: RawSocketUpgrade) => {
          target.received.push({ nonce: upgrade.params.nonce, head: upgrade.head.length });
          upgrade.socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n");
        },
      }),
      () => app,
    );
    host.mount(
      RawSocketProtocol.create<MediaApp>({
        path: "/throws/:nonce",
        handle: () => {
          throw new Error("handler failed");
        },
      }),
      () => app,
    );
    host.mount(
      RawSocketProtocol.create<MediaApp>({ path: "/held/:nonce", handle: () => holding() }),
      () => app,
    );
    address = await host.listen();
  });

  afterAll(() => host.close());

  describe("given a door declared at /twilio/:nonce", () => {
    /** @scenario "An upgrade on a declared pattern reaches the handler with its captured values" */
    it("hands the raw socket to the handler with the captured nonce", async () => {
      if (!address) throw new Error("the door bound no port");

      await upgradeStatus(address.port, "/twilio/abc");

      expect(app.received).toEqual([{ nonce: "abc", head: 0 }]);
    });

    /** @scenario "An upgrade no pattern matches is refused 404 and the liveness path answers" */
    it("refuses an unmatched upgrade 404 and answers the liveness path", async () => {
      if (!address) throw new Error("the door bound no port");

      await expect(upgradeStatus(address.port, "/elsewhere")).resolves.toBe(404);
      await expect(getStatus(address.port, "/healthz")).resolves.toBe(200);
    });
  });

  describe("when an upgrade's address cannot be read", () => {
    /** @scenario "An upgrade whose address cannot be read is answered 400 and the door keeps answering" */
    it.each(["//[", "//[/../twilio/abc", "http://["])(
      "answers %s with 400 and still hands the next upgrade to the handler",
      async (target) => {
        if (!address) throw new Error("the door bound no port");
        const before = app.received.length;

        await expect(rawUpgrade(address.port, target)).resolves.toBe("HTTP/1.1 400 Bad Request");
        await upgradeStatus(address.port, "/twilio/after");

        expect(app.received.slice(before)).toEqual([{ nonce: "after", head: 0 }]);
      },
    );
  });

  describe("when a door handler throws", () => {
    /** @scenario "A door handler that throws has its socket closed and the door keeps answering" */
    it("logs it without the address, closes that socket and still hands the next upgrade to the handler", async () => {
      if (!address) throw new Error("the door bound no port");
      const before = app.received.length;

      await expect(rawUpgrade(address.port, "/throws/abc")).resolves.toBe("");
      await upgradeStatus(address.port, "/twilio/after-throw");

      expect(app.received.slice(before)).toEqual([{ nonce: "after-throw", head: 0 }]);
      expect(failed).toHaveBeenCalledOnce();
      expect(failed.mock.calls[0]?.[0]).not.toHaveProperty("path");
    });
  });

  describe("when a client resets while a door holds its socket", () => {
    /** @scenario "A client that resets while a door holds its socket leaves the door answering" */
    it("still hands the next upgrade to the handler", async () => {
      if (!address) throw new Error("the door bound no port");
      const before = app.received.length;

      await resetAfterUpgrade(address.port, "/held/abc", held);
      await upgradeStatus(address.port, "/twilio/after-reset");

      expect(app.received.slice(before)).toEqual([{ nonce: "after-reset", head: 0 }]);
    });
  });
});
