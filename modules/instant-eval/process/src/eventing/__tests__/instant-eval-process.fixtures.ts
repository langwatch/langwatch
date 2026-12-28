/**
 * Shared fixtures for the Instant Eval process-state suites: a context whose
 * intent factories record what was asked for, a run mid-flight, and the payload
 * view a handler is given. Not a suite itself, so vitest does not collect it.
 * @see ../instant-eval-processing-evolution.process.ts
 */

import type { IntentContext, ProcessHandlerContext, ProcessIntent } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  INITIAL_INSTANT_EVAL_STATE,
  type InstantEvalProcessEventView,
  type InstantEvalProcessState,
} from "../instant-eval-processing-data.process.ts";
import type { InstantEvalIntents } from "../instant-eval-processing-evolution.process.ts";
import {
  createInstantEvalFinishHandler,
  type InstantEvalOutcomeCommands,
  type InstantEvalRunExecutor,
} from "../instant-eval-processing.intent.ts";

export const RUN_ID = "instanteval_1";
export const PROJECT_ID = "project-1";
export const NOW = 1_758_000_000_000;

/** A context whose intent factories record what was asked for. */
export function context(now = NOW): {
  emitted: ProcessIntent[];
  ctx: ProcessHandlerContext<InstantEvalIntents>;
} {
  const emitted: ProcessIntent[] = [];
  const factory =
    (intentType: string) =>
    (messageKey: string, payload: unknown): ProcessIntent => {
      const intent: ProcessIntent = {
        messageKey,
        intentType,
        payload: JSON.parse(JSON.stringify(payload)),
      };
      emitted.push(intent);

      return intent;
    };

  return {
    emitted,
    ctx: {
      at: now,
      now,
      key: RUN_ID,
      projectId: PROJECT_ID,
      // Keyed by the intent names the process declares, so a renamed intent
      // fails to typecheck here rather than silently recording nothing.
      intent: intentAccessorOf({
        plan: factory("plan"),
        judgePage: factory("judgePage"),
        finish: factory("finish"),
        billLatePage: factory("billLatePage"),
      }),
    },
  };
}

export const running: InstantEvalProcessState = {
  ...INITIAL_INSTANT_EVAL_STATE,
  phase: "running",
  page: 1,
  cursor: "t500",
  pageSize: 500,
  keyColumns: ["ThreadId"],
  remaining: 700,
  inputTokens: 800,
  requests: 500,
  lastActivityAtMs: NOW,
};

export function view(
  overrides: Partial<InstantEvalProcessEventView> = {},
): InstantEvalProcessEventView {
  return {
    runId: RUN_ID,
    rowLimit: 10_000,
    questions: 2,
    total: 0,
    pageSize: 0,
    keyColumns: [],
    page: 0,
    rows: 0,
    failed: 0,
    skipped: 0,
    inputTokens: 0,
    requests: 0,
    costNanoUsd: 0,
    routedInputTokens: 0,
    outputTokens: 0,
    routedCeilingNanoUsd: null,
    unbilledNanoUsd: 0,
    cursor: null,
    cursorSpanId: null,
    hasNextPage: false,
    errorCode: null,
    ...overrides,
  };
}

type FinishPayload = Parameters<ReturnType<typeof createInstantEvalFinishHandler>>[0];
type FinishInput = Parameters<InstantEvalRunExecutor["finish"]>[0];

/**
 * Delivers one finish twice with a write that fails the first time and lands the second.
 * Every write call and every executor finish is counted, the failing ones included.
 */
export async function deliverFinishAfterOneBlink({
  payload,
  intentContext,
}: {
  payload: FinishPayload;
  intentContext: (attempt: number) => IntentContext;
}): Promise<{
  blip: Error;
  firstError: unknown;
  recordCalls: number;
  recorded: Record<string, unknown>[];
  finishInputs: FinishInput[];
}> {
  const blip = new Error("bus is away");
  const recorded: Record<string, unknown>[] = [];
  const finishInputs: FinishInput[] = [];
  let recordCalls = 0;
  const handler = createInstantEvalFinishHandler({
    executor: createApiFixture<InstantEvalRunExecutor>(
      {
        finish: async (input: FinishInput) => {
          finishInputs.push(input);

          return { costUsd: 0.000021, priceUsd: 0.0000273 };
        },
      },
      "executor",
    ),
    commands: () =>
      createApiFixture<InstantEvalOutcomeCommands>(
        {
          recordFinished: async (args: Record<string, unknown>) => {
            recordCalls += 1;
            if (recordCalls === 1) throw blip;
            recorded.push(args);

            return undefined;
          },
        },
        "commands",
      ),
    clock: () => NOW,
  });

  const firstError = await handler(payload, intentContext(1)).then(
    () => undefined,
    (error: unknown) => error,
  );
  await handler(payload, intentContext(2));

  return { blip, firstError, recordCalls, recorded, finishInputs };
}
