/**
 * @vitest-environment node
 * The micro-batch's clock and the sends it makes. ADR-246.
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  createTenantId,
  type EventingCommands,
  type EventingCommandSender,
  type JsonValue,
} from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { EvaluationMicrobatchClockService } from "../../features/microbatch/services/evaluation-microbatch-clock.service.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import { microbatchRunDedupId, queuedTraceOf } from "../../rules/evaluation-microbatch.rules.ts";
import { EvaluationCommandDispatcherService } from "../../services/evaluation-command-dispatcher.service.ts";
import { RunOnlineEvaluationMicrobatchCommand } from "../evaluation-microbatch.commands.ts";
import type { EvaluationMicrobatchPipeline } from "../evaluation-microbatch.pipeline.ts";
import {
  EVALUATION_MICROBATCH_PIPELINE_NAME,
  EVALUATION_MICROBATCH_PROCESS_NAME,
  microbatchClockWake,
  RUN_ONLINE_EVALUATION_MICROBATCH_COMMAND_TYPE,
  type RunOnlineEvaluationMicrobatchCommandData,
} from "../evaluation-microbatch.process.ts";
import type { EvaluationProcessingPipeline } from "../evaluation-processing-definition.pipeline.ts";

const ARRIVED: ExecuteEvaluationCommandData = {
  tenantId: "project-a",
  traceId: "trace-1",
  evaluationId: "evaluation-arrived",
  evaluatorId: "monitor-1",
  evaluatorType: "langevals/llm_boolean",
  occurredAt: 1_700_000_000_000,
};

async function queueFor(projectIds: string[]) {
  const queue = MemoryEvaluationMicrobatchQueueRepository.create();
  for (const projectId of projectIds) {
    await queue.enqueue({
      projectId,
      monitorId: "monitor-1",
      slot: "trace-1",
      entry: queuedTraceOf({ ...ARRIVED, tenantId: projectId }),
      now: 1,
      maxQueued: 10,
    });
  }
  return queue;
}

function clockWith(queue: MemoryEvaluationMicrobatchQueueRepository) {
  const sent: { data: RunOnlineEvaluationMicrobatchCommandData; jobId: string }[] = [];
  const clock = EvaluationMicrobatchClockService.create({
    runner: {
      runProject: vi.fn(async () => undefined),
      listQueuedProjects: (input) => queue.findProjects(input),
    },
  });
  const definition = clock.pipeline({ deleteDispatchedBefore: vi.fn(async () => 0) });
  clock.connect(
    createApiFixture<EventingCommands<EvaluationMicrobatchPipeline>>({
      runOnlineEvaluationMicrobatch: createApiFixture<
        EventingCommandSender<RunOnlineEvaluationMicrobatchCommandData>
      >({
        send: async (data) => {
          sent.push({ data, jobId: microbatchRunDedupId(data) });
        },
      }),
    }),
  );
  return { definition, sent };
}

describe("the micro-batch pipeline", () => {
  it("wakes every 60 seconds under its own pipeline and process names", async () => {
    const { definition } = clockWith(await queueFor([]));
    const process = definition.processManagers.get(EVALUATION_MICROBATCH_PROCESS_NAME);

    expect(definition.metadata.name).toBe(EVALUATION_MICROBATCH_PIPELINE_NAME);
    expect(process?.config.schedule).toMatchObject({ everyMs: 60_000 });
  });

  it("keeps a resent tick's run deduplicated after the first run was taken", async () => {
    const { definition } = clockWith(await queueFor([]));
    const run = definition.commands.find(
      (command) => command.definition.name === "runOnlineEvaluationMicrobatch",
    );
    const deduplication = run?.definition.options?.deduplication;
    const makeId = typeof deduplication === "object" ? deduplication.makeId : undefined;
    const wake = { tenantId: "project-a", occurredAt: 60_000 };

    expect(deduplication).toMatchObject({ shouldSurviveDispatch: true, ttlMs: 120_000 });
    expect(makeId?.(wake as never)).toBe(microbatchRunDedupId(wake));
    expect(makeId?.({ ...wake, occurredAt: 120_000 } as never)).not.toBe(
      microbatchRunDedupId(wake),
    );
  });

  it("ticks once per wake and prunes at most once an hour", () => {
    const intent = (intentType: string, messageKey: string, payload: JsonValue) => ({
      intentType,
      messageKey,
      payload,
    });
    const first = microbatchClockWake({ lastTickAt: null, lastPruneAt: null }, {
      at: 0,
      intent,
    } as never);
    const second = microbatchClockWake(first.state, { at: 60_000, intent } as never);

    expect(first.intents?.map((one) => one.messageKey)).toEqual(["tick:0", "prune:0"]);
    expect(second.intents?.map((one) => one.messageKey)).toEqual(["tick:60000"]);
  });

  /** @scenario "The tick sends one run per project with queued traces" */
  it("sends one run per project with queued traces, keyed by the project and the tick", async () => {
    const { definition, sent } = clockWith(await queueFor(["project-a", "project-b"]));
    const tick = definition.processManagers.get(EVALUATION_MICROBATCH_PROCESS_NAME)!.config.intents!
      .tick!;

    await tick.run({ scheduledFor: 120_000 } as never, {} as never);

    expect(
      sent.map((one) => one.data).toSorted((a, b) => (a.tenantId < b.tenantId ? -1 : 1)),
    ).toEqual([
      { tenantId: "project-a", occurredAt: 120_000 },
      { tenantId: "project-b", occurredAt: 120_000 },
    ]);
    expect(sent.map((one) => one.jobId)).toContain("microbatch:project-a:120000");
  });
});

describe("the command that runs one project's tick", () => {
  /** @scenario "A run is told the tick it is for" */
  it("passes the scheduled time as the run's tick", async () => {
    const runProject = vi.fn(async () => undefined);
    const tickAt = Date.UTC(2026, 11, 24, 9, 15);

    await RunOnlineEvaluationMicrobatchCommand.create({ runProject }).handle({
      tenantId: createTenantId("project-a"),
      aggregateId: "project-a",
      type: RUN_ONLINE_EVALUATION_MICROBATCH_COMMAND_TYPE,
      data: { tenantId: "project-a", occurredAt: tickAt },
    });

    expect(runProject).toHaveBeenCalledWith({ projectId: "project-a", tickAt });
  });
});

describe("a matched trace the micro-batch sends", () => {
  /** @scenario "A resent matched trace runs the judge once" */
  it("keeps the arriving evaluation id under one micro-batch job id", async () => {
    const sends: { data: ExecuteEvaluationCommandData; jobId: string; delay: unknown }[] = [];
    const dispatcher = EvaluationCommandDispatcherService.create();
    dispatcher.connect(
      createApiFixture<EventingCommands<EvaluationProcessingPipeline>>({
        executeEvaluation: createApiFixture<EventingCommandSender<ExecuteEvaluationCommandData>>({
          send: async (data, options) => {
            const makeId = options?.deduplication?.makeId;
            sends.push({ data, jobId: makeId ? makeId(data) : "", delay: options?.delay });
          },
        }),
      }),
    );
    const matched = { ...ARRIVED, microbatch: { variables: { question: "refund?" } } };

    await dispatcher.sendMicrobatchMatch(matched);
    await dispatcher.sendMicrobatchMatch(matched);

    expect(sends.map((one) => one.data.evaluationId)).toEqual([
      "evaluation-arrived",
      "evaluation-arrived",
    ]);
    expect(new Set(sends.map((one) => one.jobId))).toEqual(
      new Set(["exec:project-a:microbatch:trace-1:monitor-1"]),
    );
    expect(sends[0]!.delay).toBe(0);
  });

  /** @scenario "Two results on one trace each run the evaluation after them" */
  it("sends two runs after two results on one trace under their own job ids", async () => {
    const sends: { data: ExecuteEvaluationCommandData; jobId: string }[] = [];
    const seen = new Set<string>();
    const dispatcher = EvaluationCommandDispatcherService.create();
    dispatcher.connect(
      createApiFixture<EventingCommands<EvaluationProcessingPipeline>>({
        executeEvaluation: createApiFixture<EventingCommandSender<ExecuteEvaluationCommandData>>({
          send: async (data, options) => {
            const makeId = options?.deduplication?.makeId;
            const jobId = makeId ? makeId(data) : "";
            if (seen.has(jobId)) return;
            seen.add(jobId);
            sends.push({ data, jobId });
          },
        }),
      }),
    );
    const after = (upstream: string) => ({
      ...ARRIVED,
      evaluationId: `dependent-${upstream}`,
      microbatch: { variables: null },
      dependency: { evaluatorId: "monitor-up", evaluationId: upstream, passed: false },
    });

    await dispatcher.sendMicrobatchMatch(after("result-1"));
    await dispatcher.sendMicrobatchMatch(after("result-2"));

    expect(sends.map((one) => one.data.dependency?.evaluationId)).toEqual(["result-1", "result-2"]);
    expect(sends.map((one) => one.jobId)).toEqual([
      "exec:project-a:microbatch:trace-1/dependent-result-1:monitor-1",
      "exec:project-a:microbatch:trace-1/dependent-result-2:monitor-1",
    ]);
  });
});
