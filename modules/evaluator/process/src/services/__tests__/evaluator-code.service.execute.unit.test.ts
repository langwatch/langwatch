import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { EXACT_CHECK_ENGINE_UNAVAILABLE, type Evaluator } from "@langwatch/evaluator-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import {
  WorkflowEngineNotConfiguredError,
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
  WorkflowRunnerStartingError,
  type StudioClientEvent,
  type WorkflowApi,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import type { EvaluatorRepository } from "../../repositories/evaluator.repository.ts";
import type { EvaluatorCodeExecution } from "../evaluator-code-execution.service.ts";
import { EvaluatorCodeService } from "../evaluator-code.service.ts";

const savedEvaluator: Evaluator = {
  id: "evaluator_code_errors_test",
  projectId: "test-project-id",
  name: "Conversion Test Evaluator",
  slug: "conversion-test-evaluator",
  type: "code",
  config: {
    code: "class Code:\n    def __call__(self, output: str):\n        ...\n",
    inputs: [{ identifier: "output", type: "str" }],
    outputs: [
      { identifier: "passed", type: "bool" },
      { identifier: "score", type: "float" },
    ],
  },
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function notUsedHere(): Promise<never> {
  return Promise.reject(new Error("this repository member is not used in this case"));
}

function unusedRepository(): EvaluatorRepository {
  return {
    findById: notUsedHere,
    findByIdAcrossProjects: notUsedHere,
    findBySlug: notUsedHere,
    findByWorkflow: notUsedHere,
    findByIdOrSlug: notUsedHere,
    findAll: notUsedHere,
    countActiveByProjects: notUsedHere,
    countByModel: notUsedHere,
    findModelUses: notUsedHere,
    findPromptConditions: notUsedHere,
    findPinnedWorkflowVersionIds: notUsedHere,
    findCopies: notUsedHere,
    create: notUsedHere,
    update: notUsedHere,
    archive: notUsedHere,
    updateNameAndConfig: notUsedHere,
    findVersions: notUsedHere,
    findIdsHoldingTypes: notUsedHere,
    findVersion: notUsedHere,
    latestVersionNumbers: notUsedHere,
    findLabels: notUsedHere,
    assignLabel: notUsedHere,
    removeLabel: notUsedHere,
    findUnversioned: notUsedHere,
    backfillFirstVersion: notUsedHere,
    findWithWorkflowPins: notUsedHere,
    findVersionsRunning: notUsedHere,
    clearWorkflowPins: notUsedHere,
    appendEngineMove: notUsedHere,
  };
}

function buildService(codeExecution: EvaluatorCodeExecution, logger = createTestLogger().logger) {
  const repository: EvaluatorRepository = {
    ...unusedRepository(),
    findById: async () => savedEvaluator,
  };
  const workflows = {
    enrichStudioEvent: async ({ event }: { event: StudioClientEvent }) => event,
  } as never;

  return EvaluatorCodeService.create({
    repository,
    workflows,
    codeExecution,
    generateId: () => "fixed-id",
    logger,
  });
}

describe("EvaluatorCodeService execute", () => {
  describe("when the code raises an exception", () => {
    /** @scenario Code evaluator code errors surface per row */
    it("surfaces the exception message as the error result", async () => {
      const service = buildService({
        execute: async () => ({
          status: "error",
          error: {
            type: "python_error",
            message: "intentional kaboom",
            traceback: "Traceback (most recent call last): ...",
          },
        }),
      });

      const result = await service.execute({
        projectId: "test-project-id",
        evaluatorId: "evaluator_code_errors_test",
        data: { output: "boom" },
      });

      expect(result.status).toBe("error");
      if (result.status !== "error") throw new Error("unreachable");
      expect(result.details).toBe("intentional kaboom");
      expect(result.traceback?.[0]).toContain("Traceback");
    });
  });

  describe("when this server cannot run code at all", () => {
    const failed = (message: string) => async (): Promise<WorkflowRunAnswer> => ({
      status: "error",
      error: { type: "code_runner_error", message },
    });
    const throwing = (error: Error) => (): Promise<never> => Promise.reject(error);
    const notReached = (code: string) =>
      new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
    const run = (execute: EvaluatorCodeExecution["execute"]) =>
      buildService({ execute }).execute({
        projectId: "test-project-id",
        evaluatorId: "evaluator_code_errors_test",
        data: { output: "hello" },
      });

    /** @scenario "A code evaluator or a workflow this server cannot run says what is missing" */
    it.each([
      ["no NLP service", throwing(new WorkflowEngineNotConfiguredError("no engine"))],
      ["no NLP service", throwing(notReached("ENOTFOUND"))],
      ["running code is switched off", failed("code blocks are disabled: readable interpreter")],
      ["no Python to run it", failed('exec: "python3": executable file not found in $PATH')],
    ])("answers what is missing: %s", async (missing, execute) => {
      expect(await run(execute)).toMatchObject({
        status: "error",
        error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
        details: expect.stringContaining(missing),
      });
    });

    /** @scenario "An NLP service that is only down fails the run" */
    it("keeps a service that is down, and code that raises, as a failed run", async () => {
      const down = await run(throwing(notReached("ECONNREFUSED")));
      const raised = await run(failed("ValueError: running code is switched off"));

      expect(down).toMatchObject({ status: "error", error_type: "CODE_EVALUATOR_ERROR" });
      expect(raised).toMatchObject({ status: "error", error_type: "CODE_EVALUATOR_ERROR" });
    });
  });

  describe("when the caller waits a set time for the answer", () => {
    /** @scenario "A guardrail names its own time limit to the engine" */
    it.each([
      [28_000, 28_000],
      [27_998.6, 27_998],
      [0.4, 1],
    ])("names %s ms on the engine call as %s", async (answerWithinMs, timeoutMs) => {
      const waits: (number | undefined)[] = [];
      const service = buildService({
        execute: async (call) => {
          waits.push(call.timeoutMs);
          return { status: "success", result: { passed: true } };
        },
      });

      await service.execute({
        projectId: "test-project-id",
        evaluatorId: "evaluator_code_errors_test",
        data: { output: "hello" },
        answerWithinMs,
      });

      expect(waits).toEqual([timeoutMs]);
    });
  });

  describe("when the run comes from the queue", () => {
    /** @scenario "A queued online evaluation says that nobody waits for it" */
    it.each([
      [{ waitForPendingGrant: false }, true],
      [{}, undefined],
    ])("starts a run asked with %j as background: %s", async (options, isBackground) => {
      const asked: (boolean | undefined)[] = [];
      const service = buildService({
        execute: async (call) => {
          asked.push(call.isBackground);
          return { status: "success", result: { passed: true } };
        },
      });

      await service.execute({
        projectId: "test-project-id",
        evaluatorId: "evaluator_code_errors_test",
        data: { output: "hello" },
        ...options,
      });

      expect(asked).toEqual([isBackground]);
    });
  });

  describe("when the caller has already stopped waiting", () => {
    /** @scenario "the caller's cancellation reaches the evaluator" */
    it("starts no run and answers an error result", async () => {
      const started: StudioClientEvent[] = [];
      const service = buildService({
        execute: async ({ event }) => {
          started.push(event);
          return { status: "success", result: { passed: true } };
        },
      });
      const caller = new AbortController();
      caller.abort();

      const result = await service.execute({
        projectId: "test-project-id",
        evaluatorId: "evaluator_code_errors_test",
        data: { output: "boom" },
        signal: caller.signal,
      });

      expect(result).toMatchObject({ status: "error", error_type: "CODE_EVALUATOR_ERROR" });
      expect(result).not.toHaveProperty("reason");
      expect(started).toEqual([]);
    });
  });
});

describe("EvaluatorCodeService execute when the evaluator was archived", () => {
  /** @scenario "A code evaluator that no longer exists is not filed as the customer's own error" */
  it("answers an error result that names the missing evaluator as its cause", async () => {
    const service = EvaluatorCodeService.create({
      repository: createApiFixture<EvaluatorRepository>({ findById: async () => undefined }),
      workflows: createApiFixture<WorkflowApi>(),
      codeExecution: createApiFixture<EvaluatorCodeExecution>(),
      generateId: () => "fixed-id",
      logger: createTestLogger().logger,
    });

    const result = await service.execute({
      projectId: "test-project-id",
      evaluatorId: "evaluator_archived",
      data: {},
    });

    expect(result).toMatchObject({
      status: "error",
      error_type: "CODE_EVALUATOR_ERROR",
      reason: "evaluator_not_found",
    });
  });
});

describe("EvaluatorCodeService execute when the engine never finishes the run", () => {
  /** @scenario "A run the engine never finished is not filed as the customer's own error" */
  it.each([
    [new WorkflowExecutionTimedOutError({ timeoutMs: 1000 }), "evaluator_timeout"],
    [new Error("engine returned 401 for this run"), "evaluator_internal_error"],
  ])("files %s under %s", async (error, reason) => {
    const service = buildService({ execute: () => Promise.reject(error) });

    const result = await service.execute({
      projectId: "test-project-id",
      evaluatorId: "evaluator_code_errors_test",
      data: { output: "boom" },
    });

    expect(result).toMatchObject({ status: "error", reason });
  });
});

describe("EvaluatorCodeService execute when the engine cannot start", () => {
  /** @scenario "A code evaluator whose engine cannot start logs the runtime's error type" */
  it("answers an error result and logs the evaluator, the engine and the runtime's error type", async () => {
    const { logger, lines } = createTestLogger();
    const service = buildService(
      {
        execute: () =>
          Promise.reject(
            new WorkflowExecutionFailedError({
              meta: { upstreamStatus: 502, errorType: "Runtime.InvalidEntrypoint" },
            }),
          ),
      },
      logger,
    );

    const result = await service.execute({
      projectId: "test-project-id",
      evaluatorId: "evaluator_code_errors_test",
      data: { output: "boom" },
    });

    expect(result).toMatchObject({
      status: "error",
      error_type: "CODE_EVALUATOR_ERROR",
      reason: "evaluator_internal_error",
    });
    expect(lines.findLine("error", "Code evaluator run failed")).toMatchObject({
      projectId: "test-project-id",
      evaluatorId: "evaluator_code_errors_test",
      evaluatorType: "code/evaluator_code_errors_test",
      engine: "code",
      code: "workflow_execution_failed",
      upstreamStatus: 502,
      errorType: "Runtime.InvalidEntrypoint",
    });
  });
});

describe("EvaluatorCodeService execute when the run is too large", () => {
  /** @scenario "A code evaluator's run over the size limit says how large it is" */
  it.each([
    [
      { upstreamStatus: 413, bytes: 16 * 1024 * 1024 + 1, limitBytes: 16 * 1024 * 1024 },
      "The code and its inputs are 16.1 MB, over the limit of 16 MB. Send shorter inputs.",
    ],
    [{ upstreamStatus: 413 }, "The code and its inputs are too large to run. Send shorter inputs."],
  ])("answers an error result for %j that says so", async (meta, details) => {
    const service = buildService({
      execute: () => Promise.reject(new WorkflowExecutionFailedError({ meta })),
    });

    const result = await service.execute({
      projectId: "test-project-id",
      evaluatorId: "evaluator_code_errors_test",
      data: { output: "boom" },
    });

    expect(result).toMatchObject({ status: "error", error_type: "CODE_EVALUATOR_ERROR", details });
  });
});

describe("EvaluatorCodeService execute when the run key's grants have not landed", () => {
  const enrichAsked: { waitForPendingGrant?: boolean }[] = [];
  function refusingRunKey(refusal: Error): EvaluatorCodeService {
    const started: StudioClientEvent[] = [];
    return EvaluatorCodeService.create({
      repository: { ...unusedRepository(), findById: async () => savedEvaluator },
      workflows: {
        enrichStudioEvent: (input: { waitForPendingGrant?: boolean }) => {
          enrichAsked.push(input);
          return Promise.reject(refusal);
        },
      } as never,
      codeExecution: {
        execute: async ({ event }) => {
          started.push(event);
          return { status: "success", result: { passed: true } };
        },
      },
      generateId: () => "fixed-id",
      logger: createTestLogger().logger,
    });
  }

  const run = { projectId: "test-project-id", evaluatorId: savedEvaluator.id, data: {} };

  /** @scenario "An online run whose run key is still waiting for its access is retried, not recorded as an error" */
  /** @scenario "A queued online run waits for its run key in one place only" */
  it("throws the retryable refusal to a caller that retries it, without waiting itself", async () => {
    enrichAsked.length = 0;
    const service = refusingRunKey(
      new AuthzGrantNotConfirmedError({ retryable: true, retryAfterMs: 2_000 }),
    );

    await expect(service.execute({ ...run, waitForPendingGrant: false })).rejects.toMatchObject({
      code: "authz_grant_not_confirmed",
      retryable: true,
    });
    expect(enrichAsked[0]).toMatchObject({ waitForPendingGrant: false });
  });

  /** @scenario "A run outside the queue waits for its run key inside the run, then ends as an error" */
  it("answers an error result once the workflow module's own wait gave up", async () => {
    enrichAsked.length = 0;
    const service = refusingRunKey(new AuthzGrantNotConfirmedError({ retryable: true }));

    await expect(service.execute(run)).resolves.toMatchObject({
      status: "error",
      error_type: "CODE_EVALUATOR_ERROR",
    });
    expect(enrichAsked[0]).not.toHaveProperty("waitForPendingGrant");
  });

  /** @scenario "A run key refused for any other reason still ends as an error result" */
  it("answers an error result when a retry would not help", async () => {
    const service = refusingRunKey(new AuthzGrantNotConfirmedError({ retryable: false }));

    await expect(service.execute(run)).resolves.toMatchObject({
      status: "error",
      error_type: "CODE_EVALUATOR_ERROR",
    });
  });
});

/** The code each run sent to the sandbox, read off the ephemeral workflow. */
function codeSentBy(calls: StudioClientEvent[]): unknown[] {
  return calls.map((event) => {
    if (event.type !== "execute_flow") return undefined;
    const node = event.payload.workflow.nodes.find(
      (candidate) => candidate.id === "code_evaluator",
    );
    return (node?.data as { parameters?: { value?: unknown }[] } | undefined)?.parameters?.[0]
      ?.value;
  });
}

describe("EvaluatorCodeService execute at a version", () => {
  const versionOne = {
    id: "version-1",
    evaluatorId: savedEvaluator.id,
    projectId: savedEvaluator.projectId,
    version: 1,
    name: savedEvaluator.name,
    type: "code" as const,
    config: { ...(savedEvaluator.config as Record<string, unknown>), code: "version one code" },
    engine: null,
    workflowId: null,
    workflowVersionId: null,
    commitMessage: null,
    authorId: null,
    authorKind: null,
    createdAt: nowInstant(),
  };

  function serviceOverVersions() {
    const sent: StudioClientEvent[] = [];
    const service = EvaluatorCodeService.create({
      repository: {
        ...unusedRepository(),
        findById: async () => savedEvaluator,
        findVersion: async ({ version }) => (version === 1 ? versionOne : undefined),
      },
      workflows: {
        enrichStudioEvent: async ({ event }: { event: StudioClientEvent }) => event,
      } as never,
      codeExecution: {
        execute: async ({ event }) => {
          sent.push(event);
          return { status: "success", result: { passed: true } };
        },
      },
      generateId: () => "fixed-id",
    });
    return { service, sent };
  }

  describe("when the run names version 1 and the latest holds other code", () => {
    /** @scenario A labelled code evaluator runs the code of the version it records */
    it("runs version 1's code", async () => {
      const { service, sent } = serviceOverVersions();

      const result = await service.execute({
        projectId: savedEvaluator.projectId,
        evaluatorId: savedEvaluator.id,
        version: 1,
        data: { output: "hi" },
      });

      expect(result.status).toBe("processed");
      expect(codeSentBy(sent)).toEqual(["version one code"]);
    });
  });

  describe("when the run names no version", () => {
    it("runs the latest code", async () => {
      const { service, sent } = serviceOverVersions();

      await service.execute({
        projectId: savedEvaluator.projectId,
        evaluatorId: savedEvaluator.id,
        data: { output: "hi" },
      });

      expect(codeSentBy(sent)).toEqual([(savedEvaluator.config as { code: string }).code]);
    });
  });

  describe("when the named version does not exist", () => {
    /** @scenario "A code evaluator that no longer exists is not filed as the customer's own error" */
    it("answers the missing version as its cause and runs nothing", async () => {
      const { service, sent } = serviceOverVersions();

      const result = await service.execute({
        projectId: savedEvaluator.projectId,
        evaluatorId: savedEvaluator.id,
        version: 9,
        data: { output: "hi" },
      });

      expect(result).toMatchObject({ status: "error", reason: "evaluator_not_found" });
      expect(sent).toEqual([]);
    });
  });
});

describe("EvaluatorCodeService execute when the project's workflow runner is still starting", () => {
  function startingRunner(): EvaluatorCodeService {
    return EvaluatorCodeService.create({
      repository: { ...unusedRepository(), findById: async () => savedEvaluator },
      workflows: { enrichStudioEvent: async ({ event }: { event: unknown }) => event } as never,
      codeExecution: { execute: () => Promise.reject(new WorkflowRunnerStartingError()) },
      generateId: () => "fixed-id",
      logger: createTestLogger().logger,
    });
  }
  const run = { projectId: "test-project-id", evaluatorId: savedEvaluator.id, data: {} };

  /** @scenario "A queued code evaluation that meets a starting runner is tried again" */
  it("throws the retryable refusal to the queue, which tries the run again", async () => {
    await expect(
      startingRunner().execute({ ...run, waitForPendingGrant: false }),
    ).rejects.toMatchObject({ code: "workflow_runner_starting", retryable: true });
  });

  it("answers an error result to a caller outside the queue", async () => {
    await expect(startingRunner().execute(run)).resolves.toMatchObject({ status: "error" });
  });
});
