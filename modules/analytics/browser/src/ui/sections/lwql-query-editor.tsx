/**
 * The LangWatchQL editor lent to a peer that keeps one statement of its own (LwqlQueryEditorToken):
 * the one editor with the project's live schema, grown to fit the statement.
 */
import type { LwqlQueryEditorProps } from "@langwatch/analytics-client";
import { Box } from "@langwatch/design-system/primitives";

import { useLwqlSchema } from "../../behavior/use-lwql-schema.ts";
import { LwqlEditor } from "./lwql-editor.tsx";

const LINE_HEIGHT_PX = 18;
const PADDING_PX = 12;
const MAX_LINES = 24;

/** The editor's height: every line of the statement, at least `minLines`, at most MAX_LINES. */
export function lwqlQueryEditorHeight({
  value,
  minLines,
}: {
  value: string;
  minLines: number;
}): number {
  const lines = Math.min(MAX_LINES, Math.max(minLines, value.split("\n").length + 1));
  return lines * LINE_HEIGHT_PX + PADDING_PX;
}

export function LwqlQueryEditor({
  projectId,
  value,
  onChange,
  parameters,
  markers,
  litLines,
  invalid = false,
  minLines = 4,
  ariaLabel = "LangWatchQL query",
  ariaDescribedBy,
  testId = "query-statement",
}: LwqlQueryEditorProps) {
  const schema = useLwqlSchema({ projectId });
  return (
    <Box
      data-testid={testId}
      aria-invalid={invalid || undefined}
      borderWidth="1px"
      borderColor={invalid ? "border.error" : "border"}
      borderRadius="lg"
      overflow="hidden"
      paddingY="6px"
      height={`${lwqlQueryEditorHeight({ value, minLines })}px`}
    >
      <LwqlEditor
        schema={schema}
        value={value}
        onChange={onChange}
        parameters={parameters}
        markers={markers}
        litLines={litLines}
        ariaLabel={ariaLabel}
        ariaDescribedBy={ariaDescribedBy}
      />
    </Box>
  );
}
