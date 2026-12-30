/**
 * The evaluator templates LangWatch ships (ADR-265): listed only for a project with the online
 * evaluations editor on, and read by id for an evaluator made from one.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import {
  EvaluatorTemplateNotFoundError,
  EvaluatorTemplatesNotEnabledError,
  type EvaluatorProposal,
  type EvaluatorProposalInput,
  type EvaluatorTemplate,
} from "@langwatch/evaluator-contract";
import { structuredFailureOf, type ModelProviderApi } from "@langwatch/model-provider-contract";

import {
  evaluatorProposalDraftSchema,
  proposalOfDraft,
  proposalSystemPrompt,
} from "../features/evaluator-templates/rules/evaluator-proposal.rules.ts";
import {
  EVALUATOR_TEMPLATES,
  findEvaluatorTemplate,
} from "../features/evaluator-templates/rules/evaluator-templates.rules.ts";

type EvaluatorTemplateServiceOptions = Readonly<{
  /** Whether the project has the online evaluations editor on. */
  isEnabled: (projectId: string) => Promise<boolean>;
  /** The project's model a proposal is written on. */
  models: Pick<ModelProviderApi, "generateStructured">;
}>;

/** The model a proposal is written on: a fast one, as AI search is. */
const PROPOSAL_FEATURE = {
  featureKey: "evaluator.propose",
  role: "FAST",
  featureDisplayName: "Describe an evaluation",
} as const;
const PROPOSAL_TIMEOUT_MS = 30_000;

/** The template as clients get it, with the empty reasons published SDKs read. */
function servedTemplateOf(template: EvaluatorTemplate): EvaluatorTemplate {
  const { judge } = template;
  return judge.engine === "decision" ? { ...template, judge: { ...judge, reasons: [] } } : template;
}

export class EvaluatorTemplateService {
  static create(options: EvaluatorTemplateServiceOptions): EvaluatorTemplateService {
    return new EvaluatorTemplateService(options);
  }

  private constructor(private readonly options: EvaluatorTemplateServiceOptions) {}

  /** Every template in gallery order; none while the project's editor flag is off. */
  async findAll(input: { projectId: string }): Promise<EvaluatorTemplate[]> {
    if (!(await this.options.isEnabled(input.projectId))) return [];
    return EVALUATOR_TEMPLATES.map(servedTemplateOf);
  }

  /** An evaluation proposed from a plain description, on the project's own model. */
  async propose(input: EvaluatorProposalInput): Promise<EvaluatorProposal> {
    if (!(await this.options.isEnabled(input.projectId))) {
      throw new EvaluatorTemplatesNotEnabledError();
    }
    try {
      const draft = evaluatorProposalDraftSchema.parse(
        await this.options.models.generateStructured({
          projectId: input.projectId,
          featureKey: PROPOSAL_FEATURE.featureKey,
          schema: evaluatorProposalDraftSchema,
          system: proposalSystemPrompt(),
          prompt: input.description,
          timeoutMs: PROPOSAL_TIMEOUT_MS,
          maxRetries: 1,
        }),
      );
      return proposalOfDraft(draft);
    } catch (error) {
      throw structuredFailureOf({
        error,
        feature: PROPOSAL_FEATURE,
        invalidAnswer: "The model answered without a valid proposal",
      });
    }
  }

  getById(input: { templateId: string }): EvaluatorTemplate {
    const [template] = findEvaluatorTemplate(input.templateId);
    if (!template) throw new EvaluatorTemplateNotFoundError(input.templateId);
    return template;
  }
}
