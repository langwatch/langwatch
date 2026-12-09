/**
 * @vitest-environment node
 *
 * The card lane (ADR-228): every event for one person lands on one Slack message, drawn from the
 * stored state, with one thread line per event; replays, crashes and Slack outages leave it whole.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal, type Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryBlockedSignUpChannel } from "../../channels/memory/memory.blocked-sign-up.channel.ts";
import { MemorySignUpCardChannel } from "../../channels/memory/memory.sign-up-card.channel.ts";
import type { RecordSignUpCardEventCommandData } from "../../eventing/sign-up-card.events.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpCardRepository } from "../../repositories/memory/memory.sign-up-card.repository.ts";
import { OrganizationSignalsService } from "../organization-signals.service.ts";
import { SignUpCardService, type SignUpCardRecord } from "../sign-up-card.service.ts";

const START = Temporal.Instant.from("2026-12-08T17:15:00Z");
const JORDAN = "jordan.mvx@acme.example";

/** The text a posted coloured card shows: its two lines and its buttons. */
function shown(message: { blocks: unknown[] }): string {
  return JSON.stringify(message.blocks);
}

describe("SignUpCardService", () => {
  let cards: MemorySignUpCardRepository;
  let channel: MemorySignUpCardChannel;
  let blocked: MemoryBlockedSignUpChannel;
  let sent: RecordSignUpCardEventCommandData[];
  let now: Instant;
  let service: SignUpCardService;

  const build = (slack: MemorySignUpCardChannel | undefined) => {
    const built = SignUpCardService.create({
      cards,
      channel: slack,
      blockedSignUps: blocked,
      appUrl: "https://app.langwatch.ai",
      now: () => now,
      logger: createTestLogger().logger,
    });
    built.connect({
      send: async (data) => {
        sent.push(data);
      },
    });
    return built;
  };

  /** Records then runs the lane for every command sent, as the worker would. */
  async function happen(record: SignUpCardRecord): Promise<void> {
    const before = sent.length;
    await service.record(record);
    for (const data of sent.slice(before)) {
      const { tenantId: _, ...event } = data;
      await service.sync({ event });
    }
  }

  /** The digest, then each card's own lane marking it, as the worker would run them. */
  async function digestAndRunLanes(): Promise<void> {
    const before = sent.length;
    await service.digest();
    for (const { tenantId: _, ...event } of sent.slice(before)) await service.sync({ event });
  }

  async function replayLast(): Promise<void> {
    const { tenantId: _, ...event } = sent.at(-1)!;
    await service.sync({ event });
  }

  const allowed: SignUpCardRecord = {
    email: JORDAN,
    event: {
      eventKey: "screened:s1",
      kind: "screened",
      door: "email",
      decision: "allow",
      decidedBy: "score",
      signalIds: [],
      underReview: false,
      userId: "user_jordan",
      screeningId: "s1",
    },
  };
  const companyCreated: SignUpCardRecord = {
    email: JORDAN,
    details: { companyName: "acme52116" },
    event: {
      eventKey: "company:lw",
      kind: "company",
      decision: "allow",
      decidedBy: "score",
      underReview: false,
      userId: "user_jordan",
    },
  };
  const companyHeld: SignUpCardRecord = {
    email: JORDAN,
    details: { companyName: "acme52116" },
    event: {
      eventKey: "company:lw:held",
      kind: "company",
      decision: "unsure",
      decidedBy: "series",
      underReview: true,
      userId: "user_jordan",
      companySeriesCount: 37,
    },
  };

  beforeEach(() => {
    cards = MemorySignUpCardRepository.create();
    channel = MemorySignUpCardChannel.create();
    blocked = MemoryBlockedSignUpChannel.create();
    sent = [];
    now = START;
    service = build(channel);
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("keeps one message per person, redrawn as held, with a thread line per event", async () => {
    await happen(allowed);
    now = START.add({ seconds: 20 });
    await happen(companyCreated);
    await happen(companyHeld);

    expect(channel.posted).toHaveLength(1);
    const [card] = channel.posted;
    expect(shown(card!.message)).toContain("⚠️ *Held* · jordan.mvx@acme.example");
    expect(shown(card!.message)).toContain("Email · acme52116 · fake pattern ×37");
    expect(card!.lines.map((line) => line.text.replace(/^<[^>]+> /, ""))).toEqual([
      "Allowed",
      "Company acme52116",
      "Held",
    ]);
    expect(new Set(sent.map((data) => data.cardKey)).size).toBe(1);
    expect(sent[0]?.cardKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(sent)).not.toContain(JORDAN);
    expect(JSON.stringify(sent)).not.toContain("acme52116");
  });

  /** @scenario "The same event twice leaves the same message and the same thread" */
  it("leaves the same message and thread when an event is delivered twice", async () => {
    await happen(allowed);
    const before = structuredClone(channel.posted);
    await replayLast();
    expect(channel.posted).toEqual(before);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("adopts the message and the line Slack already has after a crash before the save", async () => {
    cards.failNextSave = true;
    await expect(happen(allowed)).rejects.toThrow("save failed");
    await replayLast();
    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]!.lines).toHaveLength(1);
  });

  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("finds a thread line Slack already has after a crash right after posting it", async () => {
    await happen(allowed);
    cards.failSaveIn = 3;
    now = START.add({ seconds: 20 });
    await expect(happen(companyCreated)).rejects.toThrow("save failed");
    await replayLast();
    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, ""))).toEqual([
      "Allowed",
      "Company acme52116",
    ]);
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("throws for the queue to retry while Slack is down, then posts once", async () => {
    channel.outage = new Error("slack down");
    await service.record(allowed);
    const { tenantId: _, ...event } = sent[0]!;
    await expect(service.sync({ event })).rejects.toThrow("slack down");
    channel.outage = null;
    await service.sync({ event });
    await service.sync({ event });
    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]!.lines).toHaveLength(1);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("holds refusals past 10 in 15 minutes for one digest with no address", async () => {
    for (let index = 0; index < 13; index++) {
      await happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
        },
      });
    }
    expect(channel.posted).toHaveLength(10);
    await replayLast();
    expect(channel.posted).toHaveLength(10);
    await digestAndRunLanes();
    expect(channel.posted).toHaveLength(11);
    expect(shown(channel.posted[10]!.message)).toContain("Trash email ×3");
    expect(shown(channel.posted[10]!.message)).not.toContain("trash-mail");
    await digestAndRunLanes();
    expect(channel.posted).toHaveLength(11);
  });

  /** @scenario "With no bot configured the same card goes through the webhook" */
  it("posts through the webhook on first show and on each verdict change, with no thread", async () => {
    channel = MemorySignUpCardChannel.create({ edits: false });
    service = build(channel);
    await happen(allowed);
    await happen(companyCreated);
    await happen(companyHeld);
    expect(channel.posted).toHaveLength(2);
    expect(shown(channel.posted[1]!.message)).toContain("*Held*");
    expect(channel.posted.flatMap((posted) => posted.lines)).toEqual([]);
  });

  /** @scenario "A second sign-up for the same inbox is a thread line, not a new card" */
  it("adds an alias try to the person's card, and opens one when the inbox has none", async () => {
    const riley = "riley.chen@gmail.com";
    await happen({
      ...allowed,
      email: riley,
      event: { ...allowed.event, eventKey: "screened:r1", userId: "user_riley" },
    });
    await happen({
      email: "riley.chen+lw1@gmail.com",
      details: { aliasEmail: "riley.chen+lw1@gmail.com" },
      event: { eventKey: "alias:1", kind: "alias", door: "email" },
    });
    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("riley.chen@gmail.com");
    expect(shown(channel.posted[0]!.message)).toContain("1 alias try");
    expect(channel.posted[0]!.lines.at(-1)!.text).toContain("Same inbox: riley.chen+lw1@gmail.com");

    await happen({
      email: "sam+2@acme.example",
      details: { aliasEmail: "sam+2@acme.example" },
      event: { eventKey: "alias:2", kind: "alias", door: "email" },
    });
    expect(channel.posted).toHaveLength(2);
  });

  /** @scenario "A new organisation is a chip and a thread line, not its own post" */
  /** @scenario "A join by invitation is a line on the person's card" */
  it("puts a new organisation and a join on the person's card, never a post of their own", async () => {
    const signals = OrganizationSignalsService.create({
      logger: createTestLogger().logger,
      cards: { record: (record) => happen(record) },
    });
    await happen(allowed);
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

    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("Email · No warning signs · Haddad Labs");
    expect(channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, ""))).toEqual([
      "Allowed",
      "Company Haddad Labs",
      "Joined ACME",
    ]);
    expect(JSON.stringify(sent)).not.toContain("Haddad");
  });

  /** @scenario "A rate limit or a failed human check reaches the person's card" */
  it("puts auth's own refusal on the person's card once, read by its block id", async () => {
    blocked.kept.set("block_1", {
      email: "sam@acme.example",
      reason: "challenge_failed",
      door: "passkey",
      country: null,
      occurredAt: START.epochMilliseconds,
    });
    const run = async () => {
      const before = sent.length;
      await service.recordBlocked({ blockId: "block_1" });
      for (const { tenantId: _, ...event } of sent.slice(before)) await service.sync({ event });
    };
    await run();
    await run();
    await service.recordBlocked({ blockId: "block_gone" });

    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("⛔ *Refused* · sam@acme.example");
    expect(shown(channel.posted[0]!.message)).toContain(
      "Passkey · Failed the human check · No account",
    );
    expect(channel.posted[0]!.lines).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("sam@acme.example");
  });

  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("deletes an erased person's card and sweeps cards older than 90 days", async () => {
    await happen(allowed);
    await service.eraseForPerson({ userId: "user_jordan", email: null });
    expect(cards.rows.size).toBe(0);
    await service.recordRefusal({
      email: "holder+2@gmail.com",
      door: "email",
      verdict: {
        allowed: false,
        reason: "inbox_taken",
        holderEmail: "holder@gmail.com",
        holderUserId: "user_holder",
      },
    });
    for (const { tenantId: _, ...event } of sent.slice(-1)) await service.sync({ event });
    await service.eraseForPerson({ userId: "user_holder", email: null });
    expect(cards.rows.size).toBe(0);
    const attempts = MemorySignUpAttemptRepository.create();
    service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
    await happen({
      ...allowed,
      event: { ...allowed.event, eventKey: "screened:s9", userId: undefined },
    });
    await attempts.create({
      row: {
        screeningId: "s9",
        email: JORDAN,
        name: null,
        door: "email",
        decision: "allow",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        userId: "user_late",
        createdAt: START,
      },
    });
    await service.eraseForPerson({ userId: "user_late", email: null });
    expect(cards.rows.size).toBe(0);
    await happen({
      ...allowed,
      email: "old@acme.example",
      event: { ...allowed.event, eventKey: "screened:o1", userId: "user_old" },
    });
    now = START.add({ hours: 24 * 91 });
    expect(await service.sweep()).toBe(1);
  });
});

export type { SignUpCardEventRecordedData };
