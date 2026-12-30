/**
 * The one answer checker the corpus reads with: the production one, so the corpus checks what
 * the completion checks. @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { InstantEvalJsonSchemaAnswerService } from "../../services/instant-eval-json-schema-answer.service.ts";

export const answers = InstantEvalJsonSchemaAnswerService.create();
