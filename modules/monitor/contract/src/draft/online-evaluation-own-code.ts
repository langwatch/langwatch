/**
 * An exact check turned into the member's own code, and back: the first edit of its program makes
 * the evaluator a code one, and the way back drops the edits. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import { codeParametersOf, namesInUseOf } from "./online-evaluation-code-names.ts";
import {
  exactCheckCodeOf,
  exactCheckReadsOf,
  isExactCheck,
} from "./online-evaluation-exact-checks.ts";
import { type JudgeDraft, withCodeInputs } from "./online-evaluation-judge.ts";

/**
 * The code taking what the query passes, and what the check reads where the query lacks it. Left as
 * written when the edit changed what it takes, or when it uses one of the names for something else.
 */
function overVariables({
  code,
  program,
  reads,
  variables,
}: {
  code: string;
  program: string;
  /** The variables the check reads. */
  reads: readonly string[];
  variables: readonly string[];
}): string {
  const own = codeParametersOf(program);
  const isAsWritten = codeParametersOf(code).join() === own.join();
  const taken = [...new Set([...variables, ...reads])];
  const isInStep = taken.length === own.length && taken.every((name) => own.includes(name));
  if (!isAsWritten || isInStep) return code;
  return namesInUseOf({ code, variables: taken }).length > 0 ? code : withCodeInputs(code, taken);
}

/** The judge after its code was edited: a check whose program changed is the member's own code. */
export function withCodeEdited({
  judge,
  code,
  variables,
}: {
  judge: JudgeDraft;
  code: string;
  variables: readonly string[];
}): JudgeDraft {
  if (!isExactCheck(judge.engine)) return { ...judge, code };
  const check = judge.engine;
  const program = exactCheckCodeOf({ check, checks: judge.exact });
  const reads = exactCheckReadsOf({ check, checks: judge.exact });
  if (code === program) return judge;
  return {
    ...judge,
    engine: "code",
    code: overVariables({ code, program, reads, variables }),
    ownCode: { check, replacedCode: judge.code },
  };
}

/** The check the code was edited from, as it was before the edits. */
export function withoutOwnCode(judge: JudgeDraft): JudgeDraft {
  if (!judge.ownCode) return judge;
  const { ownCode, ...rest } = judge;
  return { ...rest, engine: ownCode.check, code: ownCode.replacedCode };
}
