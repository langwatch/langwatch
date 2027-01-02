import {
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorEngine,
  type EvaluatorJudgeEngine,
  type EvaluatorWithFields,
  readVerdictEngine,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  defaultGatewayGuardrailVariables,
  type GatewayGuardrailDirection,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailResource,
  GatewayGuardrailEngineNotAllowedError,
  GatewayGuardrailEvaluatorInvalidError,
  readGatewayGuardrailRefusal,
  gatewayGuardrailVariableProblems,
  type GatewayGuardrailVariables,
  GatewayGuardrailVariablesInvalidError,
} from "@langwatch/gateway-contract";
import { defaultJudgeModelOf, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type { EnabledGuardrailMonitor } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import { isMovedByUpgrade, newGuardrailEngineOf } from "../rules/gateway-guardrail-choice.rules.ts";
import {
  detectsPii,
  guardrailCheckTypeOf,
  guardrailEngineOf,
  guardrailFieldsOf,
  guardrailSettingsOf,
  monitorGuardrailRuns,
} from "../rules/gateway-guardrail-engine.rules.ts";
import { isWorkflowNotFound } from "../rules/gateway-guardrail-workflow.rules.ts";

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

const ENGINE_REFUSED = "guardrail evaluator does not run on the gateway";
const LLM_JUDGE_REFUSED =
  "guardrail evaluator is an LLM judge, which does not run on the gateway: set a decision model in Settings > Model Providers and choose it in the evaluator";

/** What a check runs for one evaluator: its type, settings, version and verdict engine. */
export type GuardrailEvaluatorRun = {
  evaluatorId: string;
  checkType: string;
  settings: Record<string, unknown>;
  workflowId: string | null;
  evaluatorVersion: number | null;
  verdictEngine: EvaluatorEngine | null;
};

export type GuardrailEvaluatorReading =
  | { kind: "runs"; run: GuardrailEvaluatorRun }
  | { kind: "refused"; reason: string };

type StoppableGuardrail = Pick<
  GatewayGuardrailResource,
  "evaluatorLabel" | "direction" | "variables"
> & {
  /** The monitor a guardrail was made on, whose label is then the guardrail's. */
  monitor?: Pick<EnabledGuardrailMonitor, "mappings">;
};

/** An evaluator at a label, or its latest version. */
type VersionAt = { projectId: string; evaluatorId: string; label: string | null };

type Deps = Readonly<{
  evaluators: EvaluatorApi;
  projects: Pick<ProjectApi, "findOrganizationId">;
  flags: Pick<FeatureFlagApi, "isEnabled">;
  /** The decision models a project's judges may run on. */
  models: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  isSaas: boolean;
}>;

/** Reads the evaluator a guardrail names, at its label: what may be saved, and what runs. */
export class GatewayGuardrailEvaluatorService {
  static create(deps: Deps): GatewayGuardrailEvaluatorService {
    return new GatewayGuardrailEvaluatorService(deps);
  }

  private constructor(private readonly deps: Deps) {}

  /** Whether a new guardrail names its evaluator itself; one already saved never asks. */
  async namesEvaluatorItself(projectId: string): Promise<boolean> {
    const organizationId = await this.deps.projects.findOrganizationId(projectId);
    if (!organizationId) return false;
    return this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
      kind: "project",
      projectId,
      organizationId,
    });
  }

  async list(projectId: string): Promise<GatewayGuardrailEvaluator[]> {
    const evaluators = await this.deps.evaluators.getAllWithFields({ projectId });
    const judgeKind = await this.judgeKindOf({ projectId, evaluators });
    return evaluators.map((evaluator) =>
      choiceOf(evaluator, newGuardrailEngineOf({ evaluator, judgeKind })),
    );
  }

  /** The judge the upgrade gives the retired checks among them, by its own choice (ADR-286). */
  private async judgeKindOf({
    projectId,
    evaluators,
  }: {
    projectId: string;
    evaluators: readonly Evaluator[];
  }): Promise<EvaluatorJudgeEngine["kind"]> {
    // Only a retired check needs the project's models read.
    if (!evaluators.some(isMovedByUpgrade)) return "llm_judge";
    const { models, isSaas } = this.deps;
    const column = await models.resolveDecisionModel({ projectId });
    const available = isSaas ? [] : await models.listDecisionModelsForProject({ projectId });
    const { kind } = defaultJudgeModelOf({ isSaas, column, available });
    return kind === "decision" ? "decision" : "llm_judge";
  }

  /** @throws GatewayGuardrailEvaluatorInvalidError when the project has no such evaluator. */
  async getAt(input: VersionAt): Promise<GatewayGuardrailEvaluator> {
    const evaluator = await this.versionAt(input);
    const { projectId } = input;
    const judgeKind = await this.judgeKindOf({ projectId, evaluators: [evaluator] });
    return choiceOf(evaluator, newGuardrailEngineOf({ evaluator, judgeKind }));
  }

  private async versionAt({
    projectId,
    evaluatorId,
    label,
  }: VersionAt): Promise<EvaluatorWithFields> {
    const evaluator = await this.deps.evaluators.findByIdWithFields({
      id: evaluatorId,
      projectId,
    });
    if (!evaluator) throw new GatewayGuardrailEvaluatorInvalidError();
    if (label === null) return evaluator;

    const atLabel = await this.deps.evaluators.findByIdOrSlugWithFields({
      idOrSlug: evaluatorId,
      projectId,
      label,
    });
    if (!atLabel) throw new GatewayGuardrailEvaluatorInvalidError();
    return atLabel;
  }

  private async savedAt(input: VersionAt): Promise<GatewayGuardrailEvaluator> {
    const evaluator = await this.versionAt(input);
    return choiceOf(evaluator, guardrailEngineOf(evaluator));
  }

  /** The guardrails naming their own evaluator that detect personal data at their label. */
  async idsDetectingPii({
    projectId,
    guardrails,
  }: {
    projectId: string;
    guardrails: readonly GatewayGuardrailResource[];
  }): Promise<ReadonlySet<string>> {
    const naming = guardrails.filter(({ usesMonitor }) => !usesMonitor);
    if (naming.length === 0) return new Set();
    const evaluators = new Map(
      (await this.deps.evaluators.getAll({ projectId })).map((row) => [row.id, row]),
    );
    const detecting = await Promise.all(
      naming.map(async ({ id, evaluatorId, evaluatorLabel: label }) => {
        const evaluator = evaluators.get(evaluatorId);
        if (!evaluator) return [];
        const version = label
          ? await this.deps.evaluators.atLabelOrLatest({ evaluator, label })
          : evaluator;
        return detectsPii(version) ? [id] : [];
      }),
    );
    return new Set(detecting.flat());
  }

  /**
   * What a guardrail saves: its variables, defaulted when none are named, and whether the version
   * detects personal data. Refuses what cannot run.
   */
  async checkedChoice({
    projectId,
    evaluatorId,
    label,
    direction,
    variables,
    isSaved = false,
  }: VersionAt & {
    direction: GatewayGuardrailDirection;
    variables: GatewayGuardrailVariables | undefined;
    /** The guardrail names this version already, so an edit asks only what it runs today. */
    isSaved?: boolean;
  }): Promise<{ variables: GatewayGuardrailVariables; detectsPii: boolean }> {
    const named = { projectId, evaluatorId, label };
    const { fields, ...engine } = isSaved ? await this.savedAt(named) : await this.getAt(named);
    const { engineKind } = engine;
    const { refusal } = readGatewayGuardrailRefusal({ ...engine, direction });
    if (refusal) throw new GatewayGuardrailEngineNotAllowedError(refusal);

    const chosen = variables ?? defaultGatewayGuardrailVariables({ fields, direction, engineKind });
    const problems = gatewayGuardrailVariableProblems({ variables: chosen, fields, direction });
    if (Object.keys(problems).length > 0) {
      throw new GatewayGuardrailVariablesInvalidError(problems);
    }
    return { variables: chosen, detectsPii: engine.detectsPii };
  }

  /** Whether a saved guardrail's evaluator detects personal data at its label today. */
  async runsPii({
    projectId,
    evaluatorId,
    evaluatorLabel,
  }: {
    projectId: string;
    evaluatorId: string;
    evaluatorLabel: string | null;
  }): Promise<boolean> {
    const found = await this.deps.evaluators.findById({ id: evaluatorId, projectId });
    if (!found || found.archivedAt) return false;
    const label = evaluatorLabel;
    return detectsPii(await this.deps.evaluators.atLabelOrLatest({ evaluator: found, label }));
  }

  /**
   * The version a check runs. Its engine and its variables are read again, because a label can move
   * after a save to a version that is too slow, or that reads something the guardrail does not map.
   */
  async readForCheck({
    projectId,
    evaluatorId,
    label,
    direction,
    variables,
  }: {
    projectId: string;
    evaluatorId: string;
    label: string | null;
    direction: GatewayGuardrailDirection;
    variables: GatewayGuardrailVariables | null;
  }): Promise<GuardrailEvaluatorReading> {
    const found = await this.deps.evaluators.findById({ id: evaluatorId, projectId });
    if (!found || found.archivedAt) {
      return { kind: "refused", reason: "guardrail evaluator no longer exists" };
    }
    const evaluator = await this.deps.evaluators.atLabelOrLatest({ evaluator: found, label });
    return this.readVersion({ evaluator, direction, variables });
  }

  /**
   * The guardrails, of those given on this evaluator, that run it today and could not once it is
   * as given: those on the label that moves, else those on its latest version. One that refuses
   * already is not stopped by it.
   */
  async findStoppedBy<T extends StoppableGuardrail>({
    evaluator,
    label,
    nothingRuns,
    guardrails,
  }: {
    evaluator: Evaluator;
    label: string | undefined;
    nothingRuns: boolean;
    guardrails: readonly T[];
  }): Promise<T[]> {
    const { id, projectId } = evaluator;
    const following =
      label === undefined
        ? await this.findOnLatest({ evaluator, guardrails })
        : guardrails.filter(({ evaluatorLabel }) => evaluatorLabel === label);
    if (following.length === 0) return [];
    const latest = await this.deps.evaluators.findById({ id, projectId });
    if (!latest) return [];
    const at = { evaluator: latest, label: label ?? null };
    const running = await this.deps.evaluators.atLabelOrLatest(at);
    const stopped = await Promise.all(
      following.map(
        async (guardrail) =>
          (await this.canRun({ guardrail, evaluator: running })) &&
          (nothingRuns || !(await this.canRun({ guardrail, evaluator }))),
      ),
    );
    return following.filter((_, index) => stopped[index]);
  }

  /** Those on no label the evaluator has; none when its latest version's workflow is gone. */
  private async findOnLatest<T extends StoppableGuardrail>({
    evaluator: { id, projectId },
    guardrails,
  }: {
    evaluator: Evaluator;
    guardrails: readonly T[];
  }): Promise<T[]> {
    try {
      const latest = await this.deps.evaluators.findByIdWithFields({ id, projectId });
      if (!latest) return [];
      const labels = new Set((latest.labels ?? []).map(({ label }) => label));
      return guardrails.filter(
        ({ evaluatorLabel }) => evaluatorLabel === null || !labels.has(evaluatorLabel),
      );
    } catch (error) {
      if (isWorkflowNotFound(error)) return [];
      throw error;
    }
  }

  /** Whether a guardrail can run a version; one whose workflow is gone runs nowhere. */
  private async canRun(input: {
    guardrail: StoppableGuardrail;
    evaluator: Evaluator;
  }): Promise<boolean> {
    try {
      return await this.readsAll(input);
    } catch (error) {
      if (isWorkflowNotFound(error)) return false;
      throw error;
    }
  }

  private async readsAll({
    guardrail: { monitor, direction, variables },
    evaluator,
  }: {
    guardrail: StoppableGuardrail;
    evaluator: Evaluator;
  }): Promise<boolean> {
    if (monitor) {
      const described = await this.deps.evaluators.describeFields({ evaluator });
      return monitorGuardrailRuns({ evaluator: described, mappings: monitor.mappings });
    }
    const { kind } = await this.readVersion({ evaluator, direction, variables });
    return kind === "runs";
  }

  /** What a guardrail runs of one version, or why it cannot. */
  private async readVersion({
    evaluator,
    direction,
    variables,
  }: Pick<StoppableGuardrail, "direction" | "variables"> & {
    evaluator: Evaluator;
  }): Promise<GuardrailEvaluatorReading> {
    const { refusal } = readGatewayGuardrailRefusal({ ...guardrailEngineOf(evaluator), direction });
    if (refusal) {
      const reason = refusal === "llm_judge" ? LLM_JUDGE_REFUSED : ENGINE_REFUSED;
      return { kind: "refused", reason };
    }
    const problems = gatewayGuardrailVariableProblems({
      variables: variables ?? {},
      fields: guardrailFieldsOf(await this.deps.evaluators.describeFields({ evaluator })),
      direction,
    });
    if (Object.keys(problems).length > 0) {
      const names = Object.keys(problems).join(", ");
      return { kind: "refused", reason: `guardrail evaluator has nothing to read for ${names}` };
    }
    return { kind: "runs", run: runOf(evaluator) };
  }
}

function choiceOf(
  evaluator: EvaluatorWithFields,
  engine: Pick<GatewayGuardrailEvaluator, "engineKind" | "refusal">,
): GatewayGuardrailEvaluator {
  return {
    id: evaluator.id,
    name: evaluator.name,
    slug: evaluator.slug,
    ...engine,
    detectsPii: detectsPii(evaluator),
    labels: (evaluator.labels ?? []).map(({ label }) => label),
    fields: guardrailFieldsOf(evaluator),
  };
}

function runOf(evaluator: Evaluator): GuardrailEvaluatorRun {
  const verdict = readVerdictEngine(evaluator);
  return {
    evaluatorId: evaluator.id,
    checkType: guardrailCheckTypeOf(evaluator),
    settings: guardrailSettingsOf(evaluator),
    workflowId: evaluator.type === "workflow" ? evaluator.workflowId : null,
    evaluatorVersion: evaluator.version ?? null,
    verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
  };
}
