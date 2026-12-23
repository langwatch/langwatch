/**
 * How one fixture on one backend kind ended: valid JSON, a named failure, or a refusal.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  InstantEvalJsonSchemaNotFilled,
  InstantEvalJsonSchemaRefusal,
} from "@langwatch/instant-eval-judge-contract";

import type { AnswerFailure } from "../../services/instant-eval-json-schema-answer.service.ts";

export type RunOutcome =
  | Readonly<{ outcome: "valid"; json: unknown }>
  | Readonly<{
      outcome: "failed";
      failure: AnswerFailure | InstantEvalJsonSchemaNotFilled | "channel_failed";
    }>
  | Readonly<{ outcome: "refused"; reason: InstantEvalJsonSchemaRefusal }>;
