import type { Protections, PromptStudioSpanResult } from "@langwatch/trace-contract";

import {
  createAttributeRedactor,
  hiddenCategoryAudience,
  redactedPlaceholder,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import type { PromptStudioSpanRow } from "./trace-legacy-prompt-studio-span.rules.ts";

/**
 * Why a span is not handed to the prompt playground (#8549): it started before
 * the plan's visibility window. Hidden content categories are redacted by
 * `derivePromptStudioSpan`, as the drawer shows them.
 */
export type PromptStudioWithholding = "outside_visibility_window";

/** Whether the viewer may open a derived span, or why it is withheld. */
export type PromptStudioSpanAccess = "open" | PromptStudioWithholding;

/**
 * The rows with every attribute the viewer's attribute policies hide replaced
 * by the drawer's placeholder, before any prompt variable or parameter is
 * read out of them. Rows return unchanged when nothing is hidden.
 */
export function redactPromptStudioRows(
  rows: PromptStudioSpanRow[],
  protections: Protections,
): PromptStudioSpanRow[] {
  if ((protections.hiddenAttributes?.length ?? 0) === 0) return rows;
  const redact = createAttributeRedactor({ hidden: protections.hiddenAttributes });
  return rows.map((row) => {
    const SpanAttributes = redact(row.SpanAttributes);
    return SpanAttributes === row.SpanAttributes ? row : { ...row, SpanAttributes };
  });
}

/**
 * Whether the viewer may open this derived span, or why it is withheld. Under
 * a visibility window, a span whose start is unknown is withheld: nothing
 * shows it is inside the window.
 */
export function promptStudioSpanAccess({
  span,
  protections,
}: {
  span: PromptStudioSpanResult;
  protections: Protections;
}): PromptStudioSpanAccess {
  const cutoffMs = protections.visibilityCutoffMs;
  if (cutoffMs === null || cutoffMs === undefined) return "open";
  const startedAt = Number(span.timestamps?.started_at);
  if (!Number.isFinite(startedAt) || startedAt < cutoffMs) return "outside_visibility_window";
  return "open";
}

/**
 * The span with a system prompt the viewer may not read replaced by the drawer's
 * placeholder, in the system messages and in the prompt config (#8549).
 */
export function hideSystemPrompt({
  span,
  protections,
}: {
  span: PromptStudioSpanResult;
  protections: Protections;
}): PromptStudioSpanResult {
  const system = hiddenCategoryAudience({ protections, category: "system" });
  if (!system.hidden) return span;
  const placeholder = redactedPlaceholder(system.visibleTo);
  const { systemPrompt } = span.llmConfig;
  return {
    ...span,
    messages: span.messages.map((message) =>
      message.role === "system" ? { ...message, content: placeholder } : message,
    ),
    llmConfig: {
      ...span.llmConfig,
      ...(systemPrompt ? { systemPrompt: placeholder as typeof systemPrompt } : {}),
    },
  };
}
