/**
 * An exact check turned into the member's own code, and back: the first edit of its program makes
 * the evaluator a code one, and the way back drops the edits. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import { codeParametersOf } from "./online-evaluation-code-names.ts";
import { exactCheckCodeOf, isExactCheck } from "./online-evaluation-exact-checks.ts";
import { type JudgeDraft, withCodeInputs } from "./online-evaluation-judge.ts";

/** The code taking every variable the query passes, unless the edit changed what it takes. */
function overVariables({
  code,
  program,
  variables,
}: {
  code: string;
  program: string;
  variables: readonly string[];
}): string {
  const own = codeParametersOf(program);
  const isAsWritten = codeParametersOf(code).join() === own.join();
  const passesMore = variables.some((name) => !own.includes(name));
  return isAsWritten && passesMore ? withCodeInputs(code, variables) : code;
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
  if (code === program) return judge;
  return {
    ...judge,
    engine: "code",
    code: overVariables({ code, program, variables }),
    ownCode: { check, replacedCode: judge.code },
  };
}

/** The check the code was edited from, as it was before the edits. */
export function withoutOwnCode(judge: JudgeDraft): JudgeDraft {
  if (!judge.ownCode) return judge;
  const { ownCode, ...rest } = judge;
  return { ...rest, engine: ownCode.check, code: ownCode.replacedCode };
}
