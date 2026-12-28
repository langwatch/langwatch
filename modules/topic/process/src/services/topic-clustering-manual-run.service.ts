import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  TopicClusteringPageOutcome,
  TopicClusteringRun,
} from "../eventing/topic-clustering.intent.ts";

const logger = createLogger("langwatch:tasks:topic-clustering-run");

/** Walks every clustering page for one project, outside its cadence gate. */
export class TopicClusteringManualRunService {
  private constructor(
    private readonly runner: TopicClusteringRun,
    private readonly readsFromEvaluation: (input: { projectId: string }) => Promise<boolean>,
  ) {}

  static create({
    runner,
    readsFromEvaluation = () => Promise.resolve(false),
  }: {
    runner: TopicClusteringRun;
    /** A project whose topics come from its topic evaluation is not clustered (ADR-266). */
    readsFromEvaluation?: (input: { projectId: string }) => Promise<boolean>;
  }): TopicClusteringManualRunService {
    return new TopicClusteringManualRunService(runner, readsFromEvaluation);
  }

  async run({ projectId }: { projectId: string }): Promise<void> {
    if (await this.readsFromEvaluation({ projectId })) {
      logger.info({ projectId }, "topic-clustering-run skipped: topics come from the evaluation");
      return;
    }
    // One stable run identity for the whole walk, so re-recorded pages dedupe
    // instead of appending a fresh topics_recorded chain on every re-run.
    const runId = `manual-task-${nowInstant().epochMilliseconds}`;
    let page = 1;
    let topicsRecorded = false;
    let recordedSinceMs: number | undefined;
    let searchAfter: TopicClusteringPageOutcome["nextSearchAfter"];
    do {
      const requestedAtMs = nowInstant().epochMilliseconds;
      const outcome = await this.runner.runClusteringPage({
        projectId,
        searchAfter: searchAfter ?? null,
        runId,
        page,
        topicsRecorded,
        ...(recordedSinceMs === undefined ? {} : { recordedSinceMs }),
      });
      topicsRecorded ||= outcome.topicsCount > 0;
      if (outcome.topicsCount + outcome.subtopicsCount > 0) recordedSinceMs = requestedAtMs;
      logger.info(
        {
          mode: outcome.mode,
          tracesProcessed: outcome.tracesProcessed,
          skippedReason: outcome.skippedReason,
        },
        "topic-clustering-run page finished",
      );
      searchAfter = outcome.nextSearchAfter;
      page++;
    } while (searchAfter);
  }
}
