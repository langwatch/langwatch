/**
 * The Query editor of What to evaluate as analytics lends it: the LangWatchQL editor completing
 * views, columns and functions from the project's live schema. With nothing lent, the code box.
 */
import {
  LwqlQueryEditorToken,
  type LwqlQueryEditorMarker,
  type LwqlQueryEditorParameter,
} from "@langwatch/analytics-client";
import { Lent } from "@langwatch/browser-host/lent";
import { CodeTextarea } from "@langwatch/design-system/code-textarea";
import type {
  StatementQueryInput,
  StatementQueryInputRender,
} from "@langwatch/design-system/statement-editor";
import type { ReactNode } from "react";

/** The window bounds a batch binds itself, offered after `{` at batch level. */
const PERIOD_PARAMETERS: readonly LwqlQueryEditorParameter[] = [
  {
    name: "dashboard_context_period_start",
    type: "DateTime64(3)",
    description: "The start of the window a batch judges.",
    reserved: true,
  },
  {
    name: "dashboard_context_period_end",
    type: "DateTime64(3)",
    description: "The end of the window a batch judges.",
    reserved: true,
  },
];

/** The parameters the editor completes after `{`: only a batch binds any. */
export function queryEditorParametersOf({
  isBatch,
}: {
  isBatch: boolean;
}): readonly LwqlQueryEditorParameter[] {
  return isBatch ? PERIOD_PARAMETERS : [];
}

/** The refusals that name a place in the statement, drawn there. */
function markersOf(input: StatementQueryInput): LwqlQueryEditorMarker[] {
  return input.issues.flatMap((issue) =>
    issue.at ? [{ message: issue.message, line: issue.at.line, column: issue.at.column }] : [],
  );
}

function LentQueryEditor({
  input,
  projectId,
  isBatch,
  litLines,
}: {
  input: StatementQueryInput;
  projectId: string | undefined;
  isBatch: boolean;
  litLines: readonly number[];
}): ReactNode {
  const codeBox = (
    <CodeTextarea
      language="sql"
      minLines={input.minLines}
      aria-label={input["aria-label"]}
      aria-describedby={input["aria-describedby"]}
      data-testid={input.testId}
      value={input.statement}
      onChange={input.onChange}
      lineTone={(_line, index) => (litLines.includes(index + 1) ? "purple" : undefined)}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      invalid={input.invalid}
    />
  );
  if (!projectId) return codeBox;
  return (
    <Lent
      of={LwqlQueryEditorToken}
      fallback={codeBox}
      props={{
        projectId,
        value: input.statement,
        onChange: input.onChange,
        parameters: queryEditorParametersOf({ isBatch }),
        markers: markersOf(input),
        litLines,
        invalid: input.invalid,
        minLines: input.minLines,
        ariaLabel: input["aria-label"],
        ariaDescribedBy: input["aria-describedby"],
        testId: input.testId,
      }}
    />
  );
}

/** The input the statement editor draws for the Query tab and the query under Variables. */
export function lentQueryInput({
  projectId,
  isBatch,
  litLines,
}: {
  projectId: string | undefined;
  isBatch: boolean;
  /** The lines, from 1, that Langy just changed. */
  litLines: readonly number[];
}): StatementQueryInputRender {
  return (input) => (
    <LentQueryEditor
      input={input}
      projectId={projectId}
      isBatch={isBatch}
      litLines={litLines}
    />
  );
}
