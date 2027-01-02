import { Alert, Button } from "@langwatch/design-system/primitives";
import type { MissingVariablesFix, PromptTextareaProps } from "@langwatch/prompt-client";
import type { RefObject } from "react";

import type { Variable } from "../../variables-section.tsx";

type Offers = {
  onCreateVariable: ((variable: Variable) => void) | undefined;
  /** The caller's own fix, in place of creating the first one. */
  fixMissing: PromptTextareaProps["fixMissing"];
};

function fixOf({
  names,
  fixMissing,
  onCreateVariable,
}: Offers & { names: string[] }): MissingVariablesFix | undefined {
  const [first] = names;
  if (first === undefined) return undefined;
  if (fixMissing) return fixMissing(names);
  if (!onCreateVariable) return undefined;
  return {
    label: `Create "${first}"`,
    onFix: () => onCreateVariable({ identifier: first, type: "str" }),
  };
}

/** Names the variables the prompt uses but never defines, with a one-click fix. */
export function UndefinedVariablesBanner({
  bannerRef,
  invalidVariables,
  borderless,
  onCreateVariable,
  fixMissing,
}: Offers & {
  bannerRef: RefObject<HTMLDivElement | null>;
  invalidVariables: string[];
  borderless: boolean;
}) {
  if (invalidVariables.length === 0) return null;
  const fix = fixOf({ names: invalidVariables, fixMissing, onCreateVariable });
  return (
    <Alert.Root
      ref={bannerRef}
      status="error"
      size="sm"
      marginBottom={1}
      position="absolute"
      bottom={borderless ? -2 : 0}
      marginLeft={1}
      width="calc(100% - 8px)"
      data-testid="undefined-variables-banner"
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>Undefined variables: {invalidVariables.join(", ")}</Alert.Description>
      </Alert.Content>
      {fix && (
        <Button
          size="xs"
          height="20px"
          variant="surface"
          colorPalette="red"
          flexShrink={0}
          data-testid="create-missing-variable-button"
          onClick={fix.onFix}
        >
          {fix.label}
        </Button>
      )}
    </Alert.Root>
  );
}
