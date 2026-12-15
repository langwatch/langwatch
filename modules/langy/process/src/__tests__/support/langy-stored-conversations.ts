import { createTenantId } from "@langwatch/eventing";
import {
  initLangyConversationState,
  type LangyConversationStateData,
} from "@langwatch/langy-contract";

import { MemoryLangyRepositories } from "../../repositories/memory/memory.langy.repositories.ts";

/** One conversation row as a test stores it: the fold's defaults, the fields it names. */
export type StoredConversation = Partial<LangyConversationStateData> & {
  ConversationId: string;
  UserId: string;
};

/** The memory tier holding the given conversations of one project, as the folds store them. */
export async function memoryWithConversations({
  projectId,
  conversations,
}: {
  projectId: string;
  conversations: StoredConversation[];
}): Promise<ReturnType<typeof MemoryLangyRepositories.create>> {
  const repositories = MemoryLangyRepositories.create();
  for (const conversation of conversations) {
    const createdAt = conversation.CreatedAt ?? 1_000;
    await repositories.conversationState.store(
      {
        state: {
          ...initLangyConversationState(),
          CreatedAt: createdAt,
          UpdatedAt: createdAt,
          LastEventOccurredAt: createdAt,
          ...conversation,
        },
        cursor: { acceptedAt: createdAt, eventId: `evt_${conversation.ConversationId}` },
        occurredAt: createdAt,
        createdAt,
        updatedAt: createdAt,
        version: "v1",
      },
      { tenantId: createTenantId(projectId), aggregateId: conversation.ConversationId },
    );
  }
  return repositories;
}
