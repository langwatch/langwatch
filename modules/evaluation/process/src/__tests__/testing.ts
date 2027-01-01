/**
 * Test-only doubles for a peer's suite. Application code reaches the evaluation only through
 * `EvaluationApi`.
 */
export { instantEvalGuardrailCheckOver } from "./support/instant-eval-guardrail-check.test-fakes.ts";
export { movedGuardrailCheckOver } from "./support/moved-guardrail-check.test-fakes.ts";
