import type { EvaluatorWithFields } from "@langwatch/evaluator-contract";
import { moduleApi } from "@langwatch/module";
import type {
  CancelScenarioBatchInput,
  EvaluatorAttachment,
  RunActor,
  ScenarioActor,
  ScenarioCaller,
  ScenarioCancelBatchRunResult,
  ScenarioTestSuite,
  ScenarioTestSuiteCreateInput,
  ScenarioTestSuiteIdInput,
  ScenarioTestSuiteUpdateInput,
  SimulationExternalSetSummary,
  SimulationProjectDateRangeInput,
} from "@langwatch/scenario-contract";

import type {
  CompleteSuiteRunItemCommandData,
  ConnectedTargetAgent,
  CreateSuiteCommand,
  RecordSuiteRunItemStartedCommandData,
  RegradeSuiteRunItemCommandData,
  RunPlanWire,
  ShadowedEvaluator,
  Suite,
  SuiteArchivedNamesInput,
  SuiteIdInput,
  SuiteRunAllInput,
  SuiteRunAllResult,
  SuiteRunInput,
  SuiteRunResult,
  SuiteRunPlanInput,
  SuiteRunPlanResult,
  UpdateSuiteCommand,
} from "./index.ts";
import type { HeldBackRunsTrpcInput } from "./suite-trpc.schemas.ts";
import type {
  AppliedSuiteTemplate,
  ApplySuiteTemplateTrpcInput,
  SuiteRunHeldBackRun,
  SuiteTemplate,
} from "./suite.ts";

/** Callable capability exposed by the composed Suite application. */
export interface SuiteApi {
  listByIds(input: { projectId: string; ids: readonly string[] }): Promise<Suite[]>;
  list(input: { projectId: string; includeArchived?: boolean }): Promise<Suite[]>;
  /** The project's run plans with their own evaluators and a link into the interface it reads. */
  listRunPlans(input: {
    projectId: string;
    projectSlug: string;
    includeArchived?: boolean;
  }): Promise<RunPlanWire[]>;
  /** One run plan as `listRunPlans` answers it; a missing id or a test suite id is not found. */
  getRunPlan(input: { projectId: string; projectSlug: string; id: string }): Promise<RunPlanWire>;
  listTestSuites(input: {
    projectId: string;
    includeArchived?: boolean;
  }): Promise<ScenarioTestSuite[]>;
  resolveActiveScenarioNames(input: {
    scenarioIds: string[];
    projectId: string;
  }): Promise<{ id: string; name: string }[]>;
  getByIdOrTestSuite(
    input: SuiteIdInput,
  ): Promise<
    Readonly<{ kind: "suite"; suite: Suite } | { kind: "test_suite"; testSuite: ScenarioTestSuite }>
  >;
  /** The organization is the application's to resolve, so no caller states it. */
  resolveArchivedNames(
    input: Omit<SuiteArchivedNamesInput, "organizationId">,
  ): Promise<{ scenarios: Record<string, string>; targets: Record<string, string> }>;
  getInternalSuiteSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]>;
  create(input: CreateSuiteCommand): Promise<Suite>;
  createTestSuite(input: ScenarioTestSuiteCreateInput): Promise<ScenarioTestSuite>;
  /** Every shipped suite template in gallery order: archetypes first, then red team packs. */
  listTemplates(input: { projectId: string }): Promise<SuiteTemplate[]>;
  /** Creates a test suite from a template fitted to the agent, with every scenario filed in it. */
  applyTemplate(
    input: ApplySuiteTemplateTrpcInput,
    by: ScenarioCaller,
    author?: ScenarioActor,
  ): Promise<AppliedSuiteTemplate>;
  update(
    input: UpdateSuiteCommand,
  ): Promise<
    Readonly<{ kind: "suite"; suite: Suite } | { kind: "test_suite"; testSuite: ScenarioTestSuite }>
  >;
  duplicate(input: SuiteIdInput): Promise<Suite>;
  archive(input: SuiteIdInput): Promise<Suite>;
  archiveTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite>;
  renameTestSuite(input: ScenarioTestSuiteIdInput & { name: string }): Promise<ScenarioTestSuite>;
  /**
   * Edits what a test suite declares: its name, the fields it declares, the
   * evaluators attached to it. Send only what changes.
   */
  updateTestSuite(input: ScenarioTestSuiteUpdateInput): Promise<ScenarioTestSuite>;
  run(
    input: Omit<SuiteRunInput, "organizationId">,
  ): Promise<SuiteRunResult & { planSlug: string; shadowedEvaluators?: ShadowedEvaluator[] }>;
  runAll(input: Omit<SuiteRunAllInput, "organizationId">): Promise<SuiteRunAllResult>;
  runPlan(input: Omit<SuiteRunPlanInput, "organizationId">): Promise<SuiteRunPlanResult>;
  /**
   * Stops a suite run: cancels its runs in flight and tells the suite run to queue no more, so a
   * capped suite run between two runs stops too.
   */
  cancelRun(input: CancelScenarioBatchInput): Promise<ScenarioCancelBatchRunResult>;
  /** The runs this plan's capped suite runs hold back, and those they closed before queueing. */
  getHeldBackRuns(input: HeldBackRunsTrpcInput): Promise<SuiteRunHeldBackRun[]>;
  getOrganizationId(projectId: string): Promise<string>;
  /** A scenario run of a suite set started: sent on `suite_run_processing`. */
  recordSuiteRunItemStarted(input: RecordSuiteRunItemStartedCommandData): Promise<void>;
  /** A scenario run of a suite set finished: sent on `suite_run_processing`. */
  completeSuiteRunItem(input: CompleteSuiteRunItemCommandData): Promise<void>;
  /** A finished run's verdict changed after the fact; `idempotencyKey` names the change. */
  regradeSuiteRunItem(input: RegradeSuiteRunItemCommandData): Promise<void>;
  /**
   * The evaluators one run carries: the test suite's, then the plan's own, an
   * evaluator on both listed once. An archived suite or plan still answers.
   */
  getRunAttachments(input: {
    projectId: string;
    suiteId?: string | null;
    planId?: string | null;
  }): Promise<EvaluatorAttachment[]>;
  /** The saved evaluators the attachments name, with their fields, by id; unknown ids left out. */
  getAttachedEvaluators(input: {
    projectId: string;
    attachments: readonly Pick<EvaluatorAttachment, "evaluatorId">[];
  }): Promise<Map<string, EvaluatorWithFields>>;
  /**
   * Refuses a run when one of its connected agents is someone else's personal development agent,
   * throwing `AgentOwnerOnlyError` naming the owner; no actor refuses any personal agent.
   * Main's `assertConnectedAgentsRunnable`, which the experiment run also calls.
   */
  assertConnectedAgentsRunnable(input: {
    agents: readonly ConnectedTargetAgent[];
    actor: RunActor | undefined;
  }): Promise<void>;
  /**
   * The platform's own address for one suite resource, from the project's
   * slug and the path already resolved — the three suite REST declarations
   * are static objects with no request-scoped builder, so the app composes it.
   */
  platformUrl(input: { projectSlug: string; path: string }): string;
}

export const SuiteApi = moduleApi<SuiteApi>()("suite");
