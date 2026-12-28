/**
 * A former member's list resumes only from the reader's own rows.
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { LangyConversationStateData } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { MemoryLangyRepositories } from "../../../../repositories/memory/memory.langy.repositories.ts";
import { LANGY_TEAM_READ } from "../../../../services/langy-team-read-gate.service.ts";
import { LangyConversationListRowsService } from "../langy-conversation-list-rows.service.ts";

const PROJECT_ID = "project_1";
const FORMER_MEMBER = "user_former";
const TEAMMATE = "user_teammate";
const TEAMMATES_TEAM_CHAT = "conv_t_teammate";
// Sorts after the teammate's id, so a cursor that steered the closed half would drop it.
const OWN_CLOSED_CHAT = "conv_z_own_closed";
const TIME = 20;

function state(
  overrides: Partial<LangyConversationStateData> & { ConversationId: string },
): LangyConversationStateData {
  return {
    UserId: FORMER_MEMBER,
    Title: "Chat",
    TitleSource: "default" as LangyConversationStateData["TitleSource"],
    Status: "idle",
    IsShared: false,
    SharedAt: null,
    SharedById: null,
    MessageCount: 1,
    LastActivityAt: TIME,
    CurrentTurnId: null,
    LastError: null,
    LastModel: null,
    Origin: "interactive",
    ScopeType: "llm_ops_project",
    Visibility: "private",
    PendingHandoffToken: null,
    PendingHandoffTurnId: null,
    RunToken: null,
    ArchivedAt: null,
    CiFollowUpsInARow: 0,
    CreatedAt: TIME,
    UpdatedAt: TIME,
    LastEventOccurredAt: TIME,
    ...overrides,
  };
}

async function setup({ teammateChat }: { teammateChat: boolean }) {
  const repositories = MemoryLangyRepositories.create();
  const store = (row: ReturnType<typeof state>) =>
    repositories.conversationState.store(
      {
        state: row,
        cursor: { acceptedAt: TIME, eventId: `evt_${row.ConversationId}` },
        occurredAt: TIME,
        createdAt: row.CreatedAt,
        updatedAt: TIME,
        version: "v1",
      },
      { tenantId: createTenantId(PROJECT_ID), aggregateId: row.ConversationId },
    );
  if (teammateChat) {
    await store(
      state({ ConversationId: TEAMMATES_TEAM_CHAT, UserId: TEAMMATE, Visibility: "team" }),
    );
  }
  await store(state({ ConversationId: OWN_CLOSED_CHAT, Visibility: "team" }));
  await store(state({ ConversationId: "conv_own_private" }));
  return LangyConversationListRowsService.create({ repository: repositories.conversations });
}

describe("given a former team member lists their conversations from a cursor", () => {
  describe("when the cursor names a team conversation of a teammate", () => {
    it("resumes as it does when that conversation does not exist", async () => {
      const list = async ({ teammateChat }: { teammateChat: boolean }) => {
        const rows = await setup({ teammateChat });
        const found = await rows.find({
          projectId: PROJECT_ID,
          userId: FORMER_MEMBER,
          team: LANGY_TEAM_READ.NOT_MEMBER,
          take: 10,
          cursor: { lastActivityAtMs: TIME, id: TEAMMATES_TEAM_CHAT },
        });
        return found.map(({ id }) => id);
      };

      expect(await list({ teammateChat: true })).toEqual(await list({ teammateChat: false }));
    });
  });
});
