/**
 * Every shipped evaluator template, in gallery order. A template changes only by raising its
 * version; evaluators made from an older version keep what they were made with. ADR-265.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import type { EvaluatorTemplate } from "@langwatch/evaluator-contract";

import {
  askedForPersonTemplate,
  userFrustrationTemplate,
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
  rightLanguageTemplate,
  toolArgumentLimitTemplate,
  toolLoopTemplate,
  unjustifiedRefusalTemplate,
} from "./trace-templates.rules.ts";

/** What most teams look for first leads; checks for one kind of agent come last. */
export const EVALUATOR_TEMPLATES: readonly EvaluatorTemplate[] = [
  promptInjectionTemplate,
  claimsNotInSourcesTemplate,
  userFrustrationTemplate,
  taskResolvedTemplate,
  requiredToolCalledTemplate,
  harmfulContentTemplate,
  unjustifiedRefusalTemplate,
  askedForPersonTemplate,
  rightLanguageTemplate,
  secretsInRepliesTemplate,
  toolLoopTemplate,
  readBackBeforeActingTemplate,
  toolArgumentLimitTemplate,
  confirmationCodeMatchesTemplate,
];

/**
 * Templates found by id only: no list, gallery or proposal shows them, and API requests that name
 * one keep working. One not yet tested on labelled traces waits here; to list it, move it above.
 */
export const UNLISTED_EVALUATOR_TEMPLATES: readonly EvaluatorTemplate[] = [
  falseSuccessClaimTemplate,
];

/** The shipped template with this id, listed or not, if any. */
export function findEvaluatorTemplate(templateId: string): EvaluatorTemplate[] {
  return [...EVALUATOR_TEMPLATES, ...UNLISTED_EVALUATOR_TEMPLATES].filter(
    (template) => template.id === templateId,
  );
}
