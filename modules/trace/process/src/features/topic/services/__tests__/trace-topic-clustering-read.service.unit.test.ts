import { describe, expect, it } from "vitest";

import {
  type TraceClusteringLabelWeekRow,
  TraceClusteringSampleRepository,
  type TraceTopicAssignmentRow,
} from "../../repositories/trace-clustering-sample.repository.ts";
import { TraceTopicClusteringReadService } from "../trace-topic-clustering-read.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

type LabelQuery = Parameters<TraceClusteringSampleRepository["countLabelsByWeek"]>[0];

/** Answers fixed rows and remembers what it was asked. */
class RecordingClusteringSampleRepository extends TraceClusteringSampleRepository {
  readonly labelQueries: LabelQuery[] = [];
  labelWeeks: TraceClusteringLabelWeekRow[] = [];

  async countLabelsByWeek(input: LabelQuery): Promise<TraceClusteringLabelWeekRow[]> {
    this.labelQueries.push(input);
    return this.labelWeeks;
  }

  async findAssignedRows(): Promise<TraceTopicAssignmentRow[]> {
    return [];
  }

  async hasConversations(): Promise<boolean> {
    return false;
  }
}

describe("TraceTopicClusteringReadService", () => {
  describe("readLabelCounts()", () => {
    const WEEK_MS = 7 * DAY_MS;
    /** Monday 2026-11-02 noon UTC; the 49-day window then starts on a Monday too. */
    const MONDAY_NOON = Date.parse("2026-11-02T12:00:00Z");
    const MONDAY = Date.parse("2026-11-02T00:00:00Z");
    const query = { projectId: "project-1", topicIds: ["topic-a"], subtopicIds: ["sub-a"] };

    it("counts the labels over the 49-day hot tier against the ids topic names", async () => {
      const repository = new RecordingClusteringSampleRepository();
      const service = TraceTopicClusteringReadService.create({
        repository,
        now: () => MONDAY_NOON,
      });

      const counts = await service.readLabelCounts(query);

      expect(repository.labelQueries).toEqual([
        {
          tenantId: "project-1",
          windowStartMs: MONDAY_NOON - 49 * DAY_MS,
          windowEndMs: MONDAY_NOON,
          topicIds: ["topic-a"],
          subtopicIds: ["sub-a"],
        },
      ]);
      expect(counts.windowStartMs).toBe(MONDAY_NOON - 49 * DAY_MS);
      expect(counts.windowEndMs).toBe(MONDAY_NOON);
    });

    /** @scenario "A week without conversations still answers a bucket of zeros" */
    it("answers every week the window touches, a quiet one as zeros", async () => {
      const repository = new RecordingClusteringSampleRepository();
      const counted = {
        weekStartMs: MONDAY - WEEK_MS,
        resolved: 2,
        dangling: 1,
        empty: 0,
        unlabelled: 3,
      };
      repository.labelWeeks = [counted];
      const service = TraceTopicClusteringReadService.create({
        repository,
        now: () => MONDAY_NOON,
      });

      const { weeks } = await service.readLabelCounts(query);

      expect(weeks.map((week) => week.weekStartMs)).toEqual(
        Array.from({ length: 8 }, (_, index) => MONDAY - (7 - index) * WEEK_MS),
      );
      expect(weeks.at(-2)).toEqual(counted);
      expect(weeks.at(-1)).toEqual({
        weekStartMs: MONDAY,
        resolved: 0,
        dangling: 0,
        empty: 0,
        unlabelled: 0,
      });
    });
  });
});
