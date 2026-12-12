import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryGatewayVirtualKeyRepository } from "../memory.gateway-virtual-key.repository.ts";
import { memoryGatewayModelProvider, MemoryGatewayStore } from "../memory.gateway.store.ts";

describe("memory gateway row timestamps", () => {
  const raw = Temporal.Instant.from("2026-12-12T19:00:00.123987654Z");
  const expected = Temporal.Instant.from("2026-12-12T19:00:00.123Z");

  beforeEach(() => {
    vi.spyOn(Temporal.Now, "instant").mockReturnValue(raw);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** @scenario "A model provider's default timestamps have millisecond precision" */
  it("stores model provider defaults with Date precision", () => {
    const row = memoryGatewayModelProvider({
      id: "model_provider",
      name: "Provider",
      provider: "openai",
      organizationId: "org",
    });
    expect(row.createdAt.equals(expected)).toBe(true);
    expect(row.updatedAt.equals(expected)).toBe(true);
  });

  /** @scenario "Virtual-key usage stamps its row update at millisecond precision" */
  it("stores the clock-generated timestamp of a virtual-key update with Date precision", async () => {
    const keys = MemoryGatewayVirtualKeyRepository.create(MemoryGatewayStore.create());
    const key = await keys.create({
      id: "key",
      organizationId: "org",
      name: "Fixture",
      hashedSecret: "fixture-hash",
      displayPrefix: "lw_vk_",
      config: {},
      createdById: "user",
      scopes: [{ scopeType: "TEAM", scopeId: "team" }],
    });
    await keys.recordUsage(key.id, expected);

    const updated = await keys.findByIdGlobal(key.id);
    expect(updated?.lastUsedAt?.equals(expected)).toBe(true);
    expect(updated?.updatedAt.equals(expected)).toBe(true);
  });
});
