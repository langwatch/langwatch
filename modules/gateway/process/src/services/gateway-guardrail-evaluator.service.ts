import {
  resolveEvaluatorEffectiveSettings,
  resolveEvaluatorEngine,
} from "@langwatch/evaluation-contract";
import {
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorEngine,
  type EvaluatorWithFields,
  readVerdictEngine,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  defaultGatewayGuardrailVariables,
  type GatewayGuardrailDirection,
  type GatewayGuardrailEvaluator,
  GatewayGuardrailEngineNotAllowedError,
  GatewayGuardrailEvaluatorInvalidError,
  readGatewayGuardrailRefusal,
  gatewayGuardrailVariableProblems,
  type GatewayGuardrailVariables,
  GatewayGuardrailVariablesInvalidError,
} from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import { guardrailEngineOf, guardrailFieldsOf } from "../rules/gateway-guardrail-engine.rules.ts";

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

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

/** Reads the evaluator a guardrail names, at its label: what may be saved, and what runs. */
export class GatewayGuardrailEvaluatorService {
  static create(input: {
    evaluators: EvaluatorApi;
    projects: Pick<ProjectApi, "findOrganizationId">;
    flags: Pick<FeatureFlagApi, "isEnabled">;
  }): GatewayGuardrailEvaluatorService {
    return new GatewayGuardrailEvaluatorService(input);
  }

  private constructor(
    private readonly deps: {
      evaluators: EvaluatorApi;
      projects: Pick<ProjectApi, "findOrganizationId">;
      flags: Pick<FeatureFlagApi, "isEnabled">;
    },
  ) {}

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
    return evaluators.map(choiceOf);
  }

  /** @throws GatewayGuardrailEvaluatorInvalidError when the project has no such evaluator. */
  async getAt({
    projectId,
    evaluatorId,
    label,
  }: {
    projectId: string;
    evaluatorId: string;
    label: string | null;
  }): Promise<GatewayGuardrailEvaluator> {
    const evaluator = await this.deps.evaluators.findByIdWithFields({
      id: evaluatorId,
      projectId,
    });
    if (!evaluator) throw new GatewayGuardrailEvaluatorInvalidError();
    if (label === null) return choiceOf(evaluator);

    const atLabel = await this.deps.evaluators.findByIdOrSlugWithFields({
      idOrSlug: evaluatorId,
      projectId,
      label,
    });
    if (!atLabel) throw new GatewayGuardrailEvaluatorInvalidError();
    return choiceOf(atLabel);
  }

  /** The variables a guardrail saves, defaulted when none are named; refuses what cannot run. */
  async variablesFor({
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
    variables: GatewayGuardrailVariables | undefined;
  }): Promise<GatewayGuardrailVariables> {
    const { fields, ...engine } = await this.getAt({ projectId, evaluatorId, label });
    const { engineKind } = engine;
    const { refusal } = readGatewayGuardrailRefusal({ ...engine, direction });
    if (refusal) throw new GatewayGuardrailEngineNotAllowedError(refusal);

    const chosen = variables ?? defaultGatewayGuardrailVariables({ fields, direction, engineKind });
    const problems = gatewayGuardrailVariableProblems({ variables: chosen, fields, direction });
    if (Object.keys(problems).length > 0) {
      throw new GatewayGuardrailVariablesInvalidError(problems);
    }
    return chosen;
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
    if (readGatewayGuardrailRefusal({ ...guardrailEngineOf(evaluator), direction }).refusal) {
      return { kind: "refused", reason: "guardrail evaluator does not run on the gateway" };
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

function choiceOf(evaluator: EvaluatorWithFields): GatewayGuardrailEvaluator {
  return {
    id: evaluator.id,
    name: evaluator.name,
    slug: evaluator.slug,
    ...guardrailEngineOf(evaluator),
    labels: (evaluator.labels ?? []).map(({ label }) => label),
    fields: guardrailFieldsOf(evaluator),
  };
}

function runOf(evaluator: Evaluator): GuardrailEvaluatorRun {
  const { config } = evaluator;
  const record =
    config !== null && typeof config === "object" && !Array.isArray(config) ? config : null;
  const { settings } = resolveEvaluatorEffectiveSettings({
    config: record,
    parameters: null,
    evaluatorRecordType: evaluator.type,
  });
  const verdict = readVerdictEngine(evaluator);
  return {
    evaluatorId: evaluator.id,
    checkType: resolveEvaluatorEngine({ config: record, checkType: "", evaluator }),
    settings: settings ?? {},
    workflowId: evaluator.type === "workflow" ? evaluator.workflowId : null,
    evaluatorVersion: evaluator.version ?? null,
    verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
  };
}
