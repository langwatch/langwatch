/**
 * @vitest-environment node
 * Who an insight is filed for, and the turn source a team filing carries: read from the turn,
 * never from the arguments, and the same source renews the insight it filed.
 * @see modules/insight/specs/insight-team-feed.feature
 */
import type { FileInsightInput, InsightTurnSource } from "@langwatch/insight-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  type InsightLangyTurnSource,
  StubInsightChannels,
} from "../../channels/insight.channels.ts";
import { MemoryInsightCardPostChannel } from "../../channels/memory/memory.insight-card-post.channel.ts";
import { MemoryInsightTurnSourceChannel } from "../../channels/memory/memory.insight-turn-source.channel.ts";
import {
  closeWorlds,
  MEMBER_A,
  MEMBER_B,
  PROJECT,
  TEAM_CONVERSATION,
  world,
} from "./insight-action.fixture.ts";

afterEach(closeWorlds);

const FINDING: FileInsightInput = {
  projectId: PROJECT,
  title: "Checkout errors doubled",
  body: "Checkout errors doubled overnight.",
  tone: "bad",
  validDays: 7,
};

const sourceOf = (idempotencyKey: string): InsightTurnSource => ({
  kind: "evaluation_investigation",
  ref: { monitorId: "m1", idempotencyKey },
});

const turnOf = (turnId: string) => ({ conversationId: TEAM_CONVERSATION, turnId });

/** A world whose turns hold the sources a test gives them, as Langy's team turn will. */
function teamWorld() {
  const turnSources = MemoryInsightTurnSourceChannel.create();
  let actionsEnabled = true;
  const { inbox, eventTypesOf } = world({
    langy: MemoryInsightCardPostChannel.create(),
    turnSources,
    isActionsEnabled: async () => actionsEnabled,
  });
  const switchActionsOff = () => {
    actionsEnabled = false;
  };
  const startedWith = ({ turnId, source }: { turnId: string; source: InsightLangyTurnSource }) =>
    turnSources.setTurnSource({ projectId: PROJECT, ...turnOf(turnId), source });
  const teamFeed = () => inbox.findTeamForReader({ projectId: PROJECT, userId: MEMBER_A });
  return { inbox, eventTypesOf, startedWith, switchActionsOff, teamFeed };
}

describe("given a team Langy turn in the project that no schedule started", () => {
  describe("when it files an insight", () => {
    /** @scenario "A team Langy turn files a team insight" */
    it("files it for the team, naming no owner, in the Team feed and no personal feed", async () => {
      const { inbox, teamFeed } = teamWorld();

      const filed = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

      expect(filed).toMatchObject({ audience: "team", ownerUserId: null, filedByUserId: null });
      expect(await teamFeed()).toEqual([
        expect.objectContaining({ id: filed.id, audience: "team", ownerUserId: null }),
      ]);
      expect(await inbox.findForReader({ projectId: PROJECT, userId: MEMBER_A })).toEqual([]);
    });

    it("points its posts at the turn's own conversation", async () => {
      const { inbox } = teamWorld();

      const filed = await inbox.fileForTeam({
        ...FINDING,
        source: { conversationId: "conversation-elsewhere", messageId: "message-1" },
        turn: turnOf("turn-1"),
      });

      expect(filed.source).toEqual({ conversationId: TEAM_CONVERSATION, messageId: "turn-1" });
    });
  });
});

describe("given a person's filing", () => {
  describe("when member A files an insight through the filing route", () => {
    /** @scenario "A person's filing stays personal" */
    it("files it as member A's, and not in the Team feed", async () => {
      const { inbox, teamFeed } = teamWorld();

      const filed = await inbox.file({ ...FINDING, userId: MEMBER_A });

      expect(filed).toMatchObject({ audience: "person", ownerUserId: MEMBER_A });
      expect(await teamFeed()).toEqual([]);
    });
  });

  describe("when member A's private turn files one whose arguments ask for audience team", () => {
    /** @scenario "An audience in the tool's arguments is not used" */
    it("files it as member A's personal insight", async () => {
      const { inbox, teamFeed } = teamWorld();
      const asked = { ...FINDING, audience: "team" };

      const filed = await inbox.file({ ...asked, userId: MEMBER_A });

      expect(filed).toMatchObject({ audience: "person", ownerUserId: MEMBER_A });
      expect(await inbox.findForReader({ projectId: PROJECT, userId: MEMBER_A })).toEqual([
        expect.objectContaining({ id: filed.id, audience: "person" }),
      ]);
      expect(await teamFeed()).toEqual([]);
    });
  });
});

describe("given a team turn started with a source", () => {
  describe("when it files an insight", () => {
    /** @scenario "Filing from a turn with a source stores that source" */
    it("stores that source's kind and ref exactly", async () => {
      const { inbox, startedWith, teamFeed } = teamWorld();
      startedWith({ turnId: "turn-1", source: sourceOf("k1") });

      const filed = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

      expect(filed.turnSource).toEqual(sourceOf("k1"));
      expect((await teamFeed())[0]?.turnSource).toEqual(sourceOf("k1"));
    });
  });

  describe("when a later team turn with the same source files a finding", () => {
    /** @scenario "Filing again with the same source renews the insight" */
    it("renews the insight it filed, and files no new one", async () => {
      const { inbox, eventTypesOf, startedWith, teamFeed } = teamWorld();
      startedWith({ turnId: "turn-1", source: sourceOf("k1") });
      startedWith({ turnId: "turn-2", source: sourceOf("k1") });
      const first = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

      const again = await inbox.fileForTeam({
        ...FINDING,
        body: "Checkout errors are still doubled.",
        turn: turnOf("turn-2"),
      });

      expect(again.id).toBe(first.id);
      expect(await eventTypesOf(first.id)).toEqual(["lw.insight.filed", "lw.insight.renewed"]);
      expect(await teamFeed()).toEqual([
        expect.objectContaining({
          id: first.id,
          body: "Checkout errors are still doubled.",
          renewedAt: expect.any(Number),
        }),
      ]);
    });
  });

  describe("when a later team turn with the same source files it with another action", () => {
    /** @scenario "A renewed team insight carries the actions of the repeat" */
    it("replaces the insight's actions with the repeat's", async () => {
      const { inbox, startedWith, teamFeed } = teamWorld();
      startedWith({ turnId: "turn-1", source: sourceOf("k1") });
      startedWith({ turnId: "turn-2", source: sourceOf("k1") });
      const fixIt = { label: "Fix it", prompt: "Find the deploy behind the errors." };
      const rollBack = { label: "Roll back", prompt: "Roll back the checkout deploy." };
      await inbox.fileForTeam({ ...FINDING, actions: [fixIt], turn: turnOf("turn-1") });

      const again = await inbox.fileForTeam({
        ...FINDING,
        actions: [rollBack],
        turn: turnOf("turn-2"),
      });

      expect(again.actions).toEqual([expect.objectContaining(rollBack)]);
      expect((await teamFeed())[0]?.actions).toEqual([expect.objectContaining(rollBack)]);
    });
  });

  describe("when card actions are switched off before a later turn with the same source files it", () => {
    /** @scenario "A team insight renewed while card actions are off keeps its buttons" */
    it("keeps the button on the stored insight and on the returned record", async () => {
      const { inbox, startedWith, switchActionsOff, teamFeed } = teamWorld();
      startedWith({ turnId: "turn-1", source: sourceOf("k1") });
      startedWith({ turnId: "turn-2", source: sourceOf("k1") });
      const fixIt = { label: "Fix it", prompt: "Find the deploy behind the errors." };
      const first = await inbox.fileForTeam({
        ...FINDING,
        actions: [fixIt],
        turn: turnOf("turn-1"),
      });
      switchActionsOff();

      const again = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-2") });

      expect(first.actions).toEqual([expect.objectContaining(fixIt)]);
      expect(again).toMatchObject({ id: first.id, actions: first.actions });
      expect(await teamFeed()).toEqual([
        expect.objectContaining({
          id: first.id,
          actions: first.actions,
          renewedAt: expect.any(Number),
        }),
      ]);
    });
  });

  describe("when a team turn on the same monitor with another idempotency key files one", () => {
    /** @scenario "The same monitor with a different idempotency key files a new insight" */
    it("files a new insight with that source and leaves the first unchanged", async () => {
      const { inbox, eventTypesOf, startedWith, teamFeed } = teamWorld();
      startedWith({ turnId: "turn-1", source: sourceOf("k1") });
      startedWith({ turnId: "turn-2", source: sourceOf("k2") });
      const first = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

      const second = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-2") });

      expect(second.id).not.toBe(first.id);
      expect(second.turnSource).toEqual(sourceOf("k2"));
      expect(await eventTypesOf(first.id)).toEqual(["lw.insight.filed"]);
      expect((await teamFeed()).map(({ id }) => id).toSorted()).toEqual(
        [first.id, second.id].toSorted(),
      );
    });
  });
});

describe("given a team turn started with no source", () => {
  describe("when it files an insight whose arguments name a source", () => {
    /** @scenario "A source in the tool's arguments is not used" */
    it("files it with no source", async () => {
      const { inbox } = teamWorld();
      const asked = { ...FINDING, turnSource: sourceOf("k1") };

      const filed = await inbox.fileForTeam({ ...asked, turn: turnOf("turn-1") });

      expect(filed.turnSource).toBeNull();
    });
  });

  describe("when it files an insight", () => {
    /** @scenario "A filing from a turn with no source has none" */
    it("files it with no source", async () => {
      const { inbox, teamFeed } = teamWorld();

      await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

      expect((await teamFeed())[0]?.turnSource).toBeNull();
    });
  });
});

describe("given a team turn whose source is of a kind insight does not know", () => {
  it("files the insight with no source", async () => {
    const { inbox, startedWith } = teamWorld();
    startedWith({
      turnId: "turn-1",
      source: { kind: "unknown_kind", ref: { monitorId: "m1" } },
    });

    const filed = await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

    expect(filed.turnSource).toBeNull();
  });
});

describe("given the turn's source is read through the live stub", () => {
  describe("when a team Langy turn files an insight", () => {
    /** @scenario "While the turn's source is a stub a filing has no source and still files" */
    it("files it, with no source", async () => {
      const { inbox } = world({
        langy: MemoryInsightCardPostChannel.create(),
        turnSources: StubInsightChannels.create().turnSources,
      });

      await inbox.fileForTeam({ ...FINDING, turn: turnOf("turn-1") });

      const feed = await inbox.findTeamForReader({ projectId: PROJECT, userId: MEMBER_B });
      expect(feed).toEqual([expect.objectContaining({ audience: "team", turnSource: null })]);
    });
  });
});
