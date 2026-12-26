import type { AddressInfo } from "node:net";

import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, describe, expect, it } from "vitest";

import { FeatureApiUnavailableError } from "../boot-errors.ts";
import {
  handlerBarrierMs,
  HTTP_CLOSE_PHASE_MS,
  HTTP_DRAIN_GRACE_MS,
  httpClosePhaseMs,
  httpDrainGraceMs,
  SHUTDOWN_CLOSE_SLACK_MS,
} from "../lifecycle/shutdown-deadline.ts";
import { LocalFeatureApis } from "../local-feature-api.ts";
import { Server } from "../server.ts";

const QUEUE_DRAIN_MS = 2_100;
const { logger, lines } = createTestLogger();

afterEach(() => {
  lines.length = 0;
});

/** A server whose one request outlives its cut response, beside a peer API a component closes. */
async function serverWithPeer({ held, barrierMs }: { held: Promise<void>; barrierMs: number }) {
  const apis = new LocalFeatureApis();
  const token = { name: "scenario" } as const;
  apis.declare(token);
  apis.bind(token, { ping: () => "pong" });
  apis.ready();
  const peer = apis.reference(token) as { ping: () => string };

  const server = Server.create({
    name: "test-server",
    logger,
    ownsProcess: false,
    queueDrainMs: QUEUE_DRAIN_MS,
    shutdownDeadlineMs: QUEUE_DRAIN_MS + SHUTDOWN_CLOSE_SLACK_MS + barrierMs,
  });
  server.with({ name: "peers", stop: () => apis.close() });

  const outcomes: unknown[] = [];
  let entered: () => void = () => undefined;
  const handlerEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  await server.serve({
    name: "app",
    start: () => undefined,
    stop: () => undefined,
    handler: async () => {
      entered();
      await held;
      try {
        outcomes.push(peer.ping());
      } catch (error) {
        outcomes.push(error);
      }
    },
  });
  const { port } = server.healthAddress as AddressInfo;
  const cut = fetch(`http://localhost:${port}/`).catch(() => undefined);
  await handlerEntered;
  return { server, peer, outcomes, cut };
}

describe("graceful shutdown", () => {
  describe("given a handler that outlives the drain and its unwind", () => {
    describe("when the server closes", () => {
      /** @scenario "Peer APIs stay open until tracked application handlers settle during shutdown" */
      it("keeps the peer APIs open until the handler settles", async () => {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const { server, peer, outcomes, cut } = await serverWithPeer({ held, barrierMs: 8_000 });

        const closing = server.close();
        // Past the drain phase's own ceiling, so only the barrier still holds the teardown.
        setTimeout(release, QUEUE_DRAIN_MS + 400);
        await closing;
        await cut;

        expect(outcomes).toEqual(["pong"]);
        expect(() => peer.ping()).toThrow(FeatureApiUnavailableError);
      }, 15_000);
    });
  });

  describe("given a handler that never settles", () => {
    describe("when the server closes", () => {
      /** @scenario "A handler that never settles holds teardown only as long as the deadline allows" */
      it("stops the components once the barrier runs out", async () => {
        const held = new Promise<void>(() => undefined);
        const { server, peer, outcomes, cut } = await serverWithPeer({ held, barrierMs: 200 });

        await server.close();
        await cut;

        expect(outcomes).toEqual([]);
        expect(() => peer.ping()).toThrow(FeatureApiUnavailableError);
        expect(lines.findLine("warn", "outlived the shutdown barrier")).toBeDefined();
      }, 15_000);
    });
  });

  describe("given a queue drain", () => {
    describe("when the shutdown clocks are derived from it", () => {
      /** @scenario "The application drain follows the configured queue drain" */
      it("widens the drain and its phase, and falls back without one", () => {
        expect(httpClosePhaseMs(undefined)).toBe(HTTP_CLOSE_PHASE_MS);
        expect(httpClosePhaseMs(0)).toBe(HTTP_CLOSE_PHASE_MS);
        expect(httpClosePhaseMs(25_000)).toBe(25_000);
        expect(httpDrainGraceMs(undefined)).toBe(HTTP_DRAIN_GRACE_MS);
        expect(httpDrainGraceMs(25_000)).toBe(23_000);
      });

      /** @scenario "A handler that never settles holds teardown only as long as the deadline allows" */
      it("leaves the barrier only what the deadline has over the drain and the close slack", () => {
        expect(handlerBarrierMs({ deadlineMs: undefined, queueDrainMs: undefined })).toBe(0);
        expect(handlerBarrierMs({ deadlineMs: 60_000, queueDrainMs: undefined })).toBe(32_500);
        expect(handlerBarrierMs({ deadlineMs: 45_000, queueDrainMs: 25_000 })).toBe(0);
      });
    });
  });
});
