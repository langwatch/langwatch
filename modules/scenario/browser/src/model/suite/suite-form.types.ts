import {
  SCENARIOS_SCOPE,
  type SuiteScope,
  suiteScopeSchema,
  suiteTargetSchema,
  type SuiteTargetType,
} from "@langwatch/suite-contract";
import type { UseFormReturn } from "react-hook-form";
import { z } from "zod";

import {
  EMPTY_JUDGE_TRACE_WAIT_INPUT,
  quietPeriodSecondsError,
  waitTimeoutSecondsError,
} from "../judge-trace-wait.ts";
import { maxParallelError } from "../max-parallel.ts";

export const MAX_REPEAT_COUNT = 5;

export const suiteFormSchema = z.object({
  name: z.string().min(1, "Name is required"),
  description: z.string(),
  labels: z.array(z.string()),
  /**
   * What the plan covers. `scenarios` is the explicit list below; the dynamic
   * modes resolve against the project at run time, so a scenario added later is
   * covered without anyone editing the plan.
   */
  scope: suiteScopeSchema,
  selectedScenarioIds: z.array(z.string()).min(1, "At least one scenario is required"),
  selectedTargets: z.array(suiteTargetSchema).min(1, "At least one target is required"),
  repeatCount: z
    .number()
    .int()
    .min(1, `Repeat count must be between 1 and ${MAX_REPEAT_COUNT}`)
    .max(MAX_REPEAT_COUNT, `Repeat count must be between 1 and ${MAX_REPEAT_COUNT}`),
  simulatorModel: z.string().nullable(),
  judgeModel: z.string().nullable(),
  /** The most runs in flight at once as typed, for scenarios sharing data; empty for no limit. */
  maxParallel: z.string().superRefine((raw, ctx) => {
    const message = maxParallelError(raw);
    if (message) ctx.addIssue({ code: "custom", message });
  }),
  /** The judge's trace wait in seconds as typed; blank leaves it to the scenario or project. */
  traceWait: z.object({
    quietPeriodSeconds: z.string().superRefine((raw, ctx) => {
      const message = quietPeriodSecondsError(raw);
      if (message) ctx.addIssue({ code: "custom", message });
    }),
    waitTimeoutSeconds: z.string().superRefine((raw, ctx) => {
      const message = waitTimeoutSecondsError(raw);
      if (message) ctx.addIssue({ code: "custom", message });
    }),
  }),
});

export type SuiteFormData = z.infer<typeof suiteFormSchema>;

/**
 * The form `useSuiteForm` returns: input type (fields during editing) + resolved
 * output type (what submit receives), distinct when zod narrows the schema.
 */
export type SuiteFormReturn = UseFormReturn<
  z.input<typeof suiteFormSchema>,
  unknown,
  SuiteFormData
>;

/**
 * The rules the Agent Testing run plan editor holds the same form to: no
 * target (the run dialog chooses agent/prompt), a scenario list only from
 * a plan that runs one, and a suite/label scope must name something.
 */
export const planFormSchema = z
  .object({
    ...suiteFormSchema.shape,
    selectedScenarioIds: z.array(z.string()),
    selectedTargets: z.array(suiteTargetSchema),
  })
  .superRefine((data, ctx) => {
    const empty =
      (data.scope.mode === "scenarios" && data.selectedScenarioIds.length === 0) ||
      (data.scope.mode === "test_suites" && data.scope.testSuiteIds.length === 0) ||
      (data.scope.mode === "labels" && data.scope.labels.length === 0);
    if (empty) {
      ctx.addIssue({
        code: "custom",
        path: ["scope"],
        message: "This plan covers no scenario yet",
      });
    }
  });

export interface SuiteFormScenario {
  id: string;
  name: string;
  labels: string[];
  /** The test suite the scenario is filed in, when the project uses them. */
  testSuiteId?: string | null;
}

export interface SuiteFormAgent {
  id: string;
  name: string;
  type: string;
}

export interface SuiteFormPrompt {
  id: string;
  handle?: string | null;
}

export interface SuiteFormAvailableTarget {
  name: string;
  type: SuiteTargetType;
  referenceId: string;
}

export interface SuiteFormSuite {
  id: string;
  /** "run_plan" or "test_suite"; a test suite carries no scope of its own. */
  kind?: string | null;
  projectId?: string;
  slug?: string;
  name: string;
  description: string | null;
  labels: string[];
  /** What the stored plan covers. Absent on a suite that predates scopes. */
  scope?: unknown;
  scenarioIds: string[];
  targets: unknown;
  repeatCount: number;
  simulatorModel: string | null;
  judgeModel: string | null;
  traceQuietPeriodMs?: number | null;
  traceWaitTimeoutMs?: number | null;
  /** Absent or null on a plan with no limit, which runs everything at once. */
  maxParallel?: number | null;
  /** Test-suite-only configuration retained while the shared editor ignores it. */
  fields?: unknown;
  evaluators?: unknown;
}

export interface UseSuiteFormParams {
  suite: SuiteFormSuite | null | undefined;
  isOpen: boolean;
  suiteId: string | undefined;
  scenarios: SuiteFormScenario[] | undefined;
  agents: SuiteFormAgent[] | undefined;
  prompts: SuiteFormPrompt[] | undefined;
  /** False for the run plan editor: the run dialog picks the target. */
  picksTargets?: boolean;
  /** What a NEW form starts covering. Stored plans use their own scope. */
  defaultScope?: SuiteScope;
}

export const suiteFormDefaultValues: SuiteFormData = {
  scope: SCENARIOS_SCOPE,
  name: "",
  description: "",
  labels: [],
  selectedScenarioIds: [],
  selectedTargets: [],
  repeatCount: 1,
  simulatorModel: null,
  judgeModel: null,
  maxParallel: "",
  traceWait: EMPTY_JUDGE_TRACE_WAIT_INPUT,
};
