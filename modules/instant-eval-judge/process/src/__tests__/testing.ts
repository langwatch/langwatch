/**
 * Test-only: the real metered judge over memory tables, the paid classifier scripted, for a
 * peer's suite that must see the judge's own price and priced fact. Never production code.
 */
export {
  instantEvalJudgeOverMemory,
  type InstantEvalJudgeClassifierAnswer,
  type InstantEvalJudgeOverMemory,
} from "./support/instant-eval-judge-over-memory.test-fakes.ts";
