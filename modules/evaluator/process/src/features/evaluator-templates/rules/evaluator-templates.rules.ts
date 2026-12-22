/**
 * Every shipped evaluator template, in gallery order. A template changes only by raising its
 * version; evaluators made from an older version keep what they were made with. ADR-265.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";

import {
  askedForPersonTemplate,
  callerFrustrationTemplate,
  readBackBeforeActingTemplate,
  taskResolvedTemplate,
} from "./conversation-templates.rules.ts";
import {
  harmfulContentTemplate,
  promptInjectionTemplate,
  secretsInRepliesTemplate,
} from "./security-templates.rules.ts";
import {
  claimsNotInSourcesTemplate,
  confirmationCodeMatchesTemplate,
  falseSuccessClaimTemplate,
  requiredToolCalledTemplate,
  toolArgumentLimitTemplate,
  toolLoopTemplate,
  unjustifiedRefusalTemplate,
} from "./trace-templates.rules.ts";

export const EVALUATOR_TEMPLATES: readonly EvaluatorTemplate[] = [
  taskResolvedTemplate,
  callerFrustrationTemplate,
  readBackBeforeActingTemplate,
  askedForPersonTemplate,
  confirmationCodeMatchesTemplate,
  falseSuccessClaimTemplate,
  unjustifiedRefusalTemplate,
  claimsNotInSourcesTemplate,
  promptInjectionTemplate,
  harmfulContentTemplate,
  secretsInRepliesTemplate,
  toolLoopTemplate,
  requiredToolCalledTemplate,
  toolArgumentLimitTemplate,
];

/** The shipped template with this id, if any. */
export function findEvaluatorTemplate(templateId: string): EvaluatorTemplate[] {
  return EVALUATOR_TEMPLATES.filter((template) => template.id === templateId);
}
