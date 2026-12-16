/**
 * Which team conversation Langy opens on, and whether the open conversation is team or private.
 * Decision: dev/docs/adr/232-team-langy.md (decision 10); the day rule is the feature file's.
 * @see specs/langy/team-conversation.feature
 */
import type { LangyConversationListItemDto } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { langyTeamMarkerOf, openConversationVisibility } from "../langy-team-opening.ts";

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
        startedVisibility: null,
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
        startedVisibility: "team",
        draftVisibility: "team",
      }),
    ).toBe("private");
    expect(
      openConversationVisibility({
        activeConversationId: "team-1",
        conversations,
        detailVisibility: null,
        startedVisibility: null,
        draftVisibility: "private",
      }),
    ).toBe("team");
  });

  it("keeps the kind it was sent as, not the live draft, for a chat this tab just started that the list lacks", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "just-started",
        conversations,
        detailVisibility: null,
        startedVisibility: "private",
        draftVisibility: "team",
      }),
    ).toBe("private");
  });

  it("is what the detail read says for a chat the list lacks, ahead of the draft", () => {
    expect(
      openConversationVisibility({
        activeConversationId: "restored-team",
        conversations,
        detailVisibility: "team",
        startedVisibility: "team",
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
        startedVisibility: null,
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
        startedVisibility: null,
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
