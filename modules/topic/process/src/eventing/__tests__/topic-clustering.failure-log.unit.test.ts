/** @see specs/observability/ai-error-content.feature */
import { LangevalsClusteringError } from "@langwatch/evaluation-contract";
import type { IntentContext } from "@langwatch/eventing";
import type * as observabilityModule from "@langwatch/observability";
import { CLUSTERING_ERROR_CODES, ClusteringError } from "@langwatch/topic-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTopicClusteringRunHandler,
  TOPIC_CLUSTERING_MAX_ATTEMPTS,
} from "../topic-clustering.intent.ts";

/** The application's logger with its filter, at a level that writes every line. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "debug" }) };
});

const MARKER = "my card is blocked";
const PAYLOAD = { runId: "20260717", page: 1, searchAfter: null };

function contextAt(attempt: number): IntentContext {
  return {
    processName: "topicClustering",
    projectId: "project-1",
    processKey: "project-1",
    tenantId: "project-1",
    messageKey: "process:project-1:run:20260717:page-1",
    attempt,
  };
}

/** The failure of a page whose clustering service quotes a trace in its answer. */
function quotingFailure(): ClusteringError {
  const cause = new LangevalsClusteringError({
    mode: "batch",
    status: 500,
    statusText: "Internal Server Error",
    body: MARKER,
  });
  return new ClusteringError(CLUSTERING_ERROR_CODES.CLUSTERING_SERVICE, cause.message, { cause });
}

function failingRun() {
  const recordClusteringRunFailed = vi.fn(async () => undefined);
  const run = createTopicClusteringRunHandler({
    runPort: { runClusteringPage: () => Promise.reject(quotingFailure()) },
    commands: {
      recordClusteringRunStarted: async () => undefined,
      recordClusteringRunCompleted: async () => undefined,
      recordClusteringRunFailed,
    },
    classifyError: () => ({
      code: CLUSTERING_ERROR_CODES.CLUSTERING_SERVICE,
      isUserActionable: false,
    }),
    metrics: { incrementPageTotal: () => undefined, observePageDuration: () => undefined },
    mayRunScheduledWork: async () => true,
  });
  return { run, recordClusteringRunFailed };
}

describe("given a clustering page whose service quotes a trace in its answer", () => {
  let stdout: { mock: { calls: unknown[][] } };

  beforeEach(() => {
    stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const written = () => stdout.mock.calls.map(([chunk]) => String(chunk)).join("");

  describe("when the page will be tried again", () => {
    /** @scenario "A failed topic clustering page is logged without the service's answer" */
    it("logs the error's type and code, never the answer", async () => {
      const { run } = failingRun();

      await expect(run(PAYLOAD, contextAt(1))).rejects.toThrow(MARKER);

      expect(written()).toContain("Clustering page failed; outbox will retry");
      expect(written()).toContain('"type":"ClusteringError"');
      expect(written()).not.toContain(MARKER);
    });
  });

  describe("when it was the last attempt", () => {
    /** @scenario "A failed topic clustering page is logged without the service's answer" */
    it("logs it the same way and records the whole sentence on the run", async () => {
      const { run, recordClusteringRunFailed } = failingRun();

      await run(PAYLOAD, contextAt(TOPIC_CLUSTERING_MAX_ATTEMPTS));

      expect(written()).toContain("Clustering page failed on final attempt");
      expect(written()).not.toContain(MARKER);
      expect(recordClusteringRunFailed).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining(MARKER) }),
      );
    });
  });
});
