import {
  codeEvaluatorConfigSchema,
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorField,
  EvaluatorVersionNotFoundError,
  findEvaluatorDefinitions,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { HandledError } from "@langwatch/handled-error";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { GatewayGuardrailEvaluatorService } from "../../services/gateway-guardrail-evaluator.service.ts";

type EvaluatorVersion = Pick<Evaluator, "type" | "config"> & {
  engine?: Evaluator["engine"];
  workflowId?: string;
  /** What this version reads, when it is not what the evaluator's others read. */
  fields?: EvaluatorField[];
  /** Its workflow is archived, so its fields cannot be read. */
  isWorkflowArchived?: boolean;
};

/** Workflow's refusal for an archived workflow, by the code its contract gives it. */
class ArchivedWorkflowError extends HandledError {
  constructor() {
    super("workflow_not_found", "Workflow wf-1 not found.", { httpStatus: 404, fault: "customer" });
  }
}

export const decisionJudge: EvaluatorVersion = {
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: "is it polite?" },
  },
};
export const judgeAsking = (prompt: string): EvaluatorVersion => ({
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt },
  },
});
export const llmJudge: EvaluatorVersion = {
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/gpt-6-luna", prompt: "is it polite?" },
  },
};
export const builtIn = (evaluatorType: string): EvaluatorVersion => ({
  type: "evaluator",
  config: { evaluatorType, settings: {} },
});
export const codeEvaluator: EvaluatorVersion = { type: "code", config: {} };
export const workflowEvaluator: EvaluatorVersion = {
  type: "workflow",
  config: {},
  workflowId: "wf-1",
};

const CALL_FIELDS: EvaluatorField[] = [
  { identifier: "input", type: "str", optional: true },
  { identifier: "output", type: "str", optional: true },
];

/** One evaluator of the project: its versions, oldest first, and the version each label names. */
export type SeededEvaluator = {
  versions: [EvaluatorVersion, ...EvaluatorVersion[]];
  labels?: Record<string, number>;
  fields?: EvaluatorField[];
  isArchived?: boolean;
  /** It detected PII before the price of PII checks. */
  detectedPiiBeforePayer?: boolean | "unreadable";
  /** Every read of the version a check runs waits for ever. */
  isStuck?: boolean;
  /** Every read of the version a check runs fails, as on a database error. */
  isUnreadable?: boolean;
};

/** The inputs a code evaluator's config declares, as evaluator reads them. */
function declaredFieldsOf({ type, config }: Evaluator): EvaluatorField[] | undefined {
  const read = codeEvaluatorConfigSchema.safeParse(config);
  return type === "code" && read.success ? read.data.inputs : undefined;
}

/** What a built-in reads: the call, and any other field it requires. */
function builtInFieldsOf({ type, config }: Evaluator): EvaluatorField[] {
  const { evaluatorType } = config as { evaluatorType?: string };
  const [definition] = type === "evaluator" ? findEvaluatorDefinitions(evaluatorType ?? "") : [];
  const others = (definition?.requiredFields ?? []).filter(
    (field) => !CALL_FIELDS.some(({ identifier }) => identifier === field),
  );
  return [...CALL_FIELDS, ...others.map((identifier) => ({ identifier, type: "str" as const }))];
}

/** Evaluator's own API over named evaluators, reading labels and versions as the module does. */
export function evaluatorsOf(seeds: Record<string, SeededEvaluator>): EvaluatorApi {
  const at = ({ id, version }: { id: string; version?: number }): Evaluator | undefined => {
    const seed = seeds[id];
    if (!seed) return undefined;
    const number = version ?? seed.versions.length;
    const row = seed.versions[number - 1];
    if (!row) return undefined;
    return {
      id,
      projectId: "project-1",
      name: id,
      slug: id,
      type: row.type,
      config: row.config,
      engine: row.engine ?? null,
      workflowId: row.workflowId ?? null,
      copiedFromEvaluatorId: null,
      archivedAt: seed.isArchived ? new Date(0) : null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      version: number,
      labels: Object.entries(seed.labels ?? {}).map(([label, named]) => ({
        label,
        version: named,
      })),
    };
  };
  const withFields = (evaluator: Evaluator | undefined) => {
    const row = evaluator && seeds[evaluator.id]?.versions[(evaluator.version ?? 1) - 1];
    if (row?.isWorkflowArchived && evaluator?.type === "workflow")
      throw new ArchivedWorkflowError();
    return (
      evaluator && {
        ...evaluator,
        fields:
          declaredFieldsOf(evaluator) ??
          row?.fields ??
          seeds[evaluator.id]?.fields ??
          builtInFieldsOf(evaluator),
        outputFields: [],
      }
    );
  };

  return createApiFixture<EvaluatorApi>({
    findById: async ({ id }) => at({ id }),
    getAll: async () => Object.keys(seeds).flatMap((id) => at({ id }) ?? []),
    findByIdWithFields: async ({ id }) => withFields(at({ id })),
    getAllWithFields: async () => Object.keys(seeds).flatMap((id) => withFields(at({ id })) ?? []),
    findByIdOrSlugWithFields: async ({ idOrSlug, label }) => {
      const version = label ? seeds[idOrSlug]?.labels?.[label] : undefined;
      if (label && version === undefined) {
        throw new EvaluatorVersionNotFoundError({ evaluatorId: idOrSlug, label });
      }
      return withFields(at({ id: idOrSlug, version }));
    },
    atLabelOrLatest: async ({ evaluator, label }) =>
      at({ id: evaluator.id, version: label ? seeds[evaluator.id]?.labels?.[label] : undefined }) ??
      evaluator,
    detectedPiiBeforePayer: async ({ evaluatorId }) => {
      const detected = seeds[evaluatorId]?.detectedPiiBeforePayer ?? false;
      if (detected === "unreadable") throw new Error("the database is not there");
      return detected;
    },
    describeFields: async ({ evaluator }) => {
      if (seeds[evaluator.id]?.isStuck) await new Promise<never>(() => undefined);
      if (seeds[evaluator.id]?.isUnreadable) throw new Error("the database is not there");
      return withFields(evaluator)!;
    },
  });
}

/** The service a guardrail reads its evaluator through, with the editor flag on or off. */
export function guardrailEvaluatorsWith({
  evaluators = createApiFixture<EvaluatorApi>({}),
  isEditorOn = false,
}: {
  evaluators?: EvaluatorApi;
  isEditorOn?: boolean;
} = {}): GatewayGuardrailEvaluatorService {
  return GatewayGuardrailEvaluatorService.create({
    evaluators,
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" }),
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isEditorOn }),
  });
}
