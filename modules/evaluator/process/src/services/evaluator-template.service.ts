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
import { HandledError, isZodLikeError } from "@langwatch/handled-error";
import { AiCallFailedError, type ModelProviderApi } from "@langwatch/model-provider-contract";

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
      if (error instanceof HandledError || !isModelFailure(error)) throw error;
      throw proposalFailureOf(error);
    }
  }

  getById(input: { templateId: string }): EvaluatorTemplate {
    const [template] = findEvaluatorTemplate(input.templateId);
    if (!template) throw new EvaluatorTemplateNotFoundError(input.templateId);
    return template;
  }
}

const TIMEOUT_NAMES: ReadonlySet<string> = new Set(["TimeoutError", "AbortError"]);

/**
 * An answer outside the schema: a Zod error where the model answers through a tool (Anthropic and
 * Bedrock), the model library's own error where it is asked for JSON (every other provider).
 */
function isInvalidAnswer(error: unknown): boolean {
  if (isZodLikeError(error)) return true;
  return error instanceof Error && error.name === "AI_NoObjectGeneratedError";
}

/** The provider's failure, a timeout or an invalid answer; anything else is LangWatch's own. */
function isModelFailure(error: unknown): boolean {
  if (isZodLikeError(error)) return true;
  if (!(error instanceof Error)) return false;
  // The model library names every error it throws with this prefix.
  return error.name.startsWith("AI_") || TIMEOUT_NAMES.has(error.name);
}

/** A provider failure is retryable; an answer that misses the schema is the model's own. */
function proposalFailureOf(error: unknown): AiCallFailedError {
  const invalidAnswer = isInvalidAnswer(error);
  const reason = error instanceof Error ? error.message : String(error);
  const message = invalidAnswer ? "The model answered without a valid proposal" : reason;
  return new AiCallFailedError({
    ...PROPOSAL_FEATURE,
    originalErrorMessage: message.split("\n")[0]!.slice(0, 600),
    retryable: !invalidAnswer && retryableOf(error),
    ...(error instanceof Error ? { reasons: [error] } : {}),
  });
}

/** A provider's own refusal (a 4xx) says it is not retryable; a timeout or outage is. */
function retryableOf(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return true;
  // Out of retries, the library wraps the last attempt's error.
  if ("lastError" in error) return retryableOf(error.lastError);
  return !("isRetryable" in error) || error.isRetryable !== false;
}
