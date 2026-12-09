/**
 * What the connector editor's Parameters section shows (ADR-226): the inputs its blocks' typed code
 * declares, read only.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import {
  CONNECTOR_BLOCK_KINDS,
  connectorInputSchemaIssueSchema,
  inputSchemaDocumentSchema,
  registeredInputSchemaOf,
  type ConnectorBlockKind,
  type ConnectorInputSchemaDerivation,
  type ConnectorInputSchemaIssue,
  type DeriveConnectorInputSchemaInput,
  type InputSchemaDocument,
} from "@langwatch/agent-contract";

import type { ConnectorForm } from "./connector-form.ts";
import { isUntouchedBlock } from "./connector-starters.ts";

/** The blocks each input is a parameter of, in run order. */
export type ConnectorInputUsedBy = Readonly<Record<string, readonly ConnectorBlockKind[]>>;

/** What the editor last learned from its unsaved blocks this session. */
export type ConnectorDerivedReading = {
  /** The last good derive; `schema` is null while the code declares no parameter. */
  derived?: { schema: InputSchemaDocument | null; usedBy: ConnectorInputUsedBy };
  /** Why the latest derive could not replace it. */
  issue?: ConnectorParametersIssue;
};

/** Why the parameters shown are not the code's latest, with the block and line to look at. */
export type ConnectorParametersIssue = {
  text: string;
  /** The sentence to add once the last parameters read are shown beneath the error. */
  whenShown?: string;
  block?: ConnectorBlockKind;
  line?: number;
  /** The error as the named block's own alert words it. */
  blockText?: string;
};

export type ConnectorParametersView = {
  schema: InputSchemaDocument | undefined;
  usedBy: ConnectorInputUsedBy | undefined;
  issue: ConnectorParametersIssue | undefined;
};

export const BLOCK_TITLE_BY_KIND: Record<ConnectorBlockKind, string> = {
  setup: "Setup",
  call: "Call",
  teardown: "Teardown",
};

/** A derive asked while the code runner did not answer at all. */
export const UNANSWERED_DERIVATION: ConnectorInputSchemaDerivation = {
  status: "failed",
  issue: { reason: "unavailable", message: "The derive did not answer." },
};

/**
 * The derive request for the blocks a save would keep; none while the call block has no code.
 * An untouched setup or teardown is left out, as on save, since a run never runs it.
 */
export function deriveInputOf({
  projectId,
  form,
}: {
  projectId: string;
  form: Pick<ConnectorForm, "callCode" | "setupCode" | "teardownCode">;
}): DeriveConnectorInputSchemaInput | undefined {
  const call = blockOf(form.callCode);
  if (!call) return void 0;
  const setup = writtenBlockOf({ kind: "setup", code: form.setupCode });
  const teardown = writtenBlockOf({ kind: "teardown", code: form.teardownCode });
  return {
    projectId,
    call,
    ...(setup ? { setup } : {}),
    ...(teardown ? { teardown } : {}),
  };
}

function blockOf(code: string | null) {
  return code && code.trim() !== "" ? { language: "python" as const, code } : void 0;
}

function writtenBlockOf({ kind, code }: { kind: "setup" | "teardown"; code: string }) {
  return isUntouchedBlock({ kind, code }) ? void 0 : blockOf(code);
}

/** The reading after a derive answers: a conflict or failure keeps the last good schema. */
export function readingAfter({
  previous,
  derivation,
}: {
  previous: ConnectorDerivedReading;
  derivation: ConnectorInputSchemaDerivation;
}): ConnectorDerivedReading {
  switch (derivation.status) {
    case "derived": {
      const parsed = inputSchemaDocumentSchema.safeParse(derivation.inputSchema);
      return {
        derived: {
          schema: parsed.success ? parsed.data : null,
          usedBy: usedByOf(derivation.usedBy),
        },
      };
    }
    case "conflict":
      return { ...previous, issue: { text: derivation.message } };
    case "failed":
      return { ...previous, issue: issueOf(derivation.issue) };
  }
}

/**
 * The table to show: this session's derive, else the schema stored by the last save.
 */
export function connectorParametersView({
  savedConfig,
  reading,
}: {
  savedConfig: unknown;
  reading: ConnectorDerivedReading;
}): ConnectorParametersView {
  const raised = reading.issue ?? (reading.derived ? void 0 : storedIssueText(savedConfig));
  const fromCode = reading.derived ?? storedDerived(savedConfig);
  const schema =
    fromCode?.schema && Object.keys(fromCode.schema.properties).length > 0
      ? fromCode.schema
      : void 0;
  return {
    schema,
    usedBy: schema ? fromCode?.usedBy : void 0,
    issue: raised && settled({ issue: raised, parametersShown: schema !== void 0 }),
  };
}

/**
 * The issue as shown: its closing sentence only when there are last parameters beneath it.
 * A block's issue keeps the sentence apart, for the Parameters note; the block shows its own text.
 */
function settled({
  issue,
  parametersShown,
}: {
  issue: ConnectorParametersIssue;
  parametersShown: boolean;
}): ConnectorParametersIssue {
  const { whenShown, ...rest } = issue;
  if (!whenShown || !parametersShown) return rest;
  return issue.block ? issue : { ...rest, text: `${issue.text} ${whenShown}` };
}

/** Why a derive kept the schema before it, naming the block and line of a code error. */
export function issueOf(issue: ConnectorInputSchemaIssue): ConnectorParametersIssue {
  switch (issue.reason) {
    case "timed_out":
      return {
        text: "Reading the parameters from your code timed out.",
        whenShown: "The last ones read are shown.",
      };
    case "unavailable":
      return {
        text: "The parameters can't be read from your code right now.",
        whenShown: "The last ones read are shown.",
      };
    case "code_error": {
      const message = `${issue.message.replace(/\.$/, "")}.`;
      const whenShown = "Showing the last parameters read.";
      if (!issue.block) return { text: message, whenShown };
      const where = `${BLOCK_TITLE_BY_KIND[issue.block]}${issue.line ? `, line ${issue.line}` : ""}`;
      return {
        text: `${where}: ${message}`,
        whenShown,
        block: issue.block,
        blockText: `${issue.line ? `Line ${issue.line}: ` : ""}${message}`,
        ...(issue.line ? { line: issue.line } : {}),
      };
    }
  }
}

function storedDerived(savedConfig: unknown): ConnectorDerivedReading["derived"] {
  const stored = registeredInputSchemaOf(savedConfig);
  if (!stored.registered) return void 0;
  return { schema: stored.schema, usedBy: usedByOf(fieldOf(savedConfig, "inputSchemaUsedBy")) };
}

function storedIssueText(savedConfig: unknown): ConnectorParametersIssue | undefined {
  const parsed = connectorInputSchemaIssueSchema.safeParse(
    fieldOf(savedConfig, "inputSchemaIssue"),
  );
  return parsed.success ? issueOf(parsed.data) : void 0;
}

/** Each input's blocks, kept in run order whatever order they arrive in. */
function usedByOf(value: unknown): ConnectorInputUsedBy {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([name, blocks]) => [
      name,
      CONNECTOR_BLOCK_KINDS.filter((kind) => Array.isArray(blocks) && blocks.includes(kind)),
    ]),
  );
}

function fieldOf(config: unknown, key: string): unknown {
  return isRecord(config) ? config[key] : void 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
