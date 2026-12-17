/**
 * A run created routed carries its frozen cost ceiling through every page, and a run created
 * before it, or an event an older pod wrote, reads as unrouted (ADR-190 decision 14).
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  INSTANT_EVAL_EVENT_TYPES,
  INSTANT_EVAL_EVENT_VERSIONS,
  instantEvalRequestedEventDataSchema,
  instantEvalRequestedEventSchema,
  type InstantEvalProcessingEvent,
} from "@langwatch/instant-eval-contract";
import { describe, expect, it } from "vitest";

import {
  INITIAL_INSTANT_EVAL_STATE,
  instantEvalJudgePageIntentSchema,
  instantEvalProcessEventViewSchema,
  instantEvalProcessStateSchema,
} from "../instant-eval-processing-data.process.ts";
import {
  buildInstantEvalProcessEventView,
  handleInstantEvalPageJudged,
  handleInstantEvalPlanned,
  handleInstantEvalRequested,
} from "../instant-eval-processing-evolution.process.ts";
import {
  context,
  NOW,
  PROJECT_ID,
  RUN_ID,
  running,
  view,
} from "./instant-eval-process.fixtures.ts";

const CEILING_NANO_USD = 300_000_000;
const ENVELOPE = {
  id: "event-1",
  aggregateId: RUN_ID,
  aggregateType: "instant_eval_run",
  tenantId: PROJECT_ID,
  createdAt: NOW,
  occurredAt: NOW,
};
const REQUESTED_DATA = {
  runId: RUN_ID,
  name: null,
  sql: "SELECT 1",
  parameters: {},
  questions: [{ id: "q", kind: "boolean" }],
  rowLimit: 10,
};

function requestedEvent(extra: Record<string, unknown>): InstantEvalProcessingEvent {
  return instantEvalRequestedEventSchema.parse({
    ...ENVELOPE,
    type: INSTANT_EVAL_EVENT_TYPES.REQUESTED,
    version: INSTANT_EVAL_EVENT_VERSIONS.REQUESTED,
    data: { ...REQUESTED_DATA, ...extra },
  });
}

describe("a routed run whose sends used up more than they billed", () => {
  const page = { page: 1, rows: 1, cursor: "t1", hasNextPage: true, costNanoUsd: 1_000 };
  const state = {
    ...running,
    page: 0,
    inputTokens: 0,
    routedCeilingNanoUsd: CEILING_NANO_USD,
  };

  /** @scenario "A send with no usage back uses up the run's ceiling on every later page" */
  it("adds each page's up and carries it apart from the spend the finish bills", () => {
    const first = context();
    const second = context();

    const after = handleInstantEvalPageJudged(
      state,
      view({ ...page, unbilledNanoUsd: 700 }),
      first.ctx,
    );
    handleInstantEvalPageJudged(
      after.state,
      view({ ...page, page: 2, unbilledNanoUsd: 300 }),
      second.ctx,
    );

    expect(first.emitted[0]?.payload).toMatchObject({
      routed: { spentNanoUsd: 1_000, unbilledNanoUsd: 700 },
    });
    expect(second.emitted[0]?.payload).toMatchObject({
      routed: { spentNanoUsd: 2_000, unbilledNanoUsd: 1_000 },
    });
  });

  /** @scenario "An old requested event, state or intent reads as unrouted on the new code" */
  it("reads a state and a page written before the field as nothing used up", () => {
    const { unbilledNanoUsd: _, ...older } = state;
    const { ctx, emitted } = context();

    handleInstantEvalPageJudged(instantEvalProcessStateSchema.parse(older), view(page), ctx);

    const { routed } = instantEvalJudgePageIntentSchema.parse(emitted[0]?.payload);
    expect(routed).toEqual({ ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 1_000 });
  });
});

describe("a run requested with a cost ceiling", () => {
  /** @scenario "A run keeps the ceiling it was created with, page after page" */
  it("keeps the ceiling in its state and carries it, with what was spent, on every page intent", () => {
    const requested = context();
    const view1 = view({ routedCeilingNanoUsd: CEILING_NANO_USD });
    const afterRequest = handleInstantEvalRequested(
      INITIAL_INSTANT_EVAL_STATE,
      view1,
      requested.ctx,
    );
    expect(afterRequest.state.routedCeilingNanoUsd).toBe(CEILING_NANO_USD);

    const planned = context();
    const afterPlan = handleInstantEvalPlanned(
      { ...afterRequest.state, phase: "planning" },
      view({ total: 1_000, pageSize: 500, keyColumns: ["ThreadId"] }),
      planned.ctx,
    );
    expect(planned.emitted[0]?.payload).toMatchObject({
      page: 1,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 0 },
    });

    const judged = context();
    handleInstantEvalPageJudged(
      afterPlan.state,
      view({
        page: 1,
        rows: 500,
        cursor: "t500",
        hasNextPage: true,
        inputTokens: 100_000,
        requests: 500,
        costNanoUsd: 11_000_000,
        routedInputTokens: 100_000,
      }),
      judged.ctx,
    );
    expect(judged.emitted[0]?.payload).toMatchObject({
      page: 2,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 11_000_000 },
    });
  });

  /** @scenario "A run keeps the ceiling it was created with, page after page" */
  it("prices tokens a page sent outside the route at the published rate in the spend it carries", () => {
    const { ctx, emitted } = context();
    const state = { ...running, routedCeilingNanoUsd: CEILING_NANO_USD };

    handleInstantEvalPageJudged(
      state,
      view({
        page: 2,
        rows: 10,
        cursor: "t510",
        hasNextPage: true,
        inputTokens: 1_000_000,
        costNanoUsd: 0,
        routedInputTokens: 0,
      }),
      ctx,
    );

    const { routed } = instantEvalJudgePageIntentSchema.parse(emitted[0]?.payload);
    // 800 + 1,000,000 tokens at the published 0.042 per million, in our cost.
    expect(routed?.spentNanoUsd).toBeGreaterThan(40_000_000);
  });
});

describe("a run created without a ceiling", () => {
  /** @scenario "A run that is not routed is created exactly as before" */
  it("emits page intents with no routed key at all", () => {
    const first = context();
    handleInstantEvalPlanned(
      { ...INITIAL_INSTANT_EVAL_STATE, phase: "planning" },
      view({ total: 100, pageSize: 50 }),
      first.ctx,
    );
    const next = context();
    handleInstantEvalPageJudged(running, view({ page: 2, rows: 10, hasNextPage: true }), next.ctx);

    for (const { payload } of [...first.emitted, ...next.emitted]) {
      expect(Object.keys(payload as object)).not.toContain("routed");
    }
  });
});

describe("rollout: events, state and intents across old and new code", () => {
  /** @scenario "An old requested event, state or intent reads as unrouted on the new code" */
  it("reads a requested event written before the ceiling as unrouted", () => {
    const event = requestedEvent({});

    expect(event.data).not.toHaveProperty("routedCeilingNanoUsd");
    expect(
      instantEvalProcessEventViewSchema.parse(buildInstantEvalProcessEventView(event))
        .routedCeilingNanoUsd,
    ).toBeNull();
  });

  /** @scenario "An old requested event, state or intent reads as unrouted on the new code" */
  it("reads a page intent an older pod wrote, with no routed part, as unrouted", () => {
    const parsed = instantEvalJudgePageIntentSchema.parse({
      runId: RUN_ID,
      projectId: PROJECT_ID,
      page: 2,
      afterTraceId: "t1",
      pageSize: 50,
      remaining: 10,
      keyColumns: [],
    });

    expect(parsed.routed).toBeUndefined();
  });

  /** @scenario "A new requested event read by an older pod is judged unrouted" */
  it("strips the ceiling in the older event shape, so an older pod judges the run unrouted", () => {
    const olderShape = instantEvalRequestedEventDataSchema.omit({ routedCeilingNanoUsd: true });
    const parsed = olderShape.parse({ ...REQUESTED_DATA, routedCeilingNanoUsd: CEILING_NANO_USD });

    expect(parsed).not.toHaveProperty("routedCeilingNanoUsd");
  });

  /** @scenario "A run keeps the ceiling it was created with, page after page" */
  it("reads the ceiling off a new requested event into the process view", () => {
    const event = requestedEvent({ routedCeilingNanoUsd: CEILING_NANO_USD });

    expect(buildInstantEvalProcessEventView(event).routedCeilingNanoUsd).toBe(CEILING_NANO_USD);
  });
});
