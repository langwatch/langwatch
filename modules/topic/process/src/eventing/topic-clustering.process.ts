import type { ProcessManagerApplier } from "@langwatch/eventing";
import { z } from "zod";

import {
  TopicClusteringRequestedEventSchema,
  type TopicClusteringProcessingEvent,
} from "./topic-clustering.events.ts";
import {
  TOPIC_CLUSTERING_PROCESS_INTENT_TYPES,
  topicClusteringRunIntentSchema,
} from "./topic-clustering.intent.ts";

/** One project's daily schedule, as the releases that ran the daily clustering stored it. */
export const topicClusteringProcessStateSchema = z.object({
  projectId: z.string(),
  enabled: z.boolean(),
  currentRun: z
    .object({
      runId: z.string(),
      page: z.number(),
      updatedAtMs: z.number(),
      startedAtMs: z.number().optional(),
      untilMs: z.number().optional(),
      topicsRecorded: z.boolean().optional(),
      recordedSinceMs: z.number().optional(),
    })
    .nullable(),
  clusteredThroughMs: z.number().nullable().optional(),
});
export type TopicClusteringProcessState = z.infer<typeof topicClusteringProcessStateSchema>;

const INITIAL_TOPIC_CLUSTERING_STATE: TopicClusteringProcessState = {
  projectId: "",
  enabled: false,
  currentRun: null,
};

/** No run and no further wake; the project's own fields stay. */
const ended = (state: TopicClusteringProcessState) => ({
  state: { ...state, currentRun: null },
  nextWakeAt: null,
  intents: [],
});

/**
 * Ends the daily schedules an earlier release stored: a due wake or a late request runs nothing
 * and asks for no other wake, and a queued page is accepted unrun. The rest of the state stays, so
 * after a rollback the project's next trace schedules it again. ADR-266, decision 11.
 */
export function topicClusteringProcessManager(): ProcessManagerApplier<TopicClusteringProcessingEvent> {
  return (pm) =>
    pm
      .state(topicClusteringProcessStateSchema, INITIAL_TOPIC_CLUSTERING_STATE)
      .intent(TOPIC_CLUSTERING_PROCESS_INTENT_TYPES.RUN, topicClusteringRunIntentSchema, () =>
        Promise.resolve(),
      )
      .on(TopicClusteringRequestedEventSchema, ended)
      .onWake(ended);
}
