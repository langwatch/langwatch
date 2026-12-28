/**
 * @vitest-environment node
 *
 * The card lane's flood control (ADR-228): past 10 refusals in 15 minutes the rest wait for one
 * digest.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it, vi } from "vitest";

import { SignUpCardService } from "../sign-up-card.service.ts";
import { START, aliasTry, cardWorld, shown } from "./support/sign-up-card-service-world.ts";

describe("SignUpCardService digest", () => {
  const world = cardWorld();

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("holds refusals past 10 in 15 minutes for one digest with no address", async () => {
    for (let index = 0; index < 13; index++) {
      await world.happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
        },
      });
    }
    expect(world.channel.posted).toHaveLength(10);
    await world.replayLast();
    expect(world.channel.posted).toHaveLength(10);
    await world.digestAndRunLanes();
    expect(world.channel.posted).toHaveLength(11);
    expect(shown(world.channel.posted[10]!.message)).toContain("Trash email ×3");
    expect(shown(world.channel.posted[10]!.message)).not.toContain("trash-mail");
    await world.digestAndRunLanes();
    expect(world.channel.posted).toHaveLength(11);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("posts one digest when it runs twice before the card lanes mark the held cards", async () => {
    for (let index = 0; index < 12; index++) {
      await world.happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
        },
      });
    }
    await world.service.digest();
    await world.service.digest();
    expect(world.channel.posted).toHaveLength(11);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("marks a card digested again when a later flood holds it once more", async () => {
    const refuse = (index: number, round: number) =>
      world.happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}:${round}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
        },
      });
    for (let index = 0; index < 13; index++) await refuse(index, 1);
    await world.digestAndRunLanes();
    await refuse(12, 2);
    const announcementOf = () =>
      [...world.cards.rows.values()].find((row) => row.email === "bot12@trash-mail.example")?.state
        ?.announcement;
    expect(announcementOf()).toBe("held");
    await world.digestAndRunLanes();
    expect(announcementOf()).toBe("digest");
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts a card digested yesterday when it is refused again in today's flood", async () => {
    const refuse = (index: number, round: number) =>
      world.happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}:${round}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
          occurredAt: world.now.epochMilliseconds,
        },
      });
    // Yesterday: 10 world.cards shown, 13 more held and digested.
    for (let index = 0; index < 23; index++) await refuse(index, 1);
    await world.digestAndRunLanes();
    const posted = world.channel.posted.length;
    world.now = START.add({ hours: 24 });
    // Today the 13 digested addresses come back: 10 world.cards post, the rest wait for a digest.
    for (let index = 10; index < 23; index++) await refuse(index, 2);
    expect(world.channel.posted.length - posted).toBe(10);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("gives a new hold of the same cards its own digest within the hour", async () => {
    const refuse = (index: number, round: number) =>
      world.happen({
        email: `bot${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:${index}:${round}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
          occurredAt: world.now.epochMilliseconds,
        },
      });
    for (let index = 0; index < 13; index++) await refuse(index, 1);
    await world.digestAndRunLanes();
    const digests = world.channel.posted.length;
    world.now = START.add({ minutes: 20 });
    for (let index = 0; index < 10; index++) await refuse(100 + index, 1);
    for (let index = 10; index < 13; index++) await refuse(index, 2);
    await world.digestAndRunLanes();
    expect(world.channel.posted.length - digests).toBe(11);
    const stuck = [...world.cards.rows.values()].filter(
      (row) => row.state?.announcement === "held",
    );
    expect(stuck).toEqual([]);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("holds a flood whose refusals arrive late, by when the cards were shown", async () => {
    world.now = START.add({ minutes: 20 });
    for (let index = 0; index < 13; index++) {
      await world.happen({
        email: `late${index}@trash-mail.example`,
        event: {
          eventKey: `refused:email:disposable_email:late${index}`,
          kind: "refused",
          door: "email",
          refusal: "disposable_email",
          occurredAt: START.epochMilliseconds,
        },
      });
    }
    expect(world.channel.posted).toHaveLength(10);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("still posts the digest when an unsent event keeps failing to send", async () => {
    let down = true;
    const quiet = SignUpCardService.create({
      cards: world.cards,
      channel: world.channel,
      blockedSignUps: world.blocked,
      appUrl: "https://app.langwatch.ai",
      now: () => world.now,
      logger: { warn: () => {}, error: () => {} },
    });
    quiet.connect({
      send: async (data) => {
        if (down && data.kind !== "digested") throw new Error("event store down");
        world.sent.push(data);
      },
    });
    await quiet.recordQuietly(aliasTry);
    const findHeld = vi.spyOn(world.cards, "findHeld");
    await quiet.digest();
    expect(findHeld).toHaveBeenCalledTimes(1);
    down = false;
  });

  /** @scenario "Slack down never touches the sign-up, and the card is posted once it is back" */
  it("sends a refusal whose two sends failed in the request on the next digest run", async () => {
    let down = true;
    const quiet = SignUpCardService.create({
      cards: world.cards,
      channel: world.channel,
      blockedSignUps: world.blocked,
      appUrl: "https://app.langwatch.ai",
      now: () => world.now,
      logger: { warn: () => {}, error: () => {} },
    });
    quiet.connect({
      send: async (data) => {
        if (down) throw new Error("event store down");
        world.sent.push(data);
      },
    });
    await quiet.recordQuietly(aliasTry);
    expect(world.sent).toHaveLength(0);

    down = false;
    world.now = START.add({ minutes: 5 });
    await quiet.digest();
    for (const { tenantId: _, ...event } of world.sent) await quiet.sync({ event });
    expect(world.sent).toHaveLength(1);
    expect(world.channel.posted).toHaveLength(1);
    await quiet.digest();
    expect(world.sent).toHaveLength(1);
  });
});
