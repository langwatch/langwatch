/**
 * @vitest-environment node
 * What the Langy session-key sweep may touch, on real key rows.
 * Spec: modules/api-key/specs/api-key.feature
 */
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LangySessionKeyReapService } from "../langy-session-key-reap.service.ts";
import { type SystemKeysOverMemory, systemKeysOverMemory } from "./system-keys.fixture.ts";

const NOW = Temporal.Instant.from("2026-01-01T00:00:00.000Z");
// Written out rather than read from the constant the service passes: a sweep pointed at another
// name has to fail here.
const NAME = "Langy session";

describe("the Langy session key sweep", () => {
  let world: SystemKeysOverMemory;

  beforeEach(async () => {
    world = await systemKeysOverMemory();
  });
  afterEach(() => world.stop());

  /** @scenario "The sweep retires elapsed Langy session keys" */
  it("revokes its own elapsed keys as of the instant it read once, and counts them", async () => {
    const elapsed = [
      await world.key({ name: NAME, expiresAt: NOW.subtract({ hours: 1 }) }),
      await world.key({ name: NAME, expiresAt: NOW }),
    ];
    const left = [
      await world.key({ name: NAME, expiresAt: NOW.add({ seconds: 1 }) }),
      await world.key({ name: NAME }),
      await world.key({ name: "Agent sandbox run", expiresAt: NOW.subtract({ hours: 1 }) }),
    ];
    const ticks = [NOW, NOW.add({ hours: 2 })];

    const count = await LangySessionKeyReapService.create({
      sweep: world.app,
      now: () => ticks.shift()!,
    }).reap();

    expect(count).toBe(2);
    for (const key of elapsed) {
      expect((await world.revokedAt(key))?.getTime()).toBe(NOW.epochMilliseconds);
    }
    for (const key of left) expect(await world.revokedAt(key)).toBeNull();
  });
});
