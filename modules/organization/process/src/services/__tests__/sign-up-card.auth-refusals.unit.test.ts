/**
 * @vitest-environment node
 *
 * Auth's own refusals on the person's card (ADR-228): read once by block id, one line per reason
 * per ten minutes, and a block whose address auth has not written yet retried.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { START, cardWorld, shown } from "./support/sign-up-card-service-world.ts";

describe("SignUpCardService with auth's refusals", () => {
  const world = cardWorld();

  /** @scenario "A rate limit or a failed human check reaches the person's card" */
  it("puts auth's own refusal on the person's card once, read by its block id", async () => {
    world.blocked.kept.set("block_1", {
      email: "sam@acme.example",
      reason: "challenge_failed",
      door: "passkey",
      country: null,
      occurredAt: START.epochMilliseconds,
    });
    const run = async () => {
      const before = world.sent.length;
      await world.service.recordBlocked({
        blockId: "block_1",
        occurredAt: START.epochMilliseconds,
      });
      for (const { tenantId: _, ...event } of world.sent.slice(before))
        await world.service.sync({ event });
    };
    await run();
    await run();
    await world.service.recordBlocked({
      blockId: "block_gone",
      occurredAt: START.subtract({ hours: 25 }).epochMilliseconds,
    });

    expect(world.channel.posted).toHaveLength(1);
    expect(shown(world.channel.posted[0]!.message)).toContain("⛔ *Refused* · sam@acme.example");
    expect(shown(world.channel.posted[0]!.message)).toContain(
      "Passkey · Failed the human check · No account",
    );
    expect(world.channel.posted[0]!.lines).toHaveLength(1);
    expect(JSON.stringify(world.sent)).not.toContain("sam@acme.example");
  });

  /** @scenario "A rate limit or a failed human check reaches the person's card" */
  it("keeps one line for the same refusal repeated within ten minutes, a new one after", async () => {
    const refuse = async ({ blockId, at }: { blockId: string; at: Instant }) => {
      world.blocked.kept.set(blockId, {
        email: "sam@acme.example",
        reason: "caller_rate_limited",
        door: "email",
        country: null,
        occurredAt: at.epochMilliseconds,
      });
      const before = world.sent.length;
      await world.service.recordBlocked({ blockId, occurredAt: at.epochMilliseconds });
      for (const { tenantId: _, ...event } of world.sent.slice(before))
        await world.service.sync({ event });
    };
    for (const [index, seconds] of [0, 30, 90, 240].entries()) {
      await refuse({ blockId: `block_${index}`, at: START.add({ seconds }) });
    }
    await refuse({ blockId: "block_later", at: START.add({ minutes: 11 }) });

    expect(new Set(world.sent.map((data) => data.eventKey)).size).toBe(2);
    expect(world.channel.posted[0]!.lines).toHaveLength(2);
  });

  /** @scenario "A rate limit or a failed human check reaches the person's card" */
  it("retries a blocked sign-up whose address is not readable yet, and drops one past 24 hours", async () => {
    await expect(
      world.service.recordBlocked({ blockId: "block_late", occurredAt: START.epochMilliseconds }),
    ).rejects.toMatchObject({ code: "sign_up_card_blocked_not_readable" });
    await world.service.recordBlocked({
      blockId: "block_old",
      occurredAt: START.subtract({ hours: 25 }).epochMilliseconds,
    });
    expect(world.sent).toHaveLength(0);
  });
});
