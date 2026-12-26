/** @see specs/observability/ai-error-content.feature */
import { EventEmitter } from "node:events";

import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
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

/** One connection whose publish is refused, and the emitter its subscriber hears messages from. */
function refusingRedis() {
  const messages = new EventEmitter();
  const subscriber: IORedis = createApiFixture<IORedis>({
    on: (event: string | symbol, handler: Parameters<EventEmitter["on"]>[1]) => {
      messages.on(event, handler);
      return subscriber;
    },
    subscribe: async (...args: unknown[]) => {
      (args.at(-1) as (error: null, count: number) => void)(null, args.length - 1);
      return args.length - 1;
    },
    quit: async () => "OK" as const,
    disconnect: () => undefined,
  });
  const redis = createApiFixture<IORedis>({
    publish: () =>
      Promise.reject(new Error("READONLY You can't write against a read only replica")),
    duplicate: () => subscriber,
  });
  return { redis, messages };
}

describe("RedisBroadcastRepository", () => {
  let stdout: { mock: { calls: unknown[][] } };
  let repository: RedisBroadcastRepository;
  let messages: EventEmitter;

  beforeEach(async () => {
    stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const connection = refusingRedis();
    messages = connection.messages;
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
    const delivered = vi.fn();
    repository.getTenantEmitter("project-1").on("trace_updated", delivered);
    await repository.broadcastToTenant("project-1", JSON.stringify({ said: MARKER }));

    expect(written()).toContain("Failed to publish SSE event to Redis");
    expect(written()).toContain('"eventLength":19');
    expect(delivered).toHaveBeenCalledOnce();
    expect(written()).not.toContain(MARKER);
  });

  /** @scenario "Text that arrived from outside is logged by its length" */
  it("logs a message it cannot read, and one it relays, without the message", () => {
    const delivered = vi.fn();
    repository.getTenantEmitter("project-1").on("trace_updated", delivered);
    messages.emit("message", "broadcast:trace_updated", `{${MARKER}`);
    messages.emit(
      "message",
      "broadcast:trace_updated",
      JSON.stringify({ tenantId: "project-1", event: MARKER }),
    );

    expect(written()).toContain("Failed to parse SSE broadcast message");
    expect(written()).toContain("Received SSE broadcast via Redis");
    expect(delivered).toHaveBeenCalledOnce();
    expect(written()).not.toContain(MARKER);
  });
});
