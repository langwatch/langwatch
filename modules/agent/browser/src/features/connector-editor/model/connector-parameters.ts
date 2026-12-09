/**
 * What the connector editor's Parameters section shows (ADR-226): the inputs its blocks' typed code
 * declares, read only, or the parameters an older editor stored while the code declares none.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import {
  agentInputSchemaOf,
  agentRunParametersSchema,
  CONNECTOR_BLOCK_KINDS,
  connectorInputSchemaIssueSchema,
  inputSchemaDocumentSchema,
  readConnectorFixtureTypes,
  registeredInputSchemaOf,
  type ConnectorBlockKind,
  type ConnectorInputSchemaDerivation,
  type ConnectorInputSchemaIssue,
  type DeriveConnectorInputSchemaInput,
  type InputSchemaDocument,
} from "@langwatch/agent-contract";

import type { ConnectorForm } from "./connector-form.ts";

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
  block?: ConnectorBlockKind;
  line?: number;
};

export type ConnectorParametersView = {
  schema: InputSchemaDocument | undefined;
  usedBy: ConnectorInputUsedBy | undefined;
  /** "legacy": declared in the old editor, kept until the code declares typed parameters. */
  source: "code" | "legacy" | "none";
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

/** The derive request for the form's blocks; none while the call block has no code to read. */
export function deriveInputOf({
  projectId,
  form,
}: {
  projectId: string;
  form: Pick<ConnectorForm, "callCode" | "setupCode" | "teardownCode">;
}): DeriveConnectorInputSchemaInput | undefined {
  const call = blockOf(form.callCode);
  if (!call) return void 0;
  const setup = blockOf(form.setupCode);
  const teardown = blockOf(form.teardownCode);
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
 * The table to show: this session's derive, else the schema stored by the last save; while the
 * code declares nothing, the run parameters and fixture types an older editor stored.
 */
export function connectorParametersView({
  savedConfig,
  reading,
}: {
  savedConfig: unknown;
  reading: ConnectorDerivedReading;
}): ConnectorParametersView {
  const issue = reading.issue ?? (reading.derived ? void 0 : storedIssueText(savedConfig));
  const fromCode = reading.derived ?? storedDerived(savedConfig);
  if (fromCode?.schema && Object.keys(fromCode.schema.properties).length > 0) {
    return { schema: fromCode.schema, usedBy: fromCode.usedBy, source: "code", issue };
  }
  const legacy = legacySchemaOf(savedConfig);
  if (Object.keys(legacy.properties).length > 0) {
    return { schema: legacy, usedBy: void 0, source: "legacy", issue };
  }
  return { schema: void 0, usedBy: void 0, source: "none", issue };
}

/** Why a derive kept the schema before it, naming the block and line of a code error. */
export function issueOf(issue: ConnectorInputSchemaIssue): ConnectorParametersIssue {
  switch (issue.reason) {
    case "timed_out":
      return {
        text: "Reading the parameters from your code timed out. The last ones read are shown.",
      };
    case "unavailable":
      return {
        text: "The parameters can't be read from your code right now. The last ones read are shown.",
      };
    case "code_error": {
      const message = `${issue.message.replace(/\.$/, "")}. Showing the last parameters read.`;
      if (!issue.block) return { text: message };
      const where = `${BLOCK_TITLE_BY_KIND[issue.block]}${issue.line ? `, line ${issue.line}` : ""}`;
      return {
        text: `${where}: ${message}`,
        block: issue.block,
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

function legacySchemaOf(savedConfig: unknown): InputSchemaDocument {
  const runParameters = agentRunParametersSchema.safeParse(fieldOf(savedConfig, "runParameters"));
  return agentInputSchemaOf({
    parameters: runParameters.success ? runParameters.data : [],
    fixtureTypes: readConnectorFixtureTypes(savedConfig),
  });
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
