import { Config, nlpServiceUrl, type ConfigOf } from "@langwatch/config";

export const topicConfig = Config.define(() => ({
  /** The NLP service the topic clustering evaluation's model calls go through; absent, none. */
  nlpServiceUrl,
}));

export type TopicServerConfig = ConfigOf<typeof topicConfig>;
