import type {
  TopicModelEntry,
  TopicModelRecordMode,
  TopicModelRecordSource,
} from "@langwatch/topic-contract";

type RecordTopicsInput = {
  tenantId: string;
  occurredAt: number;
  mode: TopicModelRecordMode;
  source: TopicModelRecordSource;
  dedupeKey: string;
  topics: TopicModelEntry[];
};

type RecordTopicsSender = { send(input: RecordTopicsInput): Promise<unknown> };

/**
 * Binds Topic's own command transport after registration. It stores the command object, rather
 * than an application callback, so all delayed work continues through the owning pipeline.
 */
export class EventingTopicClusteringCommandsService {
  private constructor() {}

  static create(): EventingTopicClusteringCommandsService {
    return new EventingTopicClusteringCommandsService();
  }

  private recordTopicsCommand: RecordTopicsSender | null = null;

  connect(commands: { recordTopics: RecordTopicsSender }): void {
    this.recordTopicsCommand = commands.recordTopics;
  }

  async recordTopics(input: RecordTopicsInput): Promise<void> {
    if (!this.recordTopicsCommand) {
      throw new Error("Topic clustering commands used before pipeline registration");
    }
    await this.recordTopicsCommand.send(input);
  }
}
