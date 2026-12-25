/** @see specs/observability/ai-error-content.feature */
import { EventEmitter } from "node:events";

import type * as observabilityModule from "@langwatch/observability";
import type IORedis from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryBroadcastTenantRateLimiterRepository } from "../../memory/memory.broadcast-tenant-rate-limiter.repository.ts";
import { RedisBroadcastRepository } from "../redis.broadcast.repository.ts";

/** The application's logger with its filter, at a level that writes every line. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "debug" }) };
});

const MARKER = "zq7marka";

/** One connection whose publish is refused, and the subscriber it duplicates into. */
function refusingRedis() {
  const subscriber = Object.assign(new EventEmitter(), {
    subscribe: (...args: unknown[]) => {
      (args.at(-1) as (error: null, count: number) => void)(null, args.length - 1);
      return Promise.resolve();
    },
    quit: () => Promise.resolve("OK"),
    disconnect: () => undefined,
  });
  const redis = {
    publish: () =>
      Promise.reject(new Error("READONLY You can't write against a read only replica")),
    duplicate: () => subscriber,
  } as unknown as IORedis;
  return { redis, subscriber };
}

describe("RedisBroadcastRepository", () => {
  let stdout: { mock: { calls: unknown[][] } };
  let repository: RedisBroadcastRepository;
  let subscriber: EventEmitter;

  beforeEach(async () => {
    stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const connection = refusingRedis();
    subscriber = connection.subscriber;
    repository = RedisBroadcastRepository.create(connection.redis, {
      sender: MemoryBroadcastTenantRateLimiterRepository.create(),
      subscriber: MemoryBroadcastTenantRateLimiterRepository.create(),
    });
    await repository.start();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await repository.close();
  });

  const written = () => stdout.mock.calls.map(([chunk]) => String(chunk)).join("");

  /** @scenario "Text that arrived from outside is logged by its length" */
  it("logs a refused publish by the event's length", async () => {
    await repository.broadcastToTenant("project-1", JSON.stringify({ said: MARKER }));

    expect(written()).toContain("Failed to publish SSE event to Redis");
    expect(written()).toContain('"eventLength":19');
    expect(written()).not.toContain(MARKER);
  });

  /** @scenario "Text that arrived from outside is logged by its length" */
  it("logs a message it cannot read, and one it relays, without the message", () => {
    subscriber.emit("message", "broadcast:trace_updated", `{${MARKER}`);
    subscriber.emit(
      "message",
      "broadcast:trace_updated",
      JSON.stringify({ tenantId: "project-1", event: MARKER }),
    );

    expect(written()).toContain("Failed to parse SSE broadcast message");
    expect(written()).toContain("Received SSE broadcast via Redis");
    expect(written()).not.toContain(MARKER);
  });
});
