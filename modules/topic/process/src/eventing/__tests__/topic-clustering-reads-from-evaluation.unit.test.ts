/**
 * The daily clustering writes nothing for a project whose topics come from its evaluation.
 * Spec: modules/topic/specs/topic-readers-switch.feature
 */
import type { IntentContext } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { TopicClusteringManualRunService } from "../../services/topic-clustering-manual-run.service.ts";
import {
  createTopicClusteringRunHandler,
  type TopicClusteringPageOutcome,
} from "../topic-clustering.intent.ts";

const CONTEXT: IntentContext = {
  processName: "topicClustering",
  projectId: "project_1",
  processKey: "project_1",
  tenantId: "project_1",
  messageKey: "process:project_1:run:20261219:page-1",
  attempt: 1,
};

const OUTCOME: TopicClusteringPageOutcome = {
  mode: "incremental",
  tracesProcessed: 10,
  topicsCount: 1,
  subtopicsCount: 0,
};

function harness({ moved }: { moved: boolean }) {
  const pages: string[] = [];
  const recorded: string[] = [];
  const runPort = {
    runClusteringPage: ({ projectId }: { projectId: string }) => {
      pages.push(projectId);
      return Promise.resolve(OUTCOME);
    },
  };
  const readsFromEvaluation = () => Promise.resolve(moved);
  const handler = createTopicClusteringRunHandler({
    runPort,
    commands: {
      recordClusteringRunStarted: () => Promise.resolve(void recorded.push("started")),
      recordClusteringRunCompleted: () => Promise.resolve(void recorded.push("completed")),
      recordClusteringRunFailed: () => Promise.resolve(void recorded.push("failed")),
    },
    classifyError: () => ({ code: "internal", isUserActionable: false }),
    metrics: { incrementPageTotal: () => undefined, observePageDuration: () => undefined },
    mayRunScheduledWork: async () => true,
    readsFromEvaluation,
  });
  const manual = TopicClusteringManualRunService.create({ runner: runPort, readsFromEvaluation });
  return { handler, manual, pages, recorded };
}

const PAYLOAD = { runId: "20261219", page: 1, searchAfter: null };

describe("the daily clustering of a project whose topics come from its evaluation", () => {
  /** @scenario "The daily clustering runs no page for a project whose topics come from its evaluation" */
  it("runs no page and records no run", async () => {
    const h = harness({ moved: true });

    await h.handler(PAYLOAD, CONTEXT);

    expect(h.pages).toEqual([]);
    expect(h.recorded).toEqual([]);
  });

  /** @scenario "The daily clustering keeps running for a project not moved yet" */
  it("runs the page as before for a project not moved", async () => {
    const h = harness({ moved: false });

    await h.handler(PAYLOAD, CONTEXT);

    expect(h.pages).toEqual(["project_1"]);
    expect(h.recorded).toEqual(["started", "completed"]);
  });

  /** @scenario "A manual clustering run skips a project whose topics come from its evaluation" */
  it("runs no page from the manual clustering task", async () => {
    const h = harness({ moved: true });

    await h.manual.run({ projectId: "project_1" });

    expect(h.pages).toEqual([]);
  });
});
