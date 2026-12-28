/** Workflow UI lent by token to modules that show a version, run a workflow or clamp text. */

import { uiTokens } from "@langwatch/module";
import type { WorkflowField } from "@langwatch/workflow-contract";
import type { ReactNode } from "react";

/** What a screen hands workflow's version badge; no version draws an empty badge. */
export type VersionBoxProps = {
  version?: { autoSaved?: boolean; version: string };
  minWidth?: string;
  backgroundColor?: string;
};

/** What the experiment workbench hands workflow's "Run via API" dialog. */
export type RunExperimentViaApiDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  experimentSlug: string;
  entryFields: WorkflowField[];
  datasetColumns: string[];
  datasetName?: string;
  projectSlug?: string;
  /** The experiment's saved concurrency, the dialog's starting execution choice. */
  concurrency?: number;
};

/** What a screen hands workflow's clamped text that expands into a dialog. */
export type HoverableBigTextProps = {
  children: ReactNode;
  lineClamp?: number;
  expandedVersion?: string;
  expandable?: boolean;
};

/** What a screen hands workflow's marker for a trace field the reader may not see. */
export type RedactedFieldProps = {
  field: "input" | "output";
  children: ReactNode;
  loadingComponent?: ReactNode;
  redacted?: boolean;
  visibleTo?: string | null;
};

/** What a form hands workflow's code editor: a preview that opens the full editor on click. */
export type CodeBlockEditorProps = {
  code: string;
  onChange: (code: string) => void;
  language?: string;
  /** The inputs the code takes, offered as known names in the editor. */
  inputs?: readonly { identifier: string; type: string }[];
  /** The outputs the code returns, offered inside `return {...}`; warned on unless optional. */
  outputs?: readonly { identifier: string; type: string; isOptional?: boolean }[];
  /** Keeps cursor and scroll across opens of the same code. */
  viewStateKey?: string;
};

export const VersionBoxToken = uiTokens("workflow").component<VersionBoxProps>("versionBox");
export const RunExperimentViaApiDialogToken = uiTokens(
  "workflow",
).component<RunExperimentViaApiDialogProps>("runExperimentViaApiDialog");
export const HoverableBigTextToken =
  uiTokens("workflow").component<HoverableBigTextProps>("hoverableBigText");
export const RedactedFieldToken =
  uiTokens("workflow").component<RedactedFieldProps>("redactedField");
export const CodeBlockEditorToken =
  uiTokens("workflow").component<CodeBlockEditorProps>("codeBlockEditor");
