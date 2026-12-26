import type { LangyConversationProcessingEvent } from "../../eventing/langy-conversation-state.projection.ts";
import { LangyConversationEventRepository } from "../langy-conversation-event.repository.ts";

/** The memory tier keeps no event log, so every conversation reads an empty tail. */
export class MemoryLangyConversationEventRepository extends LangyConversationEventRepository {
  static create(): MemoryLangyConversationEventRepository {
    return new MemoryLangyConversationEventRepository();
  }

  private constructor() {
    super();
  }

  getEventsOccurredSince(): Promise<readonly LangyConversationProcessingEvent[]> {
    return Promise.resolve([]);
  }
}
