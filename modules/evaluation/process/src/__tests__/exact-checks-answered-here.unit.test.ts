/**
 * @vitest-environment node
 * Every path that judges, over the real evaluator module: the checks this process answers itself
 * never reach the code runner, nor langevals (ADR-287).
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { mappingStateSchema } from "@langwatch/dataset-contract";
import { getEvaluatorDataForParams } from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionService } from "../features/execution/services/evaluation-execution.service.ts";
import { EvaluationVerdictRunService } from "../features/execution/services/evaluation-verdict-run.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";
import { notKeptMonitorJudgments } from "./support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "./support/judge-files.fixtures.ts";

const PROJECT_ID = "project-1";
const caller = { type: "user", id: "user_ada" } as const;
const TEXTS = { input: "Paris", output: "It is Paris.", expected_output: "Paris" };
const MAPPINGS = {
  mapping: {
    input: { source: "input" },
    output: { source: "output" },
    expected_output: { source: "input" },
  },
  expansions: [],
};

const trace: Trace = {
  trace_id: "trace-1",
  project_id: PROJECT_ID,
  input: { value: TEXTS.input },
  output: { value: TEXTS.output },
  metadata: {},
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [],
};

const rule = (name: string, value: string) => ({ rules: [{ field: "output", rule: name, value }] });
const program = exactCheckProgramOf({ evaluatorType: "langevals/exact_match", settings: {} });
if (program.kind !== "code") throw new Error("the settings were refused");
const { config: programConfig } = program;

type Check = Readonly<{ evaluatorType: string; settings: Record<string, unknown> }>;
type Runs = ReturnType<typeof composed>;

function unused(member: string) {
  return (): never => {
    throw new Error(`an exact check never reaches ${member}`);
  };
}

/** The run over the real evaluator module; `started` names each call that would run code. */
function composed() {
  const started: string[] = [];
  const answer = { status: "success" as const, result: { passed: true, score: 1 } };
  const evaluators = evaluatorOverMemory({
    workflows: {
      enrichStudioEvent: async ({ event }) => event,
      executeStudioEventSync: async () => {
        started.push("the project's function");
        return answer;
      },
      executeFixedProgramSync: async () => {
        started.push("the shared service");
        return answer;
      },
    },
  });
  const execution = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    evaluators,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused("an earlier evaluation") },
    traces: {
      readTracesWithSpans: async () => [trace],
      readThreadsTraces: unused("a conversation"),
    },
    spanDigest: { format: unused("a digest"), formatThread: unused("a digest") },
    modelEnvResolver: { resolveForEvaluator: unused("a model provider") },
    langevalsClient: { evaluate: unused("langevals") },
    workflowExecutor: { run: unused("a workflow") },
    judges: {
      judge: unused("a judge"),
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  const runner = EvaluationVerdictRunService.create({ execution });
  return { started, evaluators, execution, runner };
}

const verdictOf = (result: { status: string; passed?: boolean | null | undefined }) => ({
  status: result.status,
  passed: result.passed,
});

function saved(input: { evaluators: EvaluatorApi; check: Check }): Promise<Evaluator> {
  const { evaluators, check } = input;
  const isCode = check.evaluatorType.startsWith("code/");
  return evaluators.create({
    id: "evaluator-1",
    projectId: PROJECT_ID,
    name: "Answer matches",
    type: isCode ? "code" : "evaluator",
    config: isCode ? programConfig : { ...check },
    caller,
  });
}

/** The queue's own run of an online evaluation, from its command to the reported verdict. */
async function queued({
  runs: { execution },
  monitor,
}: {
  runs: Runs;
  monitor: Record<string, unknown>;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({ projectId: PROJECT_ID, mappings: MAPPINGS, ...monitor }),
  });
  deps.evaluations.executeForTrace.mockImplementation((command) => execution.execute(command));
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({ tenantId: PROJECT_ID, evaluatorType: String(monitor.checkType) }),
  );
  const reported = events.find((event) => event.type === "lw.evaluation.reported");
  if (reported?.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return verdictOf(reported.data);
}

const callOf = ({ evaluatorType, settings }: Check) => ({
  projectId: PROJECT_ID,
  evaluatorType,
  settings,
  data: getEvaluatorDataForParams(evaluatorType, TEXTS),
});

const PATHS: readonly Readonly<{
  path: string;
  run: (input: { runs: Runs; check: Check }) => Promise<ReturnType<typeof verdictOf>>;
}>[] = [
  {
    path: "a queued online evaluation of a saved evaluator",
    run: async ({ runs, check }) => {
      const evaluator = await saved({ evaluators: runs.evaluators, check });
      const { version: _version, ...joined } = evaluator;
      const monitor = {
        checkType: check.evaluatorType,
        evaluatorId: evaluator.id,
        evaluator: joined,
      };
      return queued({ runs, monitor });
    },
  },
  {
    path: "a queued run with the variables its query selected",
    run: async ({ runs, check }) => {
      if (check.evaluatorType.startsWith("code/")) {
        await saved({ evaluators: runs.evaluators, check });
      }
      return verdictOf(
        await runs.execution.executeForTrace({
          ...check,
          projectId: PROJECT_ID,
          traceId: trace.trace_id,
          mappings: mappingStateSchema.parse(MAPPINGS),
          variables: TEXTS,
        }),
      );
    },
  },
  {
    path: "the evaluate API, which experiments and workflows call",
    run: async ({ runs, check }) => {
      if (check.evaluatorType.startsWith("code/")) {
        await saved({ evaluators: runs.evaluators, check });
      }
      return verdictOf(await runs.runner.runEvaluation(callOf(check)));
    },
  },
  {
    path: "a guardrail",
    run: async ({ runs, check }) => {
      if (check.evaluatorType.startsWith("code/")) {
        await saved({ evaluators: runs.evaluators, check });
      }
      return verdictOf(await runs.runner.runEvaluation({ ...callOf(check), isGuardrail: true }));
    },
  },
  {
    path: "Test it and a backtest",
    run: async ({ runs, check }) => {
      const isCode = check.evaluatorType.startsWith("code/");
      return verdictOf(
        await runs.runner.runDraft({
          ...callOf(check),
          engine: null,
          ...(isCode ? { unsavedCode: programConfig } : {}),
        }),
      );
    },
  },
];

const EXACT_MATCH: Check = { evaluatorType: "langevals/exact_match", settings: {} };
const CONTAINS: Check = { evaluatorType: "langevals/basic", settings: rule("contains", "Paris") };
/** The control: only the code runner judges a pattern, so a path that skips it would show. */
const PATTERN: Check = {
  evaluatorType: "langevals/basic",
  settings: rule("matches_regex", "P.ris"),
};
const UNTOUCHED_CODE: Check = { evaluatorType: "code/evaluator-1", settings: {} };

describe.each(PATHS)("given $path", ({ run }) => {
  /** @scenario "Every path that judges answers these checks in our process" */
  it.each([
    { name: "an exact match", check: EXACT_MATCH, passed: false },
    { name: "a rule that looks for text", check: CONTAINS, passed: true },
    { name: "code that is the exact match program", check: UNTOUCHED_CODE, passed: false },
  ])("answers $name and starts no code", async ({ check, passed }) => {
    const runs = composed();

    expect(await run({ runs, check })).toEqual({ status: "processed", passed });
    expect(runs.started).toEqual([]);
  });

  /** @scenario "A pattern a member wrote runs in the sandbox" */
  it("starts code once for a pattern a member wrote", async () => {
    const runs = composed();

    expect(await run({ runs, check: PATTERN })).toEqual({ status: "processed", passed: true });
    expect(runs.started).toHaveLength(1);
  });
});

describe("given an online evaluation from an earlier release, with no saved evaluator", () => {
  /** @scenario "Every path that judges answers these checks in our process" */
  it.each([
    { check: EXACT_MATCH, passed: false },
    { check: CONTAINS, passed: true },
  ])("answers $check.evaluatorType from its own settings", async ({ check, passed }) => {
    const runs = composed();
    const monitor = { checkType: check.evaluatorType, parameters: check.settings };

    expect(await queued({ runs, monitor })).toEqual({ status: "processed", passed });
    expect(runs.started).toEqual([]);
  });
});
