import { describe, expect, it } from "vitest";

import { langyConversationProcessStateSchema } from "../langy-conversation-process.schemas.ts";

describe("process state stored by the main release", () => {
  it("parses a conversation process state as main stored it", () => {
    expect(
      langyConversationProcessStateSchema.parse({
        currentTurnId: null,
        turnStatus: "idle",
        titleSource: "derived",
        autoTitleRequested: false,
        archived: false,
        pendingHandoffTurnId: null,
      }),
    ).toEqual({
      currentTurnId: null,
      turnStatus: "idle",
      titleSource: "derived",
      autoTitleRequested: false,
      archived: false,
      pendingHandoffTurnId: null,
      // A state main stored holds no queue (ADR-232 decision 9): it reads as an empty one.
      queuedTurns: [],
      startingTurnId: null,
    });
  });
});
