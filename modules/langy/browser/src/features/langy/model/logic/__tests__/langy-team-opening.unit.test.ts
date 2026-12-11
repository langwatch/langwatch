/**
 * Which team conversation Langy opens on, and whether the open conversation is team or private.
 * Decision: dev/docs/adr/232-team-langy.md (decision 10); the day rule is the feature file's.
 * @see specs/langy/team-conversation.feature
 */
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import {
  isLangyOpeningFromEarlierDay,
  isLangyOpeningSettled,
  langyTeamMarkerOf,
  latestOpenTeamConversation,
  openConversationVisibility,
} from "../langy-team-opening.ts";

type Row = Pick<LangyConversationListItemDto, "id" | "visibility" | "access" | "lastActivityAtMs">;

function row({
  id,
  visibility = "team",
  access = "open",
  lastActivityAtMs,
}: {
  id: string;
  visibility?: Row["visibility"];
  access?: Row["access"];
  lastActivityAtMs: number;
}): Row {
  return { id, visibility, access, lastActivityAtMs };
}

describe("latestOpenTeamConversation", () => {
  it("picks the most recently active team conversation, whatever the list order", () => {
    const conversations = [
      row({ id: "team-old", lastActivityAtMs: 1_000 }),
      row({ id: "team-new", lastActivityAtMs: 3_000 }),
      row({ id: "team-mid", lastActivityAtMs: 2_000 }),
    ];

    expect(latestOpenTeamConversation(conversations)?.id).toBe("team-new");
  });

  it("never picks a newer private conversation", () => {
    const conversations = [
      row({ id: "private-new", visibility: "private", lastActivityAtMs: 9_000 }),
      row({ id: "team", lastActivityAtMs: 1_000 }),
    ];

    expect(latestOpenTeamConversation(conversations)?.id).toBe("team");
  });

  it("never picks a newer closed team conversation", () => {
    const conversations = [
      row({ id: "team-closed", access: "closed", lastActivityAtMs: 9_000 }),
      row({ id: "team-open", lastActivityAtMs: 1_000 }),
    ];

    expect(latestOpenTeamConversation(conversations)?.id).toBe("team-open");
  });

  it("keeps the first listed of two equally recent team conversations", () => {
    const conversations = [
      row({ id: "team-first", lastActivityAtMs: 5_000 }),
      row({ id: "team-second", lastActivityAtMs: 5_000 }),
    ];

    expect(latestOpenTeamConversation(conversations)?.id).toBe("team-first");
  });

  it("is null when the list holds no open team conversation", () => {
    const conversations = [
      row({ id: "private", visibility: "private", lastActivityAtMs: 1_000 }),
      row({ id: "team-closed", access: "closed", lastActivityAtMs: 2_000 }),
    ];

    expect(latestOpenTeamConversation(conversations)).toBeNull();
    expect(latestOpenTeamConversation([])).toBeNull();
  });
});

describe("openConversationVisibility", () => {
  const conversations = [
    row({ id: "team-1", lastActivityAtMs: 1_000 }),
    row({ id: "private-1", visibility: "private", lastActivityAtMs: 2_000 }),
  ];

  it("is what the draft will become while a new chat is open", () => {
    expect(
      openConversationVisibility({
        activeConversationId: null,
        conversations,
        detailVisibility: null,
        isStartedHere: false,
        draftVisibility: "team",
      }),
    ).toBe("team");
  });

  it("is what the list says for a listed conversation, over the draft", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "private-1",
        conversations,
        detailVisibility: null,
        isStartedHere: true,
        draftVisibility: "team",
      }),
    ).toBe("private");
    expect(
      openConversationVisibility({
        activeConversationId: "team-1",
        conversations,
        detailVisibility: null,
        isStartedHere: false,
        draftVisibility: "private",
      }),
    ).toBe("team");
  });

  it("keeps the draft's kind for a chat this tab just started that the list lacks", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "just-started",
        conversations,
        detailVisibility: null,
        isStartedHere: true,
        draftVisibility: "private",
      }),
    ).toBe("private");
  });

  it("is what the detail read says for a chat the list lacks, ahead of the draft", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "restored-team",
        conversations,
        detailVisibility: "team",
        isStartedHere: true,
        draftVisibility: "private",
      }),
    ).toBe("team");
  });

  it("is what the list says for a listed chat, whatever the detail read held", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "private-1",
        conversations,
        detailVisibility: "team",
        isStartedHere: false,
        draftVisibility: "team",
      }),
    ).toBe("private");
  });

  it("is unknown for an unlisted chat this tab did not start", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "elsewhere",
        conversations,
        detailVisibility: null,
        isStartedHere: false,
        draftVisibility: "team",
      }),
    ).toBeNull();
  });
});

describe("langyTeamMarkerOf", () => {
  it("wears the bare chip on a closed team chat, even with team access unanswered", () => {
    expect(langyTeamMarkerOf({ isClosed: true, isSettled: false, visibility: "team" })).toBe(
      "chip",
    );
  });

  it("wears the marker with faces on an open team chat once team access has answered", () => {
    expect(langyTeamMarkerOf({ isClosed: false, isSettled: true, visibility: "team" })).toBe(
      "members",
    );
  });

  it("wears nothing before team access answers", () => {
    expect(langyTeamMarkerOf({ isClosed: false, isSettled: false, visibility: "team" })).toBeNull();
  });

  it("wears nothing on a private chat or one whose kind is not known yet", () => {
    expect(
      langyTeamMarkerOf({ isClosed: false, isSettled: true, visibility: "private" }),
    ).toBeNull();
    expect(langyTeamMarkerOf({ isClosed: false, isSettled: true, visibility: null })).toBeNull();
  });
});

describe("isLangyOpeningSettled", () => {
  it("holds for a marker set today", () => {
    expect(isLangyOpeningSettled({ settledOn: "2026-12-11", today: "2026-12-11" })).toBe(true);
  });

  /** @scenario Coming back the next day in the same tab opens on the latest team conversation */
  it("lapses for a marker set on an earlier day", () => {
    expect(isLangyOpeningSettled({ settledOn: "2026-12-10", today: "2026-12-11" })).toBe(false);
  });

  it("does not hold when the session never settled it", () => {
    expect(isLangyOpeningSettled({ settledOn: null, today: "2026-12-11" })).toBe(false);
  });
});

describe("isLangyOpeningFromEarlierDay", () => {
  it("is true only for a marker from an earlier day", () => {
    expect(isLangyOpeningFromEarlierDay({ settledOn: "2026-12-10", today: "2026-12-11" })).toBe(
      true,
    );
    expect(isLangyOpeningFromEarlierDay({ settledOn: "2026-12-11", today: "2026-12-11" })).toBe(
      false,
    );
  });

  it("is false when the session never settled it, so a forgetful tab is not re-armed on open", () => {
    expect(isLangyOpeningFromEarlierDay({ settledOn: null, today: "2026-12-11" })).toBe(false);
  });
});
