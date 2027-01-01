/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (latency budget, parallel guardrails)
 */
import type { EvaluationApi, GuardrailCheckInput } from "@langwatch/evaluation-contract";
import {
  type EvaluatorEngine,
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailFailureMode,
  GatewayGuardrailResource,
  GuardrailWireDirection,
} from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { guardrailEvaluatorsWith } from "../../__tests__/support/guardrail-evaluators.fixture.ts";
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

/** What a guardrail with each failure mode answers when its monitors cannot be read. */
type FailureModeRow = {
  failureMode: GatewayGuardrailFailureMode;
  expected: Record<string, unknown>;
};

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
      evaluatorLabel: null,
      variables: null,
      usesMonitor: true,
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
    guardrailEvaluators: guardrailEvaluatorsWith(),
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
        const result = await Promise.race([
          run(input).catch((error: unknown) => {
            if (input.signal?.aborted) return "stopped" as const;
            throw error;
          }),
          stopped,
        ]);

        return result === "stopped"
          ? { status: "stopped", by: "cancelled" }
          : { status: "evaluated", result };
      },
    }),
  });

  return { service, signals, deadlinesMs };
}

const checkOf = ({ names, direction }: { names: string[]; direction: GuardrailWireDirection }) => ({
  projectId: PROJECT_ID,
  guardrailIds: names.map((name) => `gr-${name}`),
  direction,
});

/** The directions that have limits, and the one every guardrail but PII detection has. */
const REQUEST = { direction: "request", stored: "PRE", usualMs: 12_000 } as const;
const RESPONSE = { direction: "response", stored: "POST", usualMs: 12_000 } as const;
const PII_LIMIT_MS = 15_000;

/** A native Temporal clock is not faked, so a few real milliseconds may be gone from the limit. */
function expectTimeLeft({ leftMs, limitMs }: { leftMs: number | undefined; limitMs: number }) {
  expect(leftMs).toBeLessThanOrEqual(limitMs);
  expect(leftMs).toBeGreaterThan(limitMs - 500);
}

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

  describe("when PII detection and another guardrail check a request with tools", () => {
    /** @scenario "PII detection reads a request's tools before its messages" */
    it("gives PII detection the tools and MCP servers first, and the other the messages first", async () => {
      const inputs: Record<string, string> = {};
      const reads: Run = async (input) => {
        inputs[input.evaluatorType] = input.data.input;
        return passing;
      };
      const { service } = serviceWith({ runs: { [PII_DETECTION_EVALUATOR]: reads, judge: reads } });
      const content = {
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "lookup" }],
        mcps: [{ server: "docs" }],
      };

      const verdict = service.check({
        ...checkOf({ names: [PII_DETECTION_EVALUATOR, "judge"], direction: "request" }),
        content,
      });
      await vi.runAllTimersAsync();
      await verdict;

      const [messages, tools, mcps] = [content.messages, content.tools, content.mcps].map((part) =>
        JSON.stringify(part),
      );
      expect(inputs[PII_DETECTION_EVALUATOR]).toBe(`${tools}\n${mcps}\n${messages}`);
      expect(inputs.judge).toBe(`${messages}\n${tools}\n${mcps}`);
    });
  });

  describe("when a conversation's next turn only appends a message", () => {
    /** @scenario "PII detection reads a request's tools before its messages" */
    it("gives PII detection the earlier turn's text up to its closing bracket first", async () => {
      const seen: string[] = [];
      const reads: Run = async (input) => {
        seen.push(input.data.input);
        return passing;
      };
      const { service } = serviceWith({ runs: { [PII_DETECTION_EVALUATOR]: reads } });
      const turn = (messages: { role: string; content: string }[]) => ({
        messages,
        tools: [{ name: "lookup", description: "x".repeat(500) }],
        mcps: [{ server: "docs" }],
      });
      const first = [
        { role: "system", content: "y".repeat(500) },
        { role: "user", content: "hi" },
      ];
      const next = [...first, { role: "assistant", content: "hello" }];

      for (const messages of [first, next]) {
        const verdict = service.check({
          ...checkOf({ names: [PII_DETECTION_EVALUATOR], direction: "request" }),
          content: turn(messages),
        });
        await vi.runAllTimersAsync();
        await verdict;
      }

      const [earlier = "", later = ""] = seen;
      expect(later.startsWith(earlier.slice(0, -1))).toBe(true);
      expect(later.length).toBeGreaterThan(earlier.length);
    });
  });

  describe("when a request-direction guardrail runs past the deadline", () => {
    /** @scenario "the control plane stops a request-direction check at 12 seconds" */
    it("answers by the deadline with a retryable unanswered check and aborts the evaluator", async () => {
      const { service, signals } = serviceWith({ runs: { slow: hangsUntilAborted } });

      const verdict = service.check({
        projectId: PROJECT_ID,
        guardrailIds: ["gr-slow"],
        direction: "request",
      });
      await vi.advanceTimersByTimeAsync(12_000);

      await expect(verdict).resolves.toEqual({ status: "deadline_exceeded" });
      expect(signals.slow?.aborted).toBe(true);
    });

    /** @scenario "a fail-open guardrail allows when the deadline passes" */
    /** @scenario "an allow that no guardrail granted says why" */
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
      await vi.advanceTimersByTimeAsync(12_000);

      await expect(verdict).resolves.toMatchObject({
        verdict: { decision: "allow", reason: "guardrail did not answer in time" },
      });
    });
  });

  describe("when a response-direction guardrail runs past 12 seconds", () => {
    /** @scenario "the control plane stops a response-direction check at 12 seconds" */
    it.each([
      ["FAIL_CLOSED", { status: "deadline_exceeded" }],
      ["FAIL_OPEN", { status: "evaluated", verdict: { decision: "allow" } }],
    ] as const)("stops it then by its failure mode, %s", async (failureMode, expected) => {
      const { service, signals, deadlinesMs } = serviceWith({
        direction: "POST",
        runs: { judge: hangsUntilAborted },
        failureMode,
      });

      const answer = answerOf(service.check(checkOf({ names: ["judge"], direction: "response" })));
      await vi.advanceTimersByTimeAsync(11_999);
      expect(answer.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      await expect(answer.pending).resolves.toMatchObject(expected);
      expect(signals.judge?.aborted).toBe(true);
      expectTimeLeft({ leftMs: deadlinesMs.judge, limitMs: 12_000 });
    });
  });

  describe.each([REQUEST, RESPONSE])(
    "when a lookup of a $direction check hangs",
    ({ direction, stored, usualMs }) => {
      /** @scenario "the guardrail lookups stop at the direction's usual limit whatever evaluator they would have found" */
      it.each(["monitor", "guardrail"])(
        "answers at the usual limit, the %s lookup",
        async (which) => {
          const repository = guardrailsOf({
            rows: [{ name: "pii", evaluatorId: "pii", failureMode: "FAIL_CLOSED" }],
            direction: stored,
          });
          if (which === "guardrail") {
            vi.spyOn(repository, "findRunnableForCheck").mockReturnValue(
              new Promise(() => undefined),
            );
          }
          const service = GatewayGuardrailEvaluationService.create({
            repository,
            guardrailEvaluators: guardrailEvaluatorsWith(),
            monitors: createApiFixture<MonitorApi>({
              listEnabledGuardrailMonitors: () => new Promise<never>(() => undefined),
            }),
            evaluations: createApiFixture<EvaluationApi>({}),
          });

          const answer = answerOf(service.check(checkOf({ names: ["pii"], direction })));
          await vi.advanceTimersByTimeAsync(usualMs - 1);
          expect(answer.settled()).toBe(false);
          await vi.advanceTimersByTimeAsync(1);

          await expect(answer.pending).resolves.toEqual({ status: "deadline_exceeded" });
        },
      );
    },
  );

  describe.each([REQUEST, RESPONSE])(
    "when a $direction guardrail runs PII detection",
    ({ direction, stored }) => {
      const check = checkOf({ names: [PII_DETECTION_EVALUATOR], direction });

      /** @scenario "PII detection on a request or a response has 15 seconds" */
      it.each([
        [passing, "allow"],
        [failing, "block"],
      ] as const)(
        "waits for an answer after 13 seconds and follows it (%#)",
        async (result, decision) => {
          const { service, deadlinesMs } = serviceWith({
            direction: stored,
            runs: { [PII_DETECTION_EVALUATOR]: answersAfter({ ms: 13_000, result }) },
          });

          const answer = answerOf(service.check(check));
          await vi.advanceTimersByTimeAsync(12_999);
          expect(answer.settled()).toBe(false);
          await vi.advanceTimersByTimeAsync(1);

          await expect(answer.pending).resolves.toMatchObject({
            status: "evaluated",
            verdict: { decision },
          });
          expectTimeLeft({ leftMs: deadlinesMs[PII_DETECTION_EVALUATOR], limitMs: PII_LIMIT_MS });
        },
      );

      /** @scenario "the control plane stops PII detection at 15 seconds" */
      it.each([
        ["FAIL_CLOSED", { status: "deadline_exceeded" }],
        ["FAIL_OPEN", { status: "evaluated", verdict: { decision: "allow" } }],
      ] as const)(
        "stops it at 15 seconds by its failure mode, %s",
        async (failureMode, expected) => {
          const { service, signals } = serviceWith({
            direction: stored,
            runs: { [PII_DETECTION_EVALUATOR]: hangsUntilAborted },
            failureMode,
          });

          const answer = answerOf(service.check(check));
          await vi.advanceTimersByTimeAsync(PII_LIMIT_MS - 1);
          expect(answer.settled()).toBe(false);
          await vi.advanceTimersByTimeAsync(1);

          await expect(answer.pending).resolves.toMatchObject(expected);
          expect(signals[PII_DETECTION_EVALUATOR]?.aborted).toBe(true);
        },
      );
    },
  );

  describe.each([REQUEST, RESPONSE])(
    "when PII detection and another guardrail run on one $direction",
    ({ direction, stored, usualMs }) => {
      const check = checkOf({ names: [PII_DETECTION_EVALUATOR, "judge"], direction });
      const blockedByPii = { verdict: { policies_triggered: [`gr-${PII_DETECTION_EVALUATOR}`] } };

      /** @scenario "PII detection beside another guardrail leaves the other its usual limit" */
      it.each([
        ["FAIL_CLOSED", failing, blockedByPii],
        ["FAIL_OPEN", failing, blockedByPii],
        ["FAIL_CLOSED", passing, { status: "deadline_exceeded" }],
        ["FAIL_OPEN", passing, { status: "evaluated", verdict: { decision: "allow" } }],
      ] as const)(
        "stops a %s other at its limit and answers when PII detection has (%#)",
        async (failureMode, result, expected) => {
          const { service, signals, deadlinesMs } = serviceWith({
            direction: stored,
            runs: {
              [PII_DETECTION_EVALUATOR]: answersAfter({ ms: 13_000, result }),
              judge: hangsUntilAborted,
            },
            failureModes: { judge: failureMode },
          });

          const answer = answerOf(service.check(check));
          await vi.advanceTimersByTimeAsync(usualMs - 1);
          expect(signals.judge?.aborted).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
          expect(signals.judge?.aborted).toBe(true);
          expect(signals[PII_DETECTION_EVALUATOR]?.aborted).toBe(false);
          await vi.advanceTimersByTimeAsync(13_000 - usualMs - 1);
          expect(answer.settled()).toBe(false);
          await vi.advanceTimersByTimeAsync(1);

          await expect(answer.pending).resolves.toMatchObject(expected);
          expectTimeLeft({ leftMs: deadlinesMs.judge, limitMs: usualMs });
        },
      );

      /** @scenario "PII detection beside another guardrail leaves the other its usual limit" */
      it("stops PII detection at once when the other blocks", async () => {
        const { service, signals } = serviceWith({
          direction: stored,
          runs: {
            [PII_DETECTION_EVALUATOR]: hangsUntilAborted,
            judge: answersAfter({ ms: 300, result: failing }),
          },
        });

        const answer = answerOf(service.check(check));
        await vi.advanceTimersByTimeAsync(300);

        await expect(answer.pending).resolves.toMatchObject({
          verdict: { decision: "block", policies_triggered: ["gr-judge"] },
        });
        expect(signals[PII_DETECTION_EVALUATOR]?.aborted).toBe(true);
      });
    },
  );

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

  describe("when a guardrail has no verdict", () => {
    const broken: SingleEvaluationResult = {
      status: "error",
      error_type: "Error",
      details: "boom",
      traceback: [],
    };

    /** @scenario "A guardrail with no verdict is told apart from one that blocks" */
    it.each([
      ["the other allows", passing, { no_verdict: true, policies_triggered: ["gr-judge"] }],
      [
        "the other blocks later",
        failing,
        { reason: "PII detected", policies_triggered: ["gr-pii"] },
      ],
    ])("answers it when %s", async (_name, result, expected) => {
      const { service } = serviceWith({
        runs: { judge: async () => broken, pii: answersAfter({ ms: 100, result }) },
      });

      const answer = service.check(checkOf({ names: ["judge", "pii"], direction: "request" }));
      await vi.advanceTimersByTimeAsync(100);

      const { verdict } = (await answer) as { verdict: Record<string, unknown> };
      expect(verdict).toMatchObject({ decision: "block", ...expected });
      expect("no_verdict" in verdict).toBe("no_verdict" in expected);
    });

    const failedWith = (details: string) => async (): Promise<SingleEvaluationResult> => ({
      ...broken,
      details,
    });

    /** @scenario "A guardrail says whether the same call may get a verdict the next time" */
    it.each([
      ["its model is rate limited", { judge: failedWith("429 too many requests") }, true],
      ["its model did not answer in time", { judge: failedWith("request timed out") }, true],
      ["its model is down", { judge: failedWith("503 service unavailable") }, true],
      ["its key is refused", { judge: failedWith("401 Incorrect API key provided") }, false],
      [
        "one of two would fail again",
        { judge: failedWith("429 too many requests"), pii: failedWith("boom") },
        false,
      ],
    ])("is retryable or not when %s", async (_name, runs, isRetryable) => {
      const { service } = serviceWith({ runs });

      const answer = await service.check(
        checkOf({ names: Object.keys(runs) as (keyof typeof runs)[], direction: "request" }),
      );

      const { verdict } = answer as { verdict: Record<string, unknown> };
      expect(verdict).toMatchObject({ decision: "block", no_verdict: true });
      expect(verdict.retryable).toBe(isRetryable ? true : undefined);
    });

    /** @scenario "A guardrail LangWatch failed to run is not the customer's fault" */
    it.each([
      ["refuses without a reason", "FAIL_CLOSED", { status: "deadline_exceeded" }],
      [
        "allows and says why",
        "FAIL_OPEN",
        {
          status: "evaluated",
          verdict: { decision: "allow", reason: expect.stringContaining("failed on our side") },
        },
      ],
    ] as const)("%s when its evaluator failed on our side", async (_name, failureMode, answer) => {
      const { service } = serviceWith({
        runs: { judge: failedWith("500 Internal Server Error") },
        failureMode,
      });

      await expect(
        service.check(checkOf({ names: ["judge"], direction: "request" })),
      ).resolves.toMatchObject(answer);
    });

    /** @scenario "A guardrail LangWatch failed to run is not the customer's fault" */
    it("answers without a verdict or a reason when running it threw", async () => {
      const { service } = serviceWith({
        runs: {
          judge: async () => {
            throw new Error("connection lost");
          },
        },
      });

      await expect(
        service.check(checkOf({ names: ["judge"], direction: "request" })),
      ).resolves.toEqual({ status: "deadline_exceeded" });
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

    /** @scenario "the control plane sets no deadline for a stream chunk" */
    it.each(["judge", PII_DETECTION_EVALUATOR])(
      "lets %s run until the data plane cancels it",
      async (name) => {
        const { service, signals, deadlinesMs } = serviceWith({
          direction: "STREAM_CHUNK",
          runs: { [name]: hangsUntilAborted },
        });
        const caller = new AbortController();

        const answer = answerOf(
          service.check({
            ...checkOf({ names: [name], direction: "stream_chunk" }),
            signal: caller.signal,
          }),
        );
        await vi.advanceTimersByTimeAsync(60_000);
        expect(answer.settled()).toBe(false);
        expect(deadlinesMs).toEqual({ [name]: undefined });

        caller.abort();
        await answer.pending;
        expect(signals[name]?.aborted).toBe(true);
      },
    );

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
    /** @scenario "The evaluate API and guardrails name the saved evaluator they run" */
    it("hands the monitor's workflow and evaluator to the guardrail check", async () => {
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

      expect(seen.map((input) => [input.workflowId, input.evaluatorId])).toEqual([
        ["workflow_1", "workflow"],
      ]);
    });
  });

  describe("when a guardrail's judge cannot run because its provider key is invalid", () => {
    const keyRejected: SingleEvaluationResult = {
      status: "error",
      error_type: "AuthenticationError",
      details:
        "Error code: 401 - Incorrect API key provided: sk-proj-abcd************wxyz. You can find your API key at https://platform.openai.com/account/api-keys.",
      traceback: [],
    };

    /** @scenario "a fail-closed guardrail whose judge key is rejected blocks with a named reason and no key text" */
    it("blocks a fail-closed guardrail with a named reason that echoes nothing of the provider", async () => {
      const { service } = serviceWith({ runs: { judge: async () => keyRejected } });

      const answer = await service.check(checkOf({ names: ["judge"], direction: "request" }));

      expect(answer).toMatchObject({
        status: "evaluated",
        verdict: { decision: "block", no_verdict: true },
      });
      const reason = answer.status === "evaluated" ? (answer.verdict.reason ?? "") : "";
      expect(reason).not.toMatch(/sk-|abcd|wxyz|Incorrect API key/);
      expect(reason).toContain("could not run");
      expect(reason).toContain("Model Providers");
    });

    /** @scenario "a fail-open guardrail whose judge key is rejected lets the request through" */
    it("allows a fail-open guardrail", async () => {
      const { service } = serviceWith({
        runs: { judge: async () => keyRejected },
        failureMode: "FAIL_OPEN",
      });

      await expect(
        service.check(checkOf({ names: ["judge"], direction: "request" })),
      ).resolves.toMatchObject({
        status: "evaluated",
        verdict: { decision: "allow", reason: expect.stringContaining("could not run") },
      });
    });
  });

  describe("when a guardrail's check cannot run on this server", () => {
    /** @scenario "a guardrail whose check cannot run on the server names what is missing" */
    it.each(Object.values(EXACT_CHECK_UNAVAILABLE_TEXTS))(
      "blocks and says: %s",
      async (details) => {
        const missing: SingleEvaluationResult = {
          status: "error",
          error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
          details,
          traceback: [],
        };
        const { service } = serviceWith({ runs: { judge: async () => missing } });

        const answer = await service.check(checkOf({ names: ["judge"], direction: "request" }));

        expect(answer).toMatchObject({
          status: "evaluated",
          verdict: { decision: "block", reason: expect.stringContaining(details) },
        });
      },
    );
  });

  describe("when every guardrail passes", () => {
    /** @scenario "an allow that no guardrail granted says why" */
    it("allows with no reason", async () => {
      const { service } = serviceWith({
        runs: { a: async () => passing, b: async () => passing },
      });

      await expect(
        service.check({
          projectId: PROJECT_ID,
          guardrailIds: ["gr-a", "gr-b"],
          direction: "request",
        }),
      ).resolves.toMatchObject({
        status: "evaluated",
        verdict: { decision: "allow", reason: null },
      });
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
        guardrailEvaluators: guardrailEvaluatorsWith(),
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

  describe("when a guardrail's evaluator has no enabled monitor", () => {
    /** @scenario "the gateway allows a request whose PII detection is switched off" */
    it.each([
      { evaluator: "switched-off PII detection", isSwitchedOff: true, decision: "allow" },
      { evaluator: "any other evaluator", isSwitchedOff: false, decision: "block" },
    ])("answers $decision for $evaluator", async ({ isSwitchedOff, decision }) => {
      const service = GatewayGuardrailEvaluationService.create({
        repository: guardrailsOf({
          rows: [{ name: "check", evaluatorId: "evaluator_check", failureMode: "FAIL_CLOSED" }],
        }),
        guardrailEvaluators: guardrailEvaluatorsWith(),
        monitors: createApiFixture<MonitorApi>({ listEnabledGuardrailMonitors: async () => [] }),
        evaluations: createApiFixture<EvaluationApi>({
          isPiiGuardrailSwitchedOff: async ({ evaluatorId }) =>
            isSwitchedOff && evaluatorId === "evaluator_check",
        }),
      });

      const answer = await service.check(checkOf({ names: ["check"], direction: "request" }));

      expect(answer).toMatchObject({ status: "evaluated", verdict: { decision } });
    });

    /** @scenario "a guardrail whose monitor cannot be read follows its failure mode" */
    it.each<FailureModeRow>([
      {
        failureMode: "FAIL_OPEN",
        expected: { status: "evaluated", verdict: { decision: "allow" } },
      },
      { failureMode: "FAIL_CLOSED", expected: { status: "deadline_exceeded" } },
    ])("answers $expected.status for $failureMode when the lookup fails", async (row) => {
      const service = GatewayGuardrailEvaluationService.create({
        repository: guardrailsOf({
          rows: [{ name: "lost", evaluatorId: "lost", failureMode: row.failureMode }],
        }),
        guardrailEvaluators: guardrailEvaluatorsWith(),
        monitors: createApiFixture<MonitorApi>({ listEnabledGuardrailMonitors: async () => [] }),
        evaluations: createApiFixture<EvaluationApi>({
          isPiiGuardrailSwitchedOff: async () => {
            throw new Error("the monitors cannot be read");
          },
        }),
      });

      const answer = await service.check(checkOf({ names: ["lost"], direction: "request" }));

      expect(answer).toMatchObject(row.expected);
    });

    /** @scenario "a block wins over a guardrail whose monitor is still being read" */
    it("answers the other guardrail's block while the lookup never answers", async () => {
      const service = GatewayGuardrailEvaluationService.create({
        repository: guardrailsOf({
          rows: [
            { name: "lost", evaluatorId: "lost", failureMode: "FAIL_CLOSED" },
            { name: "judge", evaluatorId: "judge", failureMode: "FAIL_CLOSED" },
          ],
        }),
        guardrailEvaluators: guardrailEvaluatorsWith(),
        monitors: createApiFixture<MonitorApi>({
          listEnabledGuardrailMonitors: async () => [
            { id: "mon-judge", evaluatorId: "judge", checkType: "judge", parameters: {} },
          ],
        }),
        evaluations: createApiFixture<EvaluationApi>({
          isPiiGuardrailSwitchedOff: () => new Promise<boolean>(() => {}),
          checkGuardrail: async () => ({ status: "evaluated", result: failing }),
        }),
      });

      const answer = await service.check(
        checkOf({ names: ["lost", "judge"], direction: "request" }),
      );

      expect(answer).toMatchObject({
        status: "evaluated",
        verdict: { decision: "block", reason: "PII detected" },
      });
    });
  });

  describe("when a guardrail's monitor runs an LLM judge whose failOn is true", () => {
    /** @scenario The evaluate API and guardrails read the judge's failing answers too */
    it("checks the guardrail with that judge engine", async () => {
      const engine: EvaluatorEngine = {
        kind: "llm_judge",
        resultType: "pass_fail",
        failOn: ["true"],
      };
      const checked: GuardrailCheckInput[] = [];
      const service = GatewayGuardrailEvaluationService.create({
        repository: guardrailsOf({
          rows: [{ name: "judge", evaluatorId: "evaluator_judge", failureMode: "FAIL_CLOSED" }],
          direction: "POST",
        }),
        guardrailEvaluators: guardrailEvaluatorsWith(),
        monitors: createApiFixture<MonitorApi>({
          listEnabledGuardrailMonitors: async () => [
            {
              id: "mon-judge",
              evaluatorId: "evaluator_judge",
              checkType: "langevals/llm_boolean",
              parameters: {},
              verdictEngine: engine,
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
        guardrailIds: ["gr-judge"],
        direction: "response",
      });
      await vi.runAllTimersAsync();
      await verdict;

      expect(checked).toEqual([expect.objectContaining({ verdictEngine: engine })]);
    });
  });
});
