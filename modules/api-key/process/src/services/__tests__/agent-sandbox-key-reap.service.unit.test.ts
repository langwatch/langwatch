/**
 * @vitest-environment node
 * What the agent-sandbox sweep may touch, on real key rows.
 * Spec: modules/api-key/specs/api-key.feature
 */
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentSandboxKeyReapService } from "../agent-sandbox-key-reap.service.ts";
import { type SystemKeysOverMemory, systemKeysOverMemory } from "./system-keys.fixture.ts";

const NOW = Temporal.Instant.from("2026-01-01T00:00:00.000Z");
// Written out rather than read from the constant the service passes: a sweep pointed at another
// name has to fail here.
const NAME = "Agent sandbox run";

describe("the agent sandbox key sweep", () => {
  let world: SystemKeysOverMemory;

  beforeEach(async () => {
    world = await systemKeysOverMemory();
  });
  afterEach(() => world.stop());

  /** @scenario "The sandbox sweep revokes only elapsed sandbox keys" */
  /** @scenario "A key whose lifetime has passed is retired" */
  /** @scenario "The sandbox sweep reports how many keys it retired" */
  it("revokes its own elapsed keys as of the instant it read once, and counts them", async () => {
    const elapsed = [
      await world.key({ name: NAME, expiresAt: NOW.subtract({ hours: 1 }) }),
      await world.key({ name: NAME, expiresAt: NOW }),
    ];
    const left = [
      await world.key({ name: NAME, expiresAt: NOW.add({ seconds: 1 }) }),
      await world.key({ name: NAME }),
      await world.key({ name: "Langy session", expiresAt: NOW.subtract({ hours: 1 }) }),
    ];
    const ticks = [NOW, NOW.add({ hours: 2 })];

    const count = await AgentSandboxKeyReapService.create({
      sweep: world.app,
      now: () => ticks.shift()!,
    }).reap();

    expect(count).toBe(2);
    for (const key of elapsed) {
      expect((await world.revokedAt(key))?.getTime()).toBe(NOW.epochMilliseconds);
    }
    for (const key of left) expect(await world.revokedAt(key)).toBeNull();
  });

  describe("given no caller-supplied clock", () => {
    it("reads the wall clock at the moment it sweeps", async () => {
      const elapsed = await world.key({ name: NAME, expiresAt: world.anHourAgo() });
      const live = await world.key({ name: NAME, expiresAt: world.inAnHour() });

      await expect(AgentSandboxKeyReapService.create({ sweep: world.app }).reap()).resolves.toBe(1);

      expect(await world.revokedAt(elapsed)).not.toBeNull();
      expect(await world.revokedAt(live)).toBeNull();
    });
  });
});
