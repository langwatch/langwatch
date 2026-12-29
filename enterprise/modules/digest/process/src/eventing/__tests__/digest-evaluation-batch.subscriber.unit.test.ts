// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Digest's evaluation lanes: per project, coalesced, and recorded as one batch.
 * @see enterprise/modules/digest/specs/digest.feature
 */
import type { EvaluationLifecycleCompletedEventData } from "@langwatch/evaluation-contract";
import type { Event } from "@langwatch/eventing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { DigestSourceService } from "../../services/digest-source.service.ts";
import type { ProjectActivity } from "../digest-activity.events.ts";
import { evaluationReportedLane } from "../digest-evaluation-batch.subscriber.ts";
import { evaluationLifecycleCompletedLane } from "../digest-evaluation-lifecycle-drain.subscriber.ts";

const OCCURRED_AT = Date.parse("2026-11-11T12:00:00Z");

class RecordingBatches {
  readonly evaluations: (readonly EvaluationLifecycleCompletedEventData[])[] = [];
  readonly activities: (readonly ProjectActivity[])[] = [];
}

const context = (evaluationId: string) => ({
  tenantId: "project-1",
  aggregateId: evaluationId,
  occurredAt: OCCURRED_AT,
  createdAt: OCCURRED_AT,
  eventId: `event-${evaluationId}`,
});

describe("digest's evaluation lanes", () => {
  /** @scenario "The jobs an evaluation's result starts in another pipeline are limited" */
  it("are limited to the evaluations' share and go first", () => {
    const handle = async () => undefined;

    for (const lane of [evaluationReportedLane(handle), evaluationLifecycleCompletedLane(handle)]) {
      expect(lane.options?.limitedSlots).toBe("first");
    }
  });

  /** @scenario "A project's backed-up evaluations are recorded in one batch" */
  it("queue per project and coalesce a backed-up project", () => {
    const recorded = new RecordingBatches();
    const handle = async (batch: readonly EvaluationLifecycleCompletedEventData[]) => {
      recorded.evaluations.push(batch);
    };
    const event = { tenantId: "project-1" } as Event;

    for (const lane of [evaluationReportedLane(handle), evaluationLifecycleCompletedLane(handle)]) {
      expect(lane.options?.groupKeyFn?.(event)).toBe("digest-evaluations:project-1");
      expect(lane.options?.coalesceMaxBatch).toBeGreaterThan(1);
    }
  });

  describe("when a batch of reported evaluations arrives", () => {
    /** @scenario "A project's backed-up evaluations are recorded in one batch" */
    it("hands the whole batch on at once, each as the settled evaluation of its tenant", async () => {
      const recorded = new RecordingBatches();
      const lane = evaluationReportedLane(async (batch) => {
        recorded.evaluations.push(batch);
      });

      await lane.handleBatch([
        { data: { evaluationId: "e1", evaluatorType: "t", passed: true }, context: context("e1") },
        { data: { evaluationId: "e2", evaluatorType: "t", passed: false }, context: context("e2") },
      ]);

      expect(recorded.evaluations).toEqual([
        [
          expect.objectContaining({ projectId: "project-1", evaluationId: "e1", passed: true }),
          expect.objectContaining({ projectId: "project-1", evaluationId: "e2", passed: false }),
        ],
      ]);
    });
  });

  describe("when a batch holds backfill results", () => {
    /** @scenario "Backfill results are not billed and do not count as product use" */
    it("leaves the backfill results out of the digest", async () => {
      const recorded = new RecordingBatches();
      const lane = evaluationReportedLane(async (batch) => {
        recorded.evaluations.push(batch);
      });

      await lane.handleBatch([
        {
          data: { evaluationId: "e1", evaluatorType: "t", passed: true, origin: "backfill" },
          context: context("e1"),
        },
        { data: { evaluationId: "e2", evaluatorType: "t", passed: false }, context: context("e2") },
      ]);

      expect(recorded.evaluations).toEqual([[expect.objectContaining({ evaluationId: "e2" })]]);
    });
  });

  describe("when a batch holds an audit result", () => {
    /** @scenario "An audit result is not counted in the digest" */
    it("leaves the audit result out of the digest", async () => {
      const recorded = new RecordingBatches();
      const lane = evaluationReportedLane(async (batch) => {
        recorded.evaluations.push(batch);
      });

      await lane.handleBatch([
        {
          data: { evaluationId: "e1", evaluatorType: "t", passed: false, origin: "audit" },
          context: context("e1"),
        },
        { data: { evaluationId: "e2", evaluatorType: "t", passed: true }, context: context("e2") },
      ]);

      expect(recorded.evaluations).toEqual([[expect.objectContaining({ evaluationId: "e2" })]]);
    });
  });

  describe("when the source records a batch", () => {
    /** @scenario "A project's backed-up evaluations are recorded in one batch" */
    it("sends one batch of activities and leaves out a project with no organization", async () => {
      const recorded = new RecordingBatches();
      const source = DigestSourceService.create({
        projects: createApiFixture<
          Pick<ProjectApi, "findOrganizationId" | "findPersonalWorkspaceOwner">
        >(
          {
            findOrganizationId: async (projectId) => (projectId === "orphan" ? undefined : "org-1"),
          },
          "ProjectApi",
        ),
        recordProject: async () => {
          throw new Error("a batch records through recordProjects");
        },
        recordProjects: async (activities) => {
          recorded.activities.push(activities);
        },
        recordUser: async () => {
          throw new Error("no user activity here");
        },
      });
      const evaluation = (projectId: string, evaluationId: string) => ({
        tenantId: projectId,
        projectId,
        occurredAt: OCCURRED_AT,
        evaluationId,
        evaluatorType: "t",
        passed: true,
      });

      await source.evaluationsCompleted([
        evaluation("project-1", "e1"),
        evaluation("orphan", "e2"),
        evaluation("project-1", "e3"),
      ]);

      expect(recorded.activities).toHaveLength(1);
      expect(recorded.activities[0]?.map((activity) => activity.sourceKey)).toEqual([
        "evaluation:e1",
        "evaluation:e3",
      ]);
    });
  });
});
