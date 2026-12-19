// Every `experiments.*` procedure in three groups: workbench, project list,
// and runs. Legacy wizard setup stored as open record, verbatim.

import { mappingStateSchema } from "@langwatch/dataset-contract";
import { defineTrpcContract, type Named } from "@langwatch/module";
import { checkPreconditionsSchema } from "@langwatch/trace-contract";
import { studioWorkflowSchema } from "@langwatch/workflow-contract";
import { z } from "zod";

import { dSPyRunsSummarySchema, dSPyStepSchema } from "./experiment-legacy.ts";
import {
  experimentRunWithItemsSchema,
  listResultFeedbackInputSchema,
  removeResultFeedbackInputSchema,
  resultFeedbackOwnedListSchema,
  resultFeedbackSavedSchema,
  setResultFeedbackInputSchema,
} from "./experiment-run.ts";
import { persistedEvaluationsV3StateSchema } from "./experiment-workbench-persistence.ts";
import { workbenchSaveResultSchema } from "./experiment-workbench-version.ts";
import {
  experimentArchivedSchema,
  experimentCopiedSchema,
  experimentEvaluationsListPageSchema,
  experimentPublishedMonitorSchema,
  experimentRunListSchema,
  experimentSavedWorkbenchSchema,
  experimentUpdateFrameSchema,
  experimentWithDslSchema,
  experimentWorkbenchPageSchema,
  experimentWorkbenchVersionProbeSchema,
  experimentWorkbenchVersionsPageSchema,
} from "./experiment.responses.ts";
import {
  experimentListKindSchema,
  experimentListRunStatusSchema,
  experimentSchema,
} from "./experiment.ts";

/** Every procedure here is asked at one project, named by the input. */
const projectScopeSchema = z.object({ projectId: z.string() });

/** The legacy wizard's stored setup, named as main named it. */
const legacyWorkbenchStateSchemaDefinition = z
  .looseObject({
    name: z.string().optional(),
    step: z.enum(["task", "dataset", "execution", "evaluation", "results"]).optional(),
    task: z
      .enum(["real_time", "llm_app", "prompt_creation", "custom_evaluator", "scan"])
      .optional(),
    dataSource: z.enum(["choose", "from_production", "manual", "upload"]).optional(),
    executionMethod: z
      .enum([
        "realtime_on_message",
        "realtime_guardrail",
        "realtime_manually",
        "offline_prompt",
        "offline_http",
        "offline_workflow",
        "offline_notebook",
        "offline_code_execution",
        "api",
      ])
      .optional(),
    evaluatorCategory: z
      .enum(["expected_answer", "llm_judge", "quality", "rag", "safety", "custom_evaluators"])
      .optional(),
    realTimeTraceMappings: mappingStateSchema.optional(),
    realTimeExecution: z
      .looseObject({
        sample: z.number().min(0).max(1).optional(),
        preconditions: checkPreconditionsSchema.optional(),
      })
      .optional(),
    workspaceTab: z.enum(["dataset", "workflow", "results", "code-implementation"]).optional(),
    isThreadMapping: z.boolean().optional(),
    realTimeThreadMappings: z
      .looseObject({
        mapping: z.record(
          z.string(),
          z.looseObject({
            source: z.enum(["", "thread_id", "traces", "formatted_traces"]),
            selectedFields: z.array(z.string()).optional(),
          }),
        ),
      })
      .optional(),
  })
  .describe("The wizard's stored setup: read it, change it, send it back whole.");
export interface LegacyWorkbenchStateSchema extends Named<
  typeof legacyWorkbenchStateSchemaDefinition
> {}
export const legacyWorkbenchStateSchema: LegacyWorkbenchStateSchema =
  legacyWorkbenchStateSchemaDefinition;

/** `saveExperiment`: the legacy wizard's setup and the graph it writes a version of. */
const experimentWizardSaveInputSchemaDefinition = z.object({
  ...projectScopeSchema.shape,
  experimentId: z.string().optional(),
  workbenchState: legacyWorkbenchStateSchema,
  dsl: studioWorkflowSchema,
  commitMessage: z.string().optional(),
});
export interface ExperimentWizardSaveInputSchema extends Named<
  typeof experimentWizardSaveInputSchemaDefinition
> {}
export const experimentWizardSaveInputSchema: ExperimentWizardSaveInputSchema =
  experimentWizardSaveInputSchemaDefinition;
export type ExperimentWizardSaveInput = z.infer<typeof experimentWizardSaveInputSchema>;

/** `getExperimentBySlugOrId`: one experiment, named by either key. */
const experimentIdOrSlugInputSchemaDefinition = z.object({
  ...projectScopeSchema.shape,
  experimentId: z.string().optional(),
  experimentSlug: z.string().optional(),
});
export interface ExperimentIdOrSlugInputSchema extends Named<
  typeof experimentIdOrSlugInputSchemaDefinition
> {}
export const experimentIdOrSlugInputSchema: ExperimentIdOrSlugInputSchema =
  experimentIdOrSlugInputSchemaDefinition;
export type ExperimentIdOrSlugInput = z.infer<typeof experimentIdOrSlugInputSchema>;

/** `getAllForEvaluationsList`: which page of the evaluations list, narrowed server-side. */
const experimentEvaluationsListInputSchemaDefinition = z.object({
  ...projectScopeSchema.shape,
  pageOffset: z.number().optional(),
  pageSize: z.number().optional(),
  /** Matches the experiment's name, slug or kind label, ignoring case. */
  search: z.string().optional(),
  /** Only experiments shown as one of these "Ran via" kinds. */
  kinds: z.array(experimentListKindSchema).optional(),
  /** Only experiments whose latest run is in one of these states. */
  statuses: z.array(experimentListRunStatusSchema).optional(),
});
export interface ExperimentEvaluationsListInputSchema extends Named<
  typeof experimentEvaluationsListInputSchemaDefinition
> {}
export const experimentEvaluationsListInputSchema: ExperimentEvaluationsListInputSchema =
  experimentEvaluationsListInputSchemaDefinition;
export type ExperimentEvaluationsListInput = z.infer<typeof experimentEvaluationsListInputSchema>;

/** `copy`: an experiment from a source project into the target project. */
const experimentCopyInputSchemaDefinition = z.object({
  experimentId: z.string(),
  projectId: z.string(),
  sourceProjectId: z.string(),
  copyDatasets: z.boolean().optional(),
});
export interface ExperimentCopyInputSchema extends Named<
  typeof experimentCopyInputSchemaDefinition
> {}
export const experimentCopyInputSchema: ExperimentCopyInputSchema =
  experimentCopyInputSchemaDefinition;
export type ExperimentCopyInput = z.infer<typeof experimentCopyInputSchema>;

export const experimentsTrpc = defineTrpcContract("experiments")
  // ── The workbench a tab has open ─────────────────────────────────

  .mutation("saveExperiment")
  .withInput(experimentWizardSaveInputSchema)
  .withOutput(experimentSchema)

  /**
   * `expectedVersion` turns the save into a compare-and-set, refusing a save
   * on top of someone else's newer state; omitted means last-write-wins.
   */
  .mutation("saveEvaluationsV3")
  .withInput(
    z.object({
      ...projectScopeSchema.shape,
      experimentId: z.string().optional(),
      state: persistedEvaluationsV3StateSchema,
      expectedVersion: z.number().int().optional(),
    }),
  )
  .withOutput(experimentSavedWorkbenchSchema)

  .query("getEvaluationsV3BySlug")
  .withInput(z.object({ ...projectScopeSchema.shape, experimentSlug: z.string() }))
  .withOutput(experimentWorkbenchPageSchema)

  /**
   * The cheap staleness probe: the version and nothing else. A returning tab
   * compares it with the version it loaded and refetches the whole state only
   * when it is behind, so tab switching costs one point read, not one blob.
   */
  .query("getWorkbenchVersion")
  .withInput(z.object({ ...projectScopeSchema.shape, experimentSlug: z.string() }))
  .withOutput(experimentWorkbenchVersionProbeSchema)

  /**
   * The signal a workbench save lands on. Signal-then-refetch: the payload
   * never carries state.
   */
  .subscription("onExperimentUpdate")
  .withInput(projectScopeSchema)
  .withOutput(experimentUpdateFrameSchema)

  .query("listWorkbenchVersions")
  .withInput(
    z.object({
      ...projectScopeSchema.shape,
      experimentId: z.string(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.number().int().optional(),
    }),
  )
  .withOutput(experimentWorkbenchVersionsPageSchema)

  .mutation("commitWorkbenchVersion")
  .withInput(
    z.object({
      ...projectScopeSchema.shape,
      experimentId: z.string(),
      commitMessage: z.string().min(1),
    }),
  )
  .withOutput(workbenchSaveResultSchema)

  .mutation("restoreWorkbenchVersion")
  .withInput(
    z.object({
      ...projectScopeSchema.shape,
      experimentId: z.string(),
      version: z.number().int().min(1),
    }),
  )
  .withOutput(workbenchSaveResultSchema)

  /** Publishes the experiment and returns the monitor row origin/main returned. */
  .mutation("saveAsMonitor")
  .withInput(z.object({ ...projectScopeSchema.shape, experimentId: z.string() }))
  .withOutput(experimentPublishedMonitorSchema)

  // ── The experiments a project lists ──────────────────────────────

  // A Studio run creates its experiment before the run starts, so a waiting panel finds it then.
  .query("getExperimentBySlugOrId", { invalidatedBy: ["lw.experiment_run.started"] })
  .withInput(experimentIdOrSlugInputSchema)
  .withOutput(experimentSchema)

  .query("getExperimentWithDSLBySlug")
  .withInput(
    z.object({
      ...projectScopeSchema.shape,
      experimentSlug: z.string(),
      randomSeed: z.number().optional(),
    }),
  )
  .withOutput(experimentWithDslSchema)

  .query("getAllByProjectId")
  .withInput(projectScopeSchema)
  .withOutput(z.array(experimentSchema))

  // A run that starts or completes changes a row's latest run; a result in between does not.
  .query("getAllForEvaluationsList", {
    invalidatedBy: ["lw.experiment_run.started", "lw.experiment_run.completed"],
  })
  .withInput(experimentEvaluationsListInputSchema)
  .withOutput(experimentEvaluationsListPageSchema)

  /** Whether the project's last experiment is still a draft. */
  .query("getLastExperiment")
  .withInput(projectScopeSchema)
  .withOutput(experimentSchema.nullable())

  /**
   * Archives an experiment, and with it the workflow it wrote versions into
   * and the monitor it was published as. The wire name stays `delete` for the
   * page that has always called it.
   */
  .mutation("deleteExperiment")
  .withInput(z.object({ ...projectScopeSchema.shape, experimentId: z.string() }))
  .withOutput(experimentArchivedSchema)

  .mutation("copy")
  .withInput(experimentCopyInputSchema)
  .withOutput(experimentCopiedSchema)

  // ── The runs recorded against one ────────────────────────────────

  .query("getExperimentDSPyRuns")
  .withInput(z.object({ ...projectScopeSchema.shape, experimentSlug: z.string() }))
  .withOutput(z.array(dSPyRunsSummarySchema))

  .query("getExperimentDSPyStep")
  .withInput(
    z.object({
      ...projectScopeSchema.shape,
      experimentSlug: z.string(),
      runId: z.string(),
      index: z.string(),
    }),
  )
  .withOutput(dSPyStepSchema)

  // Batch runs are appended under their project, so they hint under their own tenant.
  .query("getExperimentBatchEvaluationRuns", {
    invalidatedBy: ["lw.experiment_run.started", "lw.experiment_run.completed"],
  })
  .withInput(z.object({ ...projectScopeSchema.shape, experimentId: z.string() }))
  .withOutput(experimentRunListSchema)

  .query("getExperimentBatchEvaluationRun", {
    invalidatedBy: [
      "lw.experiment_run.target_result",
      "lw.experiment_run.evaluator_result",
      "lw.experiment_run.trace_metrics_computed",
      "lw.experiment_run.completed",
    ],
  })
  .withInput(z.object({ ...projectScopeSchema.shape, experimentId: z.string(), runId: z.string() }))
  .withOutput(experimentRunWithItemsSchema.nullable())

  // ── What people think of a stored output ─────────────────────────

  .query("listResultFeedback", {
    invalidatedBy: ["lw.experiment_run.target_result", "lw.experiment_run.completed"],
  })
  .withInput(listResultFeedbackInputSchema)
  .withOutput(resultFeedbackOwnedListSchema)

  .mutation("setResultFeedback")
  .withInput(setResultFeedbackInputSchema)
  .withOutput(resultFeedbackSavedSchema)

  .mutation("removeResultFeedback")
  .withInput(removeResultFeedbackInputSchema)
  .withOutput(z.object({ success: z.literal(true) }))

  .build();
