import { Alert } from "@langwatch/design-system/primitives";
import type { SpanReadTruncation } from "@langwatch/trace-contract";

/** What the cut list feeds: the steps themselves, a view built from them, or a correction's diff. */
export type SpanReadCutNoteKind = "list" | "derived" | "diff";

/** The note's words; a view built from the steps says what it was built from. */
export function spanReadCutNoteText({
  truncation,
  kind,
}: {
  truncation: SpanReadTruncation;
  kind: SpanReadCutNoteKind;
}): string {
  const shown = truncation.shownSpanCount.toLocaleString();
  const total = truncation.totalSpanCount.toLocaleString();
  if (kind === "derived") return `Built from the first ${shown} of ${total} steps.`;
  if (kind === "diff") {
    return `Showing ${shown} of ${total} steps. Corrections to later steps are kept but not shown here.`;
  }
  return `Showing ${shown} of ${total} steps.`;
}

/** Says a trace view's step list was cut at its read's ceiling (langwatch/tasks#325); else nothing. */
export function SpanReadCutNote({
  truncation,
  kind,
}: {
  truncation: SpanReadTruncation | null | undefined;
  kind: SpanReadCutNoteKind;
}) {
  if (!truncation) return null;
  return (
    <Alert.Root status="info" size="sm" width="full" data-testid="span-read-cut-note">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{spanReadCutNoteText({ truncation, kind })}</Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}
