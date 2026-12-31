import type { BoxProps } from "@langwatch/design-system/primitives";
import type { AvailableSource, RenderSourceIcon } from "@langwatch/design-system/variable-mapping";
import type { PromptTextareaProps } from "@langwatch/prompt-client";

import type { Variable } from "../variables-section.tsx";

export type PromptTextAreaOnAddMention = {
  value: string;
  display: string;
  startPos: number;
  endPos: number;
};

export type PromptTextAreaWithVariablesProps = {
  /** Draws a source's icon; the consumer owns the icon set. */
  renderSourceIcon?: RenderSourceIcon;
  /** The prompt text value */
  value: string;
  /** Callback when text changes */
  onChange: (value: string) => void;
  /** Placeholder text */
  placeholder?: string;
  /** Available sources for variable insertion */
  availableSources?: AvailableSource[];
  /** Current variables defined in the prompt */
  variables?: Variable[];
  /** Callback when a new variable should be created */
  onCreateVariable?: (variable: Variable) => void;
  /** What the undefined variables banner offers in place of creating the first one. */
  fixMissing?: PromptTextareaProps["fixMissing"];
  /** Callback when a variable mapping should be set */
  onSetVariableMapping?: (identifier: string, sourceId: string, field: string) => void;
  /** Whether the textarea is disabled */
  disabled?: boolean;
  /** Whether to show the "Add variable" button */
  showAddContextButton?: boolean;
  /** Minimum height */
  minHeight?: string;
  /** Maximum height */
  maxHeight?: string;
  /** Whether the field has an error (shows red border) */
  hasError?: boolean;
  /**
   * Legacy callback for optimization studio edge connections.
   * Called when a user selects a field from another node (otherNodesFields).
   * Returns the new handle name that was created (may differ from field if handle already exists).
   */
  onAddEdge?: (
    nodeId: string,
    field: string,
    content: PromptTextAreaOnAddMention,
  ) => string | undefined;
  /**
   * Legacy: fields from other nodes in optimization studio.
   * Each key is a nodeId, value is array of field names.
   */
  otherNodesFields?: Record<string, string[]>;
  /** Borderless mode for cleaner integration (e.g., in Messages mode) */
  borderless?: boolean;
  /** Whether to fill remaining height (only applies in borderless mode) */
  fillHeight?: boolean;
  /** Role identifier for focusing (e.g., "system" for system prompt) */
  role?: string;
} & Omit<BoxProps, "onChange">;
