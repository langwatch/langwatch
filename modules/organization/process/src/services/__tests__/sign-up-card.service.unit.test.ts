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
    details: { userId: "user_jordan" },
    event: {
      eventKey: "screened:s1",
      kind: "screened",
      door: "email",
      decision: "allow",
      decidedBy: "score",
      signalIds: [],
      underReview: false,
    },
  };
  const companyCreated: SignUpCardRecord = {
    email: JORDAN,
    details: { companyName: "acme52116", userId: "user_jordan" },
    event: {
      eventKey: "company:lw",
      kind: "company",
      decision: "allow",
      decidedBy: "score",
      underReview: false,
    },
  };
  const aliasTry: SignUpCardRecord = {
    email: "jordan.mvx+lw1@acme.example",
    details: { aliasEmail: "jordan.mvx+lw1@acme.example" },
    event: { eventKey: "alias:j1", kind: "alias", door: "email" },
  };
  const companyHeld: SignUpCardRecord = {
    email: JORDAN,
    details: { companyName: "acme52116", userId: "user_jordan" },
    event: {
      eventKey: "company:lw:held",
      kind: "company",
      decision: "unsure",
      decidedBy: "series",
      underReview: true,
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
      "Held",
    ]);
    expect(new Set(sent.map((data) => data.cardKey)).size).toBe(1);
    expect(sent[0]?.cardKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(sent)).not.toContain(JORDAN);
    expect(JSON.stringify(sent)).not.toContain("acme52116");
    expect(JSON.stringify(sent)).not.toContain("user_jordan");
  });

  /** @scenario "The same event twice leaves the same message and the same thread" */
  it("leaves the same message and thread when an event is delivered twice", async () => {
    await happen(allowed);
    const before = structuredClone(channel.posted);
    const calls = channel.calls;
    await replayLast();
    expect(channel.posted).toEqual(before);
    expect(channel.calls).toBe(calls);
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
    await expect(happen(aliasTry)).rejects.toThrow("save failed");
    await replayLast();
    expect(channel.posted).toHaveLength(1);
    expect(channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, ""))).toEqual([
      "Allowed",
      "Same inbox: jordan.mvx+lw1@acme.example",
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
    const riley = "riley.chen@mailbox.example";
    await happen({
      ...allowed,
      email: riley,
      details: { userId: "user_riley" },
      event: { ...allowed.event, eventKey: "screened:r1" },
    });
    await happen({
      email: "riley.chen+lw1@mailbox.example",
      details: { aliasEmail: "riley.chen+lw1@mailbox.example" },
      event: { eventKey: "alias:1", kind: "alias", door: "email" },
    });
    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("riley.chen@mailbox.example");
    expect(shown(channel.posted[0]!.message)).toContain("1 alias try");
    expect(channel.posted[0]!.lines.at(-1)!.text).toContain(
      "Same inbox: riley.chen+lw1@mailbox.example",
    );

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
    expect(JSON.stringify(sent)).not.toContain("org_acme");
    expect(JSON.stringify(sent)).not.toContain("user_jordan");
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
      await service.recordBlocked({ blockId: "block_1", occurredAt: START.epochMilliseconds });
      for (const { tenantId: _, ...event } of sent.slice(before)) await service.sync({ event });
    };
    await run();
    await run();
    await service.recordBlocked({
      blockId: "block_gone",
      occurredAt: START.subtract({ hours: 25 }).epochMilliseconds,
    });

    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("⛔ *Refused* · sam@acme.example");
    expect(shown(channel.posted[0]!.message)).toContain(
      "Passkey · Failed the human check · No account",
    );
    expect(channel.posted[0]!.lines).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("sam@acme.example");
  });

  /** Nothing of the person is left: each row is a tombstone with no address and no details. */
  const tombstonesOnly = () =>
    [...cards.rows.values()].every(
      (row) => row.erased && row.email === "" && Object.keys(row.details).length === 0,
    );

  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("deletes an erased person's card and sweeps cards older than 90 days", async () => {
    await happen(allowed);
    await service.eraseForPerson({ userId: "user_jordan", email: null });
    expect(tombstonesOnly()).toBe(true);
    await service.recordRefusal({
      email: "holder+2@mailbox.example",
      door: "email",
      verdict: {
        allowed: false,
        reason: "inbox_taken",
        holderEmail: "holder@mailbox.example",
        holderUserId: "user_holder",
      },
    });
    for (const { tenantId: _, ...event } of sent.slice(-1)) await service.sync({ event });
    await service.eraseForPerson({ userId: "user_holder", email: null });
    expect(tombstonesOnly()).toBe(true);
    const attempts = MemorySignUpAttemptRepository.create();
    service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
    await happen({
      ...allowed,
      details: {},
      event: { ...allowed.event, eventKey: "screened:s9" },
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
    expect(tombstonesOnly()).toBe(true);
    await happen({
      ...allowed,
      email: "old@acme.example",
      details: { userId: "user_old" },
      event: { ...allowed.event, eventKey: "screened:o1" },
    });
    now = START.add({ hours: 24 * 91 });
    await service.sweep();
    expect(cards.rows.size).toBe(0);
  });
  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("never brings an erased person's card back from a late event or a late lane run", async () => {
    await happen(allowed);
    await service.record(companyHeld);
    const late = sent.at(-1)!;
    await service.eraseForPerson({ userId: "user_jordan", email: null });
    const { tenantId: _, ...event } = late;
    const calls = channel.calls;
    await service.sync({ event });
    const before = sent.length;
    await happen(aliasTry);
    await happen({
      ...allowed,
      email: "jordan.new@acme.example",
      event: { ...allowed.event, eventKey: "screened:s2" },
    });
    expect(sent).toHaveLength(before);
    expect(channel.calls).toBe(calls);
    expect(tombstonesOnly()).toBe(true);
  });

  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("links a new account to the refusal card its address already has, so erasing it finds the card", async () => {
    await happen({
      email: "sam@acme.example",
      event: {
        eventKey: "refused:email:invite_only:1",
        kind: "refused",
        door: "email",
        refusal: "invite_only",
      },
    });
    const before = sent.length;
    await service.recordAccount({ userId: "user_sam", email: "sam+work@acme.example" });
    for (const { tenantId: _, ...event } of sent.slice(before)) await service.sync({ event });
    await service.recordAccount({ userId: "user_new", email: "new@acme.example" });
    expect(cards.rows.size).toBe(1);

    await service.eraseForPerson({ userId: "user_sam", email: null });
    expect(tombstonesOnly()).toBe(true);
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("shows the account button once the door links the account to a watch refusal", async () => {
    const attempts = MemorySignUpAttemptRepository.create();
    service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
    await attempts.create({
      row: {
        screeningId: "s5",
        email: JORDAN,
        name: null,
        door: "email",
        decision: "refuse",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        userId: null,
        createdAt: START,
      },
    });
    await happen({
      email: JORDAN,
      event: {
        eventKey: "screened:s5",
        kind: "screened",
        door: "email",
        decision: "refuse",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        mode: "watch",
      },
    });
    expect(shown(channel.posted[0]!.message)).toContain("Would be refused");
    expect(shown(channel.posted[0]!.message)).not.toContain("/ops/users");
    const before = sent.length;
    await service.recordLinked({ screeningId: "s5", userId: "user_jordan" });
    for (const { tenantId: _, ...event } of sent.slice(before)) await service.sync({ event });
    expect(shown(channel.posted[0]!.message)).toContain("/ops/users?q=user_jordan");
    expect(JSON.stringify(sent)).not.toContain("user_jordan");
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("posts a fresh card with its whole thread when the old message was deleted", async () => {
    await happen(allowed);
    channel.deleteMessage({ ts: channel.posted[0]!.ts });
    await happen(companyHeld);
    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("*Held*");
    expect(channel.posted[0]!.lines.map((line) => line.text.replace(/^<[^>]+> /, ""))).toEqual([
      "Allowed",
      "Held",
    ]);
  });

  /** @scenario "With no bot configured the same card goes through the webhook" */
  it("posts a card the webhook shows with no verdict, as it is drawn", async () => {
    channel = MemorySignUpCardChannel.create({ edits: false });
    service = build(channel);
    const signals = OrganizationSignalsService.create({
      logger: createTestLogger().logger,
      cards: { record: (record) => happen(record) },
    });
    await signals.announceJoin({
      userId: "user_sam",
      userEmail: "sam@acme.example",
      organizationId: "org_acme",
      organizationName: "ACME",
    });
    expect(channel.posted).toHaveLength(1);
    expect(shown(channel.posted[0]!.message)).toContain("*Allowed*");
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("posts one digest when it runs twice before the card lanes mark the held cards", async () => {
    for (let index = 0; index < 12; index++) {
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
    await service.digest();
    await service.digest();
    expect(channel.posted).toHaveLength(11);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("marks a card digested again when a later flood holds it once more", async () => {
    const refuse = (index: number, round: number) =>
      happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}:${round}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
        },
      });
    for (let index = 0; index < 13; index++) await refuse(index, 1);
    await digestAndRunLanes();
    await refuse(12, 2);
    const announcementOf = () =>
      [...cards.rows.values()].find((row) => row.email === "bot12@trash-mail.example")?.state
        ?.announcement;
    expect(announcementOf()).toBe("held");
    await digestAndRunLanes();
    expect(announcementOf()).toBe("digest");
  });

  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("keeps no details a late request writes onto a card erased since it was claimed", async () => {
    await happen(allowed);
    const [row] = [...cards.rows.values()];
    await service.eraseForPerson({ userId: "user_jordan", email: null });
    await cards.keepDetails({
      cardKey: row!.cardKey,
      eventKey: "late",
      details: { email: JORDAN },
    });
    expect(tombstonesOnly()).toBe(true);
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("tries a failed send again in the request, and reports it when it fails twice", async () => {
    const errors: unknown[] = [];
    let failures = 1;
    const quiet = SignUpCardService.create({
      cards,
      channel,
      blockedSignUps: blocked,
      appUrl: "https://app.langwatch.ai",
      now: () => now,
      logger: { warn: () => {}, error: (...args: unknown[]) => void errors.push(args) },
    });
    quiet.connect({
      send: async (data) => {
        if (failures-- > 0) throw new Error("redis down");
        sent.push(data);
      },
    });
    await quiet.recordQuietly(aliasTry);
    expect(sent).toHaveLength(1);
    expect(errors).toHaveLength(0);
    failures = 2;
    await quiet.recordQuietly({ ...aliasTry, event: { ...aliasTry.event, eventKey: "alias:j2" } });
    expect(errors).toHaveLength(1);
  });

  /** @scenario "A rate limit or a failed human check reaches the person's card" */
  it("retries a blocked sign-up whose address is not readable yet, and drops one past 24 hours", async () => {
    await expect(
      service.recordBlocked({ blockId: "block_late", occurredAt: START.epochMilliseconds }),
    ).rejects.toThrow("not readable");
    await service.recordBlocked({
      blockId: "block_old",
      occurredAt: START.subtract({ hours: 25 }).epochMilliseconds,
    });
    expect(sent).toHaveLength(0);
  });
});

export type { SignUpCardEventRecordedData };
