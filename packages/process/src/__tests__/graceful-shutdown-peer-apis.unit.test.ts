/**
 * @unit
 * @scenario "Peer APIs stay open until tracked application handlers settle during shutdown"
 */
import { describe, expect, it } from "vitest";

import {
  HTTP_CLOSE_PHASE_MS,
  HTTP_DRAIN_GRACE_MS,
  httpClosePhaseMs,
  httpDrainGraceMs,
} from "../lifecycle/shutdown-deadline.ts";
import { LocalFeatureApis } from "../local-feature-api.ts";
import { createLogger } from "../logger.ts";
import { Server } from "../server.ts";

describe("graceful shutdown peer APIs", () => {
  it("derives httpClosePhaseMs and httpDrainGraceMs from queueDrainMs when positive, falling back to defaults", () => {
    expect(httpClosePhaseMs(undefined)).toBe(HTTP_CLOSE_PHASE_MS);
    expect(httpClosePhaseMs(0)).toBe(HTTP_CLOSE_PHASE_MS);
    expect(httpClosePhaseMs(25_000)).toBe(25_000);

    expect(httpDrainGraceMs(undefined)).toBe(HTTP_DRAIN_GRACE_MS);
    expect(httpDrainGraceMs(0)).toBe(HTTP_DRAIN_GRACE_MS);
    expect(httpDrainGraceMs(25_000)).toBe(23_000);
  });

  it("keeps feature APIs accessible until close() is called", () => {
    const apis = new LocalFeatureApis();
    const token = { name: "scenario" } as const;
    apis.declare(token);
    apis.bind(token, { ping: () => "pong" });
    apis.ready();

    const ref = apis.reference<{ ping: () => string }>(token);
    expect(ref.ping()).toBe("pong");

    apis.close();
    expect(() => ref.ping()).toThrow(/while the process is closed/);
  });

  it("keeps component-owned feature API bindings open until tracked handlers settle", async () => {
    const apis = new LocalFeatureApis();
    const token = { name: "scenario" } as const;
    apis.declare(token);
    apis.bind(token, { ping: () => "pong" });
    apis.ready();
    const ref = apis.reference<{ ping: () => string }>(token);

    let releaseHandler!: () => void;
    const handlerGate = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    let handlerStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });

    const server = Server.create({
      name: "peer-api-shutdown-test",
      logger: createLogger("peer-api-shutdown-test"),
      ownsProcess: false,
      queueDrainMs: 2_500,
    });

    server.with({
      name: "feature-apis",
      start: async () => void 0,
      stop: async () => {
        apis.close();
      },
    });

    server.serve(async (_req, res) => {
      handlerStarted();
      await handlerGate;
      expect(ref.ping()).toBe("pong");
      res.statusCode = 200;
      res.end("ok");
    });

    await server.start();
    const port = server.healthPort;
    expect(port).toBeDefined();

    const responsePromise = fetch(`http://127.0.0.1:${port}/`);
    await startedPromise;

    const shutdownPromise = server.graceful.run("SIGTERM");
    // Give shutdown a tick to enter drainApplication and reach the handler barrier.
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Peer API must still be open while the tracked handler is unsettled.
    expect(ref.ping()).toBe("pong");

    releaseHandler();
    const response = await responsePromise;
    expect(response.status).toBe(200);

    await shutdownPromise;
    expect(() => ref.ping()).toThrow(/while the process is closed/);
  });
});
