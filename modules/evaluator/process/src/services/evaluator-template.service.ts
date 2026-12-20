/**
 * The evaluator templates LangWatch ships (ADR-265): listed only for a project with the online
 * evaluations editor on, and read by id for an evaluator made from one.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import {
  EvaluatorTemplateNotFoundError,
  type EvaluatorTemplate,
} from "@langwatch/evaluator-contract";

import {
  EVALUATOR_TEMPLATES,
  findEvaluatorTemplate,
} from "../features/evaluator-templates/rules/evaluator-templates.rules.ts";

type EvaluatorTemplateServiceOptions = Readonly<{
  /** Whether the project has the online evaluations editor on. */
  isEnabled: (projectId: string) => Promise<boolean>;
}>;

export class EvaluatorTemplateService {
  static create(options: EvaluatorTemplateServiceOptions): EvaluatorTemplateService {
    return new EvaluatorTemplateService(options);
  }

  private constructor(private readonly options: EvaluatorTemplateServiceOptions) {}

  /** Every template in gallery order; none while the project's editor flag is off. */
  async findAll(input: { projectId: string }): Promise<EvaluatorTemplate[]> {
    if (!(await this.options.isEnabled(input.projectId))) return [];
    return [...EVALUATOR_TEMPLATES];
  }

  getById(input: { templateId: string }): EvaluatorTemplate {
    const [template] = findEvaluatorTemplate(input.templateId);
    if (!template) throw new EvaluatorTemplateNotFoundError(input.templateId);
    return template;
  }
}
