/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (latency budget, parallel guardrails)
 */
import type { EvaluationApi, GuardrailCheckInput } from "@langwatch/evaluation-contract";
import {
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailFailureMode,
  GatewayGuardrailResource,
} from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";

const PROJECT_ID = "proj-1";
const failing: SingleEvaluationResult = {
  status: "processed",
  passed: false,
  details: "PII detected",
  cost: { amount: 0.01, currency: "USD" },
};
const passing: SingleEvaluationResult = {
  status: "processed",
  passed: true,
  cost: { amount: 0.02, currency: "USD" },
};

type Run = (input: GuardrailCheckInput) => Promise<SingleEvaluationResult>;

/** A run that only ends when its signal aborts, like a judge that honours cancellation. */
const hangsUntilAborted: Run = (input) =>
  new Promise((_resolve, reject) => {
    input.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });

/** A run that answers after a while. */
const answersAfter =
  ({ ms, result }: { ms: number; result: SingleEvaluationResult }): Run =>
  () =>
    new Promise((resolve) => setTimeout(() => resolve(result), ms));

/** The module's own repository over the named live guardrails of the project. */
function guardrailsOf({
  rows,
  direction = "PRE",
}: {
  rows: Pick<GatewayGuardrailResource, "name" | "evaluatorId" | "failureMode">[];
  direction?: GatewayGuardrailDirection | undefined;
}): MemoryGatewayGuardrailRepository {
  const store = MemoryGatewayStore.create();
  const at = new Date(0);
  for (const row of rows) {
    const id = `gr-${row.name}`;
    store.guardrails.set(id, {
      ...row,
      id,
      projectId: PROJECT_ID,
      description: null,
      direction,
      createdById: "user-1",
      updatedById: "user-1",
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    });
  }
  return MemoryGatewayGuardrailRepository.create(store);
}

function serviceWith({
  runs,
  failureMode = "FAIL_CLOSED",
  failureModes = {},
  direction,
  mappings,
  workflowId,
}: {
  runs: Record<string, Run>;
  failureMode?: GatewayGuardrailFailureMode;
  /** The guardrails whose failure mode is not `failureMode`, by the run's name. */
  failureModes?: Record<string, GatewayGuardrailFailureMode>;
  /** The direction the guardrails are set up for; requests by default. */
  direction?: GatewayGuardrailDirection;
  mappings?: EnabledGuardrailMonitor["mappings"];
  workflowId?: string;
}) {
  const names = Object.keys(runs);
  const signals: Record<string, AbortSignal | undefined> = {};
  const deadlinesMs: Record<string, number | undefined> = {};
  const service = GatewayGuardrailEvaluationService.create({
    repository: guardrailsOf({
      rows: names.map((name) => ({
        name,
        evaluatorId: name,
        failureMode: failureModes[name] ?? failureMode,
      })),
      direction,
    }),
    monitors: createApiFixture<MonitorApi>({
      listEnabledGuardrailMonitors: async () =>
        names.map((name) => ({
          id: `mon-${name}`,
          evaluatorId: name,
          checkType: name,
          parameters: {},
          ...(mappings === undefined ? {} : { mappings }),
          ...(workflowId === undefined ? {} : { workflowId }),
        })),
    }),
    evaluations: createApiFixture<EvaluationApi>({
      // Like evaluation's own check: "stopped" once the signal aborts, whatever the run does.
      checkGuardrail: async (input) => {
        signals[input.evaluatorType] = input.signal;
        deadlinesMs[input.evaluatorType] = input.deadlineMs;
        const run = runs[input.evaluatorType];
        if (!run) throw new Error(`no run for ${input.evaluatorType}`);
        const stopped = new Promise<"stopped">((resolve) =>
          input.signal?.addEventListener("abort", () => resolve("stopped"), { once: true }),
        );
        const result = await Promise.race([run(input).catch(() => "stopped" as const), stopped]);

        return result === "stopped"
          ? { status: "stopped", by: "cancelled" }
          : { status: "evaluated", result };
      },
    }),
  });

  return { service, signals, deadlinesMs };
}

const requestFor = (names: string[]) => ({
  projectId: PROJECT_ID,
  guardrailIds: names.map((name) => `gr-${name}`),
  direction: "request" as const,
});

/** The pending answer, and whether it has come yet. */
function answerOf(pending: ReturnType<GatewayGuardrailEvaluationService["check"]>) {
  let settled = false;
  const marked = pending.finally(() => (settled = true));
  return { pending: marked, settled: () => settled };
}

describe("GatewayGuardrailEvaluationService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when a request-direction guardrail runs past the deadline", () => {
    /** @scenario "the control plane stops a request-direction check at its 800ms deadline" */
    it("answers by the deadline with a retryable unanswered check and aborts the evaluator", async () => {
      const { service, signals } = serviceWith({ runs: { slow: hangsUntilAborted } });

      const verdict = service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-slow"],
        direction: "request",
      });
      await vi.advanceTimersByTimeAsync(800);

      await expect(verdict).resolves.toEqual({ status: "deadline_exceeded" });
      expect(signals.slow?.aborted).toBe(true);
    });

    /** @scenario "a fail-open guardrail allows when the deadline passes" */
    it("allows a fail-open guardrail even when its evaluator ignores the signal", async () => {
      const { service } = serviceWith({
        runs: { slow: () => new Promise<never>(() => undefined) },
        failureMode: "FAIL_OPEN",
      });

      const verdict = service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-slow"],
        direction: "request",
      });
      await vi.advanceTimersByTimeAsync(800);

      await expect(verdict).resolves.toMatchObject({ verdict: { decision: "allow" } });
    });

    /** @scenario "the guardrail lookups stop at 800ms whatever evaluator they would have found" */
    it("answers at 800 ms when the monitor lookup of a PII guardrail hangs", async () => {
      const service = GatewayGuardrailEvaluationService.create({
        repository: guardrailsOf({
          rows: [{ name: "pii", evaluatorId: "pii", failureMode: "FAIL_CLOSED" }],
        }),
        monitors: createApiFixture<MonitorApi>({
          listEnabledGuardrailMonitors: () => new Promise<never>(() => undefined),
        }),
        evaluations: createApiFixture<EvaluationApi>({}),
      });

      const answer = answerOf(service.check(requestFor(["pii"])));
      await vi.advanceTimersByTimeAsync(799);
      expect(answer.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      await expect(answer.pending).resolves.toEqual({ status: "deadline_exceeded" });
    });

    /** @scenario "the guardrail lookups stop at 800ms whatever evaluator they would have found" */
    it("answers by the deadline even when the guardrail lookup hangs", async () => {
      const repository = guardrailsOf({ rows: [] });
      vi.spyOn(repository, "findRunnableForCheck").mockReturnValue(new Promise(() => undefined));
      const service = GatewayGuardrailEvaluationService.create({
        repository,
        monitors: createApiFixture<MonitorApi>({}),
        evaluations: createApiFixture<EvaluationApi>({}),
      });

      const verdict = service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-slow"],
        direction: "request",
      });
      await vi.advanceTimersByTimeAsync(800);

      await expect(verdict).resolves.toEqual({ status: "deadline_exceeded" });
    });
  });

  describe("when a request-direction guardrail runs PII detection", () => {
    /** @scenario "PII detection on a request has 4.5 seconds" */
    it.each([
      [passing, "allow"],
      [failing, "block"],
    ] as const)(
      "waits for an answer after 2 seconds and follows it (%#)",
      async (result, decision) => {
        const { service, deadlinesMs } = serviceWith({
          runs: { [PII_DETECTION_EVALUATOR]: answersAfter({ ms: 2_000, result }) },
        });

        const answer = answerOf(service.check(requestFor([PII_DETECTION_EVALUATOR])));
        await vi.advanceTimersByTimeAsync(1_999);
        expect(answer.settled()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await expect(answer.pending).resolves.toMatchObject({
          status: "evaluated",
          verdict: { decision },
        });
        expect(deadlinesMs[PII_DETECTION_EVALUATOR]).toBe(4_500);
      },
    );

    /** @scenario "the control plane stops PII detection on a request at 4.5 seconds" */
    it.each([
      ["FAIL_CLOSED", { status: "deadline_exceeded" }],
      ["FAIL_OPEN", { status: "evaluated", verdict: { decision: "allow" } }],
    ] as const)(
      "stops it at 4.5 seconds by its failure mode, %s",
      async (failureMode, expected) => {
        const { service, signals } = serviceWith({
          runs: { [PII_DETECTION_EVALUATOR]: hangsUntilAborted },
          failureMode,
        });

        const answer = answerOf(service.check(requestFor([PII_DETECTION_EVALUATOR])));
        await vi.advanceTimersByTimeAsync(4_499);
        expect(answer.settled()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await expect(answer.pending).resolves.toMatchObject(expected);
        expect(signals[PII_DETECTION_EVALUATOR]?.aborted).toBe(true);
      },
    );
  });

  describe("when PII detection and another guardrail run on one request", () => {
    const names = [PII_DETECTION_EVALUATOR, "judge"];

    /** @scenario "PII detection beside another request guardrail leaves the other its 800ms" */
    it.each([
      [
        "FAIL_CLOSED",
        failing,
        { verdict: { policies_triggered: [`gr-${PII_DETECTION_EVALUATOR}`] } },
      ],
      [
        "FAIL_OPEN",
        failing,
        { verdict: { policies_triggered: [`gr-${PII_DETECTION_EVALUATOR}`] } },
      ],
      ["FAIL_CLOSED", passing, { status: "deadline_exceeded" }],
      ["FAIL_OPEN", passing, { status: "evaluated", verdict: { decision: "allow" } }],
    ] as const)(
      "stops a %s other at 800 ms and answers when PII detection has (%#)",
      async (failureMode, result, expected) => {
        const { service, signals, deadlinesMs } = serviceWith({
          runs: {
            [PII_DETECTION_EVALUATOR]: answersAfter({ ms: 2_000, result }),
            judge: hangsUntilAborted,
          },
          failureModes: { judge: failureMode },
        });

        const answer = answerOf(service.check(requestFor(names)));
        await vi.advanceTimersByTimeAsync(799);
        expect(signals.judge?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(signals.judge?.aborted).toBe(true);
        expect(signals[PII_DETECTION_EVALUATOR]?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1_199);
        expect(answer.settled()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await expect(answer.pending).resolves.toMatchObject(expected);
        expect(deadlinesMs.judge).toBe(800);
      },
    );

    /** @scenario "PII detection beside another request guardrail leaves the other its 800ms" */
    it("stops PII detection at once when the other blocks", async () => {
      const { service, signals } = serviceWith({
        runs: {
          [PII_DETECTION_EVALUATOR]: hangsUntilAborted,
          judge: answersAfter({ ms: 300, result: failing }),
        },
      });

      const answer = answerOf(service.check(requestFor(names)));
      await vi.advanceTimersByTimeAsync(300);

      await expect(answer.pending).resolves.toMatchObject({
        verdict: { decision: "block", policies_triggered: ["gr-judge"] },
      });
      expect(signals[PII_DETECTION_EVALUATOR]?.aborted).toBe(true);
    });
  });

  describe("when one of several guardrails blocks", () => {
    /** @scenario "a guardrail that blocks cancels the evaluators still running" */
    it("aborts the others and reports only the blocking policy", async () => {
      const { service, signals } = serviceWith({
        direction: "POST",
        runs: { pii: async () => failing, judge: hangsUntilAborted },
      });

      const verdict = await service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-pii", "gr-judge"],
        direction: "response",
      });

      expect(verdict).toMatchObject({
        verdict: { decision: "block", policies_triggered: ["gr-pii"] },
      });
      expect(signals.judge?.aborted).toBe(true);
    });
  });

  describe("when the caller cancels the check", () => {
    /** @scenario "the caller's cancellation reaches the evaluator" */
    it("aborts the evaluator and fails closed", async () => {
      const { service, signals } = serviceWith({
        direction: "POST",
        runs: { judge: hangsUntilAborted },
      });
      const caller = new AbortController();

      const verdict = service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-judge"],
        direction: "response",
        signal: caller.signal,
      });
      await vi.advanceTimersByTimeAsync(0);
      caller.abort();

      await expect(verdict).resolves.toMatchObject({
        verdict: { decision: "block", reason: "guardrail check was cancelled" },
      });
      expect(signals.judge?.aborted).toBe(true);
    });
  });

  describe("when the gateway checks a chunk of a streamed reply", () => {
    /** @scenario "A guardrail passes its direction to the evaluation" */
    it("hands the stream chunk direction to the evaluation", async () => {
      const seen: GuardrailCheckInput[] = [];
      const { service } = serviceWith({
        direction: "STREAM_CHUNK",
        runs: {
          judge: async (input) => {
            seen.push(input);
            return passing;
          },
        },
      });

      await service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-judge"],
        direction: "stream_chunk",
        content: { chunk: "a chunk" },
      });

      expect(seen.map((input) => input.direction)).toEqual(["stream_chunk"]);
    });

    it("allows a chunk the evaluation skipped, even on a fail-closed guardrail", async () => {
      const { service } = serviceWith({
        direction: "STREAM_CHUNK",
        runs: {
          judge: async () => ({
            status: "skipped",
            // As the evaluation's one skip wording writes it.
            details: "Instant Evals skipped this evaluation: guardrail_stream_chunk",
          }),
        },
      });

      await expect(
        service.check({
          projectId: PROJECT_ID,
          guardrailIds: ["gr-judge"],
          direction: "stream_chunk",
          content: { chunk: "a chunk" },
        }),
      ).resolves.toMatchObject({ status: "evaluated", verdict: { decision: "allow" } });
    });
  });

  describe("when the guardrail's monitor maps variables", () => {
    /** @scenario "the gateway hands the monitor's mappings to the guardrail check" */
    it("hands the monitor's mappings to the guardrail check", async () => {
      const mappings = { mapping: { question: { source: "input" } }, expansions: [] };
      const seen: GuardrailCheckInput[] = [];
      const { service } = serviceWith({
        mappings,
        runs: {
          judge: async (input) => {
            seen.push(input);
            return passing;
          },
        },
      });

      await service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-judge"],
        direction: "request",
        content: { messages: "hello" },
      });

      expect(seen.map((input) => input.mappings)).toEqual([mappings]);
    });
  });

  describe("when the guardrail's monitor runs a saved workflow evaluator", () => {
    /** @scenario "the gateway hands a workflow evaluator's saved workflow to the guardrail check" */
    it("hands the monitor's workflow to the guardrail check", async () => {
      const seen: GuardrailCheckInput[] = [];
      const { service } = serviceWith({
        workflowId: "workflow_1",
        runs: {
          workflow: async (input) => {
            seen.push(input);
            return passing;
          },
        },
      });

      await service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-workflow"],
        direction: "request",
        content: { messages: "hello" },
      });

      expect(seen.map((input) => input.workflowId)).toEqual(["workflow_1"]);
    });
  });

  describe("when every guardrail passes", () => {
    it("allows", async () => {
      const { service } = serviceWith({
        runs: { a: async () => passing, b: async () => passing },
      });

      await expect(
        service.check({
          projectId: PROJECT_ID,
          guardrailIds: ["gr-a", "gr-b"],
          direction: "request",
        }),
      ).resolves.toMatchObject({ status: "evaluated", verdict: { decision: "allow" } });
    });
  });

  describe("when a guardrail's monitor resolved an evaluator version", () => {
    /** @scenario A gateway guardrail runs the code of the version its monitor resolves */
    it("checks the guardrail at that version", async () => {
      const checked: GuardrailCheckInput[] = [];
      const service = GatewayGuardrailEvaluationService.create({
        repository: guardrailsOf({
          rows: [{ name: "code", evaluatorId: "evaluator_code", failureMode: "FAIL_CLOSED" }],
          direction: "POST",
        }),
        monitors: createApiFixture<MonitorApi>({
          listEnabledGuardrailMonitors: async () => [
            {
              id: "mon-code",
              evaluatorId: "evaluator_code",
              checkType: "code/evaluator_code",
              parameters: {},
              evaluatorLabel: "production",
              evaluatorVersion: 3,
            },
          ],
        }),
        evaluations: createApiFixture<EvaluationApi>({
          checkGuardrail: async (input) => {
            checked.push(input);
            return { status: "evaluated", result: passing };
          },
        }),
      });

      const verdict = service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-code"],
        direction: "response",
      });
      await vi.runAllTimersAsync();
      await verdict;

      expect(checked).toEqual([
        expect.objectContaining({ evaluatorType: "code/evaluator_code", evaluatorVersion: 3 }),
      ]);
    });
  });
});
