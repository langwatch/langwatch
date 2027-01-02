/**
 * How to judge for code: the code box, whether it takes what the query passes, and for code that
 * was edited from an exact check, the way back to that check.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import { Lent } from "@langwatch/browser-host/lent";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Alert, Box, Button, Field, Skeleton, VStack } from "@langwatch/design-system/primitives";
import {
  codeForVariables,
  codeParametersOf,
  EXACT_CHECK_LABELS,
  type ExactCheckKind,
  exactCheckCodeOf,
  isExactCheck,
  type JudgeDraft,
  namesInUseOf,
  withCodeEdited,
  withoutOwnCode,
} from "@langwatch/monitor-contract/draft";
import { CodeBlockEditorToken } from "@langwatch/workflow-client";
import { useId, useState } from "react";

import { RowField } from "../elements/editor-row.tsx";

/** What the code may return; the editor offers them inside `return {...}`. */
const CODE_OUTPUTS = [
  { identifier: "passed", type: "bool", isOptional: true },
  { identifier: "score", type: "float", isOptional: true },
  { identifier: "label", type: "str", isOptional: true },
  { identifier: "details", type: "str", isOptional: true },
];

/** Said once a check's code was edited, with the way back, which asks as it drops the edits. */
function OwnCodeNote({ check, onBack }: { check: ExactCheckKind; onBack: () => void }) {
  const [isConfirming, setConfirming] = useState(false);
  const label = EXACT_CHECK_LABELS[check];
  return (
    <Alert.Root status="info" size="sm" alignItems="center" data-testid="own-code">
      <Alert.Content>
        <Alert.Title>This is now your own code.</Alert.Title>
      </Alert.Content>
      <Button size="xs" variant="outline" onClick={() => setConfirming(true)}>
        Back to {label}
      </Button>
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setConfirming(false)}
        title={`Go back to ${label}?`}
        description="Your changes to the code are dropped."
        confirmLabel="Drop my changes"
        onConfirm={() => {
          setConfirming(false);
          onBack();
        }}
      />
    </Alert.Root>
  );
}

/** Shown where the code does not take what the query passes, with the fix when there is one. */
function InputsDifferNote({
  code,
  variables,
  onTake,
}: {
  code: string;
  variables: readonly string[];
  onTake: () => void;
}) {
  const parameters = codeParametersOf(code);
  const isInStep =
    parameters.length === variables.length && variables.every((name) => parameters.includes(name));
  if (isInStep || variables.length === 0) return null;
  const inUse = namesInUseOf({ code, variables });
  return (
    <Alert.Root status="info" size="sm" data-testid="code-inputs-differ">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>The code does not take the variables from What to evaluate.</Alert.Title>
        <Alert.Description>
          It takes {parameters.join(", ") || "nothing"}; What to evaluate passes{" "}
          {variables.join(", ")}.
          {inUse.length > 0 &&
            ` The code already uses the name ${inUse.join(", ")} for something else. Rename the variable, or change that name in the code.`}
        </Alert.Description>
      </Alert.Content>
      {inUse.length === 0 && (
        <Button size="xs" variant="outline" onClick={onTake}>
          Take those variables
        </Button>
      )}
    </Alert.Root>
  );
}

export function CodeJudgeBody({
  judge,
  onChange,
  variables,
  error,
  hasQuery,
  onHide,
}: {
  /** A code judge, or an exact check whose program is shown. */
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  error?: string | undefined;
  /** Whether a query passes the variables, which the code may then not take. */
  hasQuery: boolean;
  /** Closes the code of an exact check; the member's own code stays open. */
  onHide: () => void;
}) {
  const errorId = useId();
  const check = isExactCheck(judge.engine) ? judge.engine : undefined;
  const code = check ? exactCheckCodeOf({ check, checks: judge.exact }) : judge.code;
  const inputs = check ? codeParametersOf(code) : variables;
  return (
    <VStack align="stretch" gap={3} data-testid="code-body">
      <RowField label="Code" invalid={!!error}>
        {check && (
          <Button size="xs" variant="outline" alignSelf="flex-start" onClick={onHide}>
            Hide code
          </Button>
        )}
        {!check && judge.ownCode && (
          <OwnCodeNote
            check={judge.ownCode.check}
            onBack={() => {
              onHide();
              onChange(withoutOwnCode(judge));
            }}
          />
        )}
        <Box
          width="full"
          aria-describedby={error ? errorId : undefined}
          data-testid="judge-code-field"
        >
          <Lent
            of={CodeBlockEditorToken}
            props={{
              code,
              onChange: (edited: string) =>
                onChange(withCodeEdited({ judge, code: edited, variables })),
              language: "python",
              inputs: inputs.map((identifier) => ({ identifier, type: "str" })),
              outputs: CODE_OUTPUTS,
            }}
            fallback={<Skeleton height="160px" borderRadius="md" />}
          />
        </Box>
        {error && <Field.ErrorText id={errorId}>{error}</Field.ErrorText>}
      </RowField>
      {hasQuery && !check && (
        <InputsDifferNote
          code={judge.code}
          variables={variables}
          onTake={() =>
            onChange({ ...judge, code: codeForVariables({ code: judge.code, variables }) })
          }
        />
      )}
    </VStack>
  );
}
