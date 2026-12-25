import type { LangyConversationReadService } from "../features/conversation/services/langy-conversation-read.service.ts";
import type {
  LangyMessageRepository,
  LangyMessageRow,
} from "../repositories/langy-message.repository.ts";

export interface LangyMessageRecord {
  id: string;
  role: LangyMessageRow["role"];
  content: string;
}

export interface LangyTrustedMessageReader {
  /**
   * Internal automation may read a transcript after its triggering event has already established
   * the conversation scope. This capability is kept separate from the user-facing service so
   * transports cannot omit userId by accident.
   */
  getRecordsByConversation(params: {
    conversationId: string;
    projectId: string;
  }): Promise<LangyMessageRecord[]>;
}

/** The read that decides whether a person may open a conversation, team membership included. */
export type LangyReadableConversations = Pick<LangyConversationReadService, "assertReadable">;

export class LangyMessageService {
  private constructor(
    private readonly repository: LangyMessageRepository,
    private readonly conversations: LangyReadableConversations,
  ) {}

  static create(
    repository: LangyMessageRepository,
    conversations: LangyReadableConversations,
  ): LangyMessageService {
    return new LangyMessageService(repository, conversations);
  }

  static extractTextFromParts(parts: unknown): string {
    if (!Array.isArray(parts)) {
      return "";
    }

    return parts
      .map((part) =>
        part && typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .filter(Boolean)
      .join("\n");
  }

  static createTrustedMessageReader(repository: LangyMessageRepository): LangyTrustedMessageReader {
    return {
      async getRecordsByConversation(params): Promise<LangyMessageRecord[]> {
        const rows = await repository.findAllByConversation(params);

        return rows.map((row) => ({
          id: row.id,
          role: row.role,
          content: LangyMessageService.extractTextFromParts(row.parts),
        }));
      },
    };
  }

  async getAllByConversation(params: {
    conversationId: string;
    projectId: string;
    userId: string;
  }): Promise<LangyMessageRow[]> {
    // Missing, private to another user and closed share one not-found error, so this read
    // cannot become a cross-user existence oracle and a former team member reads no message.
    await this.conversations.assertReadable({
      id: params.conversationId,
      projectId: params.projectId,
      userId: params.userId,
    });

    return this.repository.findAllByConversation({
      conversationId: params.conversationId,
      projectId: params.projectId,
    });
  }
}
