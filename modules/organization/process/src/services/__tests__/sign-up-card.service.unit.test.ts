/**
 * @vitest-environment node
 *
 * The card lane (ADR-228): every event for one person lands on one Slack message with one thread
 * line per event; replays, crashes and Slack outages leave it whole.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemorySignUpCardChannel } from "../../channels/memory/memory.sign-up-card.channel.ts";
import { OrganizationSignalsService } from "../organization-signals.service.ts";
import { SignUpCardService } from "../sign-up-card.service.ts";
import {
  JORDAN,
  START,
  aliasTry,
  allowed,
  cardWorld,
  companyCreated,
  companyHeld,
  shown,
} from "./support/sign-up-card-service-world.ts";

describe("SignUpCardService", () => {
  const world = cardWorld();

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("keeps one message per person, redrawn as held, with a thread line per event", async () => {
    await world.happen(allowed);
    world.now = START.add({ seconds: 20 });
    await world.happen(companyCreated);
    await world.happen(companyHeld);

    expect(world.channel.posted).toHaveLength(1);
    const [card] = world.channel.posted;
    expect(shown(card!.message)).toContain("⚠️ *Held* · jordan.mvx@acme.example");
    expect(shown(card!.message)).toContain("Email · acme52116 · fake pattern ×37");
    expect(card!.lines.map((line) => line.text)).toEqual(["Allowed", "Held"]);
    expect(new Set(world.sent.map((data) => data.cardKey)).size).toBe(1);
    expect(world.sent[0]?.cardKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(world.sent)).not.toContain(JORDAN);
    expect(JSON.stringify(world.sent)).not.toContain("acme52116");
    expect(JSON.stringify(world.sent)).not.toContain("user_jordan");
  });

  /** @scenario "A thread line shows its own time only when it was delivered late" */
  it("leads a line delivered late with the event's own time", async () => {
    world.now = START;
    await world.service.record(allowed);
    world.now = START.add({ minutes: 5 });
    for (const { tenantId: _, ...event } of world.sent) await world.service.sync({ event });

    const [line] = world.channel.posted[0]!.lines;
    expect(line?.text).toBe(
      `<!date^${START.epochMilliseconds / 1_000}^{date_short_pretty} at {time}|2026-12-08T17:15Z> Allowed`,
    );
  });

  /** @scenario "The same event twice leaves the same message and the same thread" */
  it("leaves the same message and thread when an event is delivered twice", async () => {
    await world.happen(allowed);
    const before = structuredClone(world.channel.posted);
    const calls = world.channel.calls;
    await world.replayLast();
    expect(world.channel.posted).toEqual(before);
    expect(world.channel.calls).toBe(calls);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("adopts the message and the line Slack already has after a crash before the save", async () => {
    world.cards.failSaveIn = 2;
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
    await world.replayLast();
    expect(world.channel.posted).toHaveLength(1);
    expect(world.channel.posted[0]!.lines).toHaveLength(1);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("looks only around the crashed attempt when it is retried hours later", async () => {
    // The save right after Slack's OK fails, as a crash there would leave it.
    world.channel.afterNextPost = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
    world.now = START.add({ hours: 3 });
    await world.replayLast();
    expect(world.channel.posted).toHaveLength(1);
    const search = world.channel.searches.at(-1)!;
    expect(search.since.epochMilliseconds).toBeLessThanOrEqual(START.epochMilliseconds);
    expect(search.until.epochMilliseconds).toBeGreaterThanOrEqual(START.epochMilliseconds);
    expect(search.until.since(search.since).total("minutes")).toBeLessThanOrEqual(15);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("looks for a crashed thread line only around its own attempt when retried hours later", async () => {
    // The save right after Slack's OK for the line fails, as a crash there would leave it.
    world.channel.afterNextLine = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
    world.now = START.add({ hours: 3 });
    await world.replayLast();
    expect(world.channel.posted[0]!.lines).toHaveLength(1);
    const search = world.channel.lineSearches.at(-1)!;
    expect(search.since.epochMilliseconds).toBeLessThanOrEqual(START.epochMilliseconds);
    expect(search.until.epochMilliseconds).toBeGreaterThanOrEqual(START.epochMilliseconds);
    expect(search.until.since(search.since).total("minutes")).toBeLessThanOrEqual(15);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("adopts a crashed line when a backdated refusal's line is posted before it", async () => {
    world.channel.afterNextLine = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
    world.now = START.add({ hours: 3 });
    await world.happen({
      email: JORDAN,
      event: {
        eventKey: "refused:email:invite_only:1",
        kind: "refused",
        door: "email",
        refusal: "invite_only",
        occurredAt: START.subtract({ hours: 1 }).epochMilliseconds,
      },
    });
    expect(world.channel.posted[0]!.lines).toHaveLength(2);
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("searches Slack for nothing before a card's first post, however old its row", async () => {
    await world.service.recordAccount({ userId: "user_jordan", email: JORDAN });
    for (const { tenantId: _, ...event } of world.sent) await world.service.sync({ event });
    world.now = START.add({ hours: 24 * 5 });
    await world.happen(allowed);
    expect(world.channel.posted).toHaveLength(1);
    expect(world.channel.searches).toEqual([]);
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("posts a deleted card again on retry when its first replacement post failed", async () => {
    await world.happen(allowed);
    world.channel.deleteMessage({ ts: world.channel.posted[0]!.ts });
    world.channel.failNextPost = true;
    const linked = {
      email: JORDAN,
      details: { userId: "user_jordan" },
      event: { eventKey: "linked:x", kind: "linked" as const },
    };
    await expect(world.happen(linked)).rejects.toMatchObject({ code: "test_slack_down" });
    await world.replayLast();
    expect(world.channel.posted).toHaveLength(1);
    expect(world.channel.posted[0]!.lines).toHaveLength(1);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("finds a thread line Slack already has after a crash right after posting it", async () => {
    await world.happen(allowed);
    world.cards.failSaveIn = 3;
    world.now = START.add({ seconds: 20 });
    await expect(world.happen(aliasTry)).rejects.toMatchObject({ code: "test_save_failed" });
    await world.replayLast();
    expect(world.channel.posted).toHaveLength(1);
    expect(
      world.channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, "")),
    ).toEqual(["Allowed", "Same inbox: jordan.mvx+lw1@acme.example"]);
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("throws for the queue to retry while Slack is down, then posts once", async () => {
    world.channel.outage = Object.assign(new Error("slack down"), { code: "test_slack_down" });
    await world.service.record(allowed);
    const { tenantId: _, ...event } = world.sent[0]!;
    await expect(world.service.sync({ event })).rejects.toMatchObject({ code: "test_slack_down" });
    world.channel.outage = null;
    await world.service.sync({ event });
    await world.service.sync({ event });
    expect(world.channel.posted).toHaveLength(1);
    expect(world.channel.posted[0]!.lines).toHaveLength(1);
  });

  /** @scenario "With no bot configured the same card goes through the webhook" */
  it("posts through the webhook on first show and on each verdict change, with no thread", async () => {
    world.channel = MemorySignUpCardChannel.create({ edits: false });
    world.service = world.build(world.channel);
    await world.happen(allowed);
    await world.happen(companyCreated);
    await world.happen(companyHeld);
    expect(world.channel.posted).toHaveLength(2);
    expect(shown(world.channel.posted[1]!.message)).toContain("*Held*");
    expect(world.channel.posted.flatMap((posted) => posted.lines)).toEqual([]);
  });

  /** @scenario "A second sign-up for the same inbox is a thread line, not a new card" */
  it("adds an alias try to the person's card, and opens one when the inbox has none", async () => {
    const riley = "riley.chen@mailbox.example";
    await world.happen({
      ...allowed,
      email: riley,
      details: { userId: "user_riley" },
      event: { ...allowed.event, eventKey: "screened:r1" },
    });
    await world.happen({
      email: "riley.chen+lw1@mailbox.example",
      details: { aliasEmail: "riley.chen+lw1@mailbox.example" },
      event: { eventKey: "alias:1", kind: "alias", door: "email" },
    });
    expect(world.channel.posted).toHaveLength(1);
    expect(shown(world.channel.posted[0]!.message)).toContain("riley.chen@mailbox.example");
    expect(shown(world.channel.posted[0]!.message)).toContain("1 alias try");
    expect(world.channel.posted[0]!.lines.at(-1)!.text).toContain(
      "Same inbox: riley.chen+lw1@mailbox.example",
    );

    await world.happen({
      email: "sam+2@acme.example",
      details: { aliasEmail: "sam+2@acme.example" },
      event: { eventKey: "alias:2", kind: "alias", door: "email" },
    });
    expect(world.channel.posted).toHaveLength(2);
  });

  /** @scenario "A new organisation is a chip and a thread line, not its own post" */
  /** @scenario "A join by invitation is a line on the person's card" */
  it("puts a new organisation and a join on the person's card, never a post of their own", async () => {
    const signals = OrganizationSignalsService.create({
      logger: createTestLogger().logger,
      cards: { record: (record) => world.happen(record) },
    });
    await world.happen(allowed);
    await signals.announceNewOrganization({
      userId: "user_jordan",
      userEmail: JORDAN,
      organizationId: "org_haddad",
      organizationName: "Haddad Labs",
    });
    await signals.announceJoin({
      userId: "user_jordan",
      userEmail: JORDAN,
      organizationId: "org_acme",
      organizationName: "ACME",
    });
    await signals.announceJoin({
      userId: "user_jordan",
      userEmail: JORDAN,
      organizationId: "org_acme",
      organizationName: "ACME",
    });

    expect(world.channel.posted).toHaveLength(1);
    expect(shown(world.channel.posted[0]!.message)).toContain(
      "Email · No warning signs · Haddad Labs",
    );
    expect(
      world.channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, "")),
    ).toEqual(["Allowed", "Company Haddad Labs", "Joined ACME"]);
    expect(JSON.stringify(world.sent)).not.toContain("Haddad");
    expect(JSON.stringify(world.sent)).not.toContain("org_acme");
    expect(JSON.stringify(world.sent)).not.toContain("user_jordan");
  });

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

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("posts a fresh card with its whole thread when the old message was deleted", async () => {
    await world.happen(allowed);
    world.channel.deleteMessage({ ts: world.channel.posted[0]!.ts });
    await world.happen(companyHeld);
    expect(world.channel.posted).toHaveLength(1);
    expect(shown(world.channel.posted[0]!.message)).toContain("*Held*");
    expect(
      world.channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, "")),
    ).toEqual(["Allowed", "Held"]);
  });

  /** @scenario "With no bot configured the same card goes through the webhook" */
  it("posts a card the webhook shows with no verdict, as it is drawn", async () => {
    world.channel = MemorySignUpCardChannel.create({ edits: false });
    world.service = world.build(world.channel);
    const signals = OrganizationSignalsService.create({
      logger: createTestLogger().logger,
      cards: { record: (record) => world.happen(record) },
    });
    await signals.announceJoin({
      userId: "user_sam",
      userEmail: "sam@acme.example",
      organizationId: "org_acme",
      organizationName: "ACME",
    });
    expect(world.channel.posted).toHaveLength(1);
    expect(shown(world.channel.posted[0]!.message)).toContain("*Allowed*");
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("adopts the fresh card it posted for a deleted message when the save after it failed", async () => {
    await world.happen(allowed);
    world.channel.deleteMessage({ ts: world.channel.posted[0]!.ts });
    // The save right after Slack accepted the replacement fails, as a crash there would leave it.
    world.channel.afterNextPost = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(companyHeld)).rejects.toMatchObject({ code: "test_save_failed" });
    expect(world.channel.posted).toHaveLength(1);
    const replacement = world.channel.posted[0]!.ts;
    await world.replayLast();
    expect(world.channel.posted.map((one) => one.ts)).toEqual([replacement]);
    expect(shown(world.channel.posted[0]!.message)).toContain("*Held*");
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("tries a failed send again in the request, and reports it when it fails twice", async () => {
    const { logger, lines } = createTestLogger();
    const errors = () => lines.filter((line) => line.level >= 50);
    let failures = 1;
    const quiet = SignUpCardService.create({
      cards: world.cards,
      channel: world.channel,
      blockedSignUps: world.blocked,
      appUrl: "https://app.langwatch.ai",
      now: () => world.now,
      logger,
    });
    quiet.connect({
      send: async (data) => {
        if (failures-- > 0) throw new Error("redis down");
        world.sent.push(data);
      },
    });
    await quiet.recordQuietly(aliasTry);
    expect(world.sent).toHaveLength(1);
    expect(errors()).toHaveLength(0);
    failures = 2;
    await quiet.recordQuietly({ ...aliasTry, event: { ...aliasTry.event, eventKey: "alias:j2" } });
    expect(errors()).toHaveLength(1);
    expect(lines.findLine("error", "A sign-up card event was not recorded")).toBeDefined();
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
