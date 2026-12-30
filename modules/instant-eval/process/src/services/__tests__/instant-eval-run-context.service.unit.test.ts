import type { LangWatchQLCaller, LangWatchQLProtections } from "@langwatch/analytics-contract";
import { isOutboxRetryRefused } from "@langwatch/eventing";
import {
  InstantEvalNotEnabledError,
  InstantEvalRunNotFoundError,
  InstantEvalRunNotVisibleError,
} from "@langwatch/instant-eval-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { InstantEvalRunRow } from "../../repositories/instant-eval-run.repository.ts";
import { InstantEvalRunContextService } from "../instant-eval-run-context.service.ts";

/** The project's own view, tool calls restricted: what the run context carries through. */
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { tools: { canSee: false } },
};

function contextService({
  row,
  hasDeploymentIdentity,
}: {
  row: InstantEvalRunRow | null;
  hasDeploymentIdentity: boolean;
}): InstantEvalRunContextService {
  return InstantEvalRunContextService.create({
    runs: { findById: () => Promise.resolve(row) },
    peers: {
      findProjectCaller: ({ projectId }): Promise<LangWatchQLCaller> =>
        Promise.resolve({ id: projectId, lwqlKey: "key-1" }),
      resolveProjectProtections: () => Promise.resolve(PROTECTIONS),
      isQueryIdentityAvailable: () => hasDeploymentIdentity,
    },
  });
}

const RUN: InstantEvalRunRow = {
  id: "run-1",
  projectId: "project-1",
  name: null,
  sql: "select 1",
  parameters: {},
  questions: [],
  plan: [],
  rowLimit: 100,
  status: "RUNNING",
  total: null,
  progress: 0,
  matched: null,
  matchedByQuestion: {},
  failed: 0,
  skipped: 0,
  tokens: 0,
  costUsd: 0,
  priceUsd: 0,
  error: null,
  createdAt: nowInstant(),
  updatedAt: nowInstant(),
  startedAt: null,
  finishedAt: null,
  occurredAt: null,
  acceptedAt: null,
  lastEventId: null,
  projectionVersion: null,
};

describe("loading the run a step is a step of", () => {
  /** @scenario "A run whose deployment has no query identity says so, not that the run is gone" */
  it("names the configuration gap rather than reporting the run as missing", async () => {
    const service = contextService({ row: RUN, hasDeploymentIdentity: false });

    const failure = await service
      .load({ projectId: "project-1", runId: "run-1" })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(InstantEvalNotEnabledError);
    expect(failure).not.toBeInstanceOf(InstantEvalRunNotFoundError);
  });

  /** @scenario "A saved query's background run is not held back by the tools category" */
  it("runs under the project's own protections, tool calls hidden when the project hides them", async () => {
    const { protections } = await contextService({ row: RUN, hasDeploymentIdentity: true }).load({
      projectId: "project-1",
      runId: "run-1",
    });

    expect(protections).toEqual(PROTECTIONS);
  });

  describe("when the run's row is not visible yet", () => {
    const loadMiss = () =>
      contextService({ row: null, hasDeploymentIdentity: true })
        .load({ projectId: "project-1", runId: "run-1" })
        .catch((error: unknown) => error);

    /** @scenario "A step whose run row is not visible yet is retried rather than failed" */
    it("rejects with the not-visible error", async () => {
      expect(await loadMiss()).toBeInstanceOf(InstantEvalRunNotVisibleError);
    });

    it("carries the code instant_eval_not_found", async () => {
      expect(await loadMiss()).toMatchObject({ code: "instant_eval_not_found" });
    });

    it("blames the platform, not the customer", async () => {
      expect(await loadMiss()).toMatchObject({ fault: "platform" });
    });

    it("is one the outbox will retry", async () => {
      expect(isOutboxRetryRefused(await loadMiss())).toBe(false);
    });

    it("asks the outbox to wait two seconds before the retry", async () => {
      expect(await loadMiss()).toMatchObject({ retryAfterMs: 2000 });
    });

    it("says it may be retried", async () => {
      expect(await loadMiss()).toMatchObject({ retryable: true });
    });
  });
});
