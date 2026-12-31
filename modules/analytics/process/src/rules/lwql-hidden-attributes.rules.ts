/**
 * LangWatchQL analytics SQL: withholding the custom attributes a data-privacy rule restricts from
 * the caller. A string map loses the matching entries; a column holding a whole attribute record,
 * or a copy of one attribute, is withheld like captured content.
 * @see specs/lwql/restricted-attributes.feature
 */
import { compileAttributePattern } from "@langwatch/data-privacy-contract";
import { traceAttributeSources } from "@langwatch/trace-contract";

import type {
  LangWatchQLViewColumn,
  LangWatchQLViewDefinition,
} from "../services/langwatch-ql-catalog-shapes.service.ts";
import type { SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { clickHouseLiteral } from "./langwatch-ql-sql-literal.rules.ts";
import { regexLiteral } from "./lwql-content-gating.rules.ts";
import { collectNodes } from "./lwql-dedup-floor.rules.ts";

/** What a refusal names as missing for a column withheld by an attribute rule. */
export const ATTRIBUTE_GATE = "attributes";

/** Every string map the views publish holds attributes by key. */
const ATTRIBUTE_MAP_TYPE = "Map(String, String)";

/** Columns holding attributes in one text, which cannot lose a single key: withheld whole. */
const ATTRIBUTE_RECORD_COLUMNS: ReadonlySet<string> = new Set([
  "AttributesJson",
  "AttributesFlatJson",
  "ResourceAttributesJson",
  "ResourceAttributesFlatJson",
  "ScopeAttributesJson",
  "PointAttributesJson",
  // The names of a record's attributes: a key can say as much as its value.
  "AttributeKeys",
  "ResourceAttributeKeys",
  "ScopeAttributeKeys",
  "PointAttributeKeys",
  // A whole log record, a stored event, a queued message, a correction to a trace, and an
  // evaluator's inputs.
  "CanonicalPayload",
  "EventPayload",
  "Payload",
  // The metadata a gateway request carried, and a security event as it was sent.
  "Metadata",
  "RawOcsfJson",
  "Patch",
  "CapturedInputs",
]);

/** Whose conversation or session a row is. */
const CONVERSATION = ["gen_ai.conversation.id", "session.id"];
const USER = ["langwatch.user_id", "user.id", "enduser.id"];
const MODEL = ["metadata.model", "model"];
const PROMPT = ["langwatch.prompt.id", "langwatch.prompt.handle", "langwatch.prompt.selected.id"];
const TOOL = ["tool.name", "tool_name", "gen_ai.tool.name"];
const ERROR = ["error.type", "exception.type", "error_type"];
const TITLE = [
  "langwatch.session.title",
  "langwatch.session.title_fallback",
  "langwatch.session.name",
];
const REPOSITORY = ["project.repo"];
const BRANCH = ["vcs.ref.head.name"];

/**
 * Columns copied out of an attribute at write time, and the attribute each is copied from. The
 * names an attribute is itself filled from are the trace contract's: `traceAttributeSources`.
 */
const COPIED_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  UserId: [...USER, "user.account_uuid", "user.account_id"],
  EndUserId: USER,
  ActorUserId: [...USER, "user.email"],
  ActorEmail: ["user.email"],
  ActorEnduserId: ["enduser.id"],
  CustomerId: ["langwatch.customer_id"],
  ConversationId: CONVERSATION,
  ThreadId: CONVERSATION,
  SessionId: CONVERSATION,
  ProviderConversationId: CONVERSATION,
  ParentSessionId: ["parent_session_id", ...CONVERSATION],
  IsFork: ["is_fork"],
  Labels: ["langwatch.labels", "metadata.labels"],
  ServiceName: ["service.name"],
  Origin: ["langwatch.origin"],
  Source: ["langwatch.origin"],
  TraceSource: ["langwatch.origin"],
  Model: MODEL,
  Models: MODEL,
  UnpricedModels: MODEL,
  TargetName: MODEL,
  SpanType: ["langwatch.span.type"],
  ErrorType: ERROR,
  ErrorTypes: ERROR,
  SelectedPromptId: PROMPT,
  LastUsedPromptId: PROMPT,
  LastUsedPromptVersionId: [...PROMPT, "langwatch.prompt.version.id"],
  LastUsedPromptVersionNumber: [...PROMPT, "langwatch.prompt.version.number"],
  PromptId: ["prompt.id"],
  ProviderPromptId: ["prompt.id"],
  EventName: ["event.name"],
  ProviderEventKind: ["event.name"],
  ActionName: TOOL,
  ToolName: TOOL,
  ToolCounts: TOOL,
  ToolDurationMs: TOOL,
  ToolUseId: ["tool_use_id", "gen_ai.tool.call.id"],
  McpServers: ["mcp_server.name", "mcp_server", "mcp_server_name", "server_name", "plugin.name"],
  McpTools: ["mcp_tool.name"],
  Skills: ["skill.name", "skill_name"],
  SlashCommands: ["command_name"],
  FilesTouched: ["file_path"],
  LanguagesEdited: ["language"],
  RefusalCategories: ["category"],
  PermissionMode: ["to_mode"],
  Title: TITLE,
  TitleSource: TITLE,
  AgentVersion: ["app.version", "service.version"],
  TerminalType: ["terminal.type"],
  Entrypoint: ["app.entrypoint"],
  QuerySource: ["query_source"],
  RequestId: ["request_id"],
  FinalRequestId: ["request_id"],
  StopReason: ["stop_reason"],
  Decision: ["decision"],
  DecisionSource: ["decision_source"],
  AgentType: ["agent_type", "subagent_type", "query_source"],
  SubAgentTypes: ["agent_type", "subagent_type", "query_source"],
  CompactionTrigger: ["trigger"],
  CompactionTriggers: ["trigger"],
  PrecomputeReuse: ["precompute_reuse"],
  Speed: ["speed"],
  StatusCode: ["status_code"],
  Success: ["success"],
  ProviderEventSequence: ["event.sequence"],
  EventSequence: ["event.sequence"],
  AccountId: ["langwatch.account.id", "user.account_uuid", "user.account_id"],
  AccountName: ["langwatch.account.name"],
  AccountSource: ["langwatch.account.source"],
  AccountUsageWindow: ["langwatch.account.usage.window"],
  AccountUsagePercent: ["langwatch.account.usage.percent"],
  AccountUsageResetsAt: ["langwatch.account.usage.resets_at"],
  AccountUsageReadAt: ["langwatch.account.usage.read_at"],
  AccountLimitedUntil: ["langwatch.account.limited_until"],
  RepositoryHost: [...REPOSITORY, "vcs.repository.host"],
  RepositoryOwner: [...REPOSITORY, "vcs.repository.owner"],
  RepositoryName: [...REPOSITORY, "vcs.repository.name"],
  GitBranch: BRANCH,
  GitBranches: BRANCH,
  Branch: BRANCH,
  GitWorktree: ["vcs.worktree.name"],
  MetadataOutputAction: ["metadata.output_action"],
  MetadataOutcome: ["metadata.outcome"],
  MetadataSentToReview: ["metadata.sent_to_review"],
  MetadataDocumentType: ["metadata.document_type"],
  MetadataFlow: ["metadata.flow"],
  MetadataLanguage: ["metadata.language"],
  MetadataSegment: ["metadata.segment"],
  MetadataTeam: ["metadata.team"],
  MetadataTopic: ["metadata.topic"],
  MetadataOutcomeReason: ["metadata.outcome_reason"],
  MetadataPromptVersion: ["metadata.prompt_version"],
  MetadataEnvironment: ["metadata.environment", "metadata.env"],
  AppVersion: ["service.version", "metadata.version", "metadata.app_version"],
  DeploymentEnvironment: ["deployment.environment", "deployment.environment.name"],
};

/** The string maps whose keys are written without the record that holds them. */
const BARE_KEY_MAPS: Readonly<Record<string, string>> = { MetadataMap: "metadata." };

/** Whether a pattern hides `key`: it matches the key, or a record the key is nested in. */
export function isAttributeHidden({
  key,
  hiddenAttributes,
}: {
  key: string;
  hiddenAttributes: readonly string[];
}): boolean {
  const parts = key.split(".");
  const paths = parts.map((_, index) => parts.slice(0, index + 1).join("."));
  return hiddenAttributes
    .map(compileAttributePattern)
    .some((regex) => paths.some((path) => regex.test(path)));
}

/** Whether a caller with these hidden attributes may not name the column at all. */
export function isAttributeColumnWithheld({
  column,
  hiddenAttributes,
}: {
  column: LangWatchQLViewColumn;
  hiddenAttributes: readonly string[];
}): boolean {
  if (hiddenAttributes.length === 0) return false;
  if (ATTRIBUTE_RECORD_COLUMNS.has(column.name)) return true;
  return isAttributeOrSourceHidden({
    attributes: COPIED_ATTRIBUTES[column.name] ?? [],
    hiddenAttributes,
  });
}

/** Whether a pattern hides one of the attributes, or an attribute one of them is filled from. */
export function isAttributeOrSourceHidden({
  attributes,
  hiddenAttributes,
}: {
  attributes: readonly string[];
  hiddenAttributes: readonly string[];
}): boolean {
  return attributes
    .flatMap((attribute) => [attribute, ...traceAttributeSources({ attribute })])
    .some((key) => isAttributeHidden({ key, hiddenAttributes }));
}

/** The keys the patterns match, and every key nested under one, as one RE2 pattern. */
function hiddenKeyPattern(hiddenAttributes: readonly string[]): string {
  const sources = hiddenAttributes.map((pattern) =>
    pattern.split("*").map(regexLiteral).join(".*"),
  );
  return `^(?:${sources.join("|")})(?:\\.|$)`;
}

/** One string of a JSON text, with the colon that makes it a key. */
const JSON_STRING = String.raw`"(?:[^"\\]|\\.)*"(?:\s*:)?`;

/** What one pattern looks for inside the JSON object an attribute holds. */
type NestedRule = Readonly<{ isWildcard: boolean; head: string; keyPattern: string }>;

/**
 * The trace view reads a JSON object an attribute holds as nested attributes, so a pattern reaches
 * its keys too. Depth is not followed: a key of the pattern's last name anywhere in the object
 * counts, and so does a key written with an escape. The value is then withheld whole.
 */
function nestedRules(hiddenAttributes: readonly string[]): NestedRule[] {
  return hiddenAttributes.flatMap((pattern) => {
    const parts = pattern.split("*");
    const isWildcard = parts.length > 1;
    if (!isWildcard && !pattern.includes(".")) return [];
    const literal = parts.findLast((part) => part !== "") ?? "";
    const lastKey = literal.split(".").at(-1) ?? "";
    const isWholeStart = literal.includes(".") || !isWildcard;
    const before = isWholeStart && lastKey !== "" ? String.raw`(?:[^"]*\.)?` : `[^"]*`;
    const after = pattern.endsWith("*") ? `[^"]*` : String.raw`(?:\.[^"]*)?`;
    const plain = `${before}${regexLiteral(lastKey)}${after}`;
    return [
      {
        isWildcard,
        head: parts[0] ?? "",
        keyPattern: String.raw`^"(?:[^"\\]*\\.*|${plain}")\s*:$`,
      },
    ];
  });
}

/** Whether a rule can match below `key`, as SQL over the key expression. */
function reachesSql({ rule, key }: { rule: NestedRule; key: string }): string {
  const head = clickHouseLiteral(rule.head);
  const under = `startsWith(${head}, concat(${key}, '.'))`;
  return rule.isWildcard ? `(${under} OR startsWith(concat(${key}, '.'), ${head}))` : under;
}

/** Whether `value`, held under `key`, is a JSON object a pattern reaches a key of. */
export function isNestedValueHidden({
  key,
  value,
  hiddenAttributes,
}: {
  key: string;
  value: string;
  hiddenAttributes: readonly string[];
}): boolean {
  if (!value.trimStart().startsWith("{")) return false;
  const path = `${key}.`;
  const strings = value.match(new RegExp(JSON_STRING, "g")) ?? [];
  return nestedRules(hiddenAttributes)
    .filter(
      ({ head, isWildcard }) => head.startsWith(path) || (isWildcard && path.startsWith(head)),
    )
    .some(({ keyPattern }) => strings.some((text) => new RegExp(keyPattern).test(text)));
}

/** A map column without the entries the patterns hide, as ClickHouse SQL. */
function filteredMapSql({
  column,
  hiddenAttributes,
}: {
  column: string;
  hiddenAttributes: readonly string[];
}): string {
  const record = BARE_KEY_MAPS[column];
  const keys = record === undefined ? ["k"] : ["k", `concat(${clickHouseLiteral(record)}, k)`];
  const hidden = clickHouseLiteral(hiddenKeyPattern(hiddenAttributes));
  const kept = keys.map((key) => `NOT match(${key}, ${hidden})`);
  const nested = nestedRules(hiddenAttributes).map((rule) => ({
    reaches: `(${keys.map((key) => reachesSql({ rule, key })).join(" OR ")})`,
    keyPattern: clickHouseLiteral(rule.keyPattern),
  }));
  if (nested.length > 0) {
    // Only an object a rule can reach into is read for its keys.
    const isRead = `match(v, '^\\\\s*\\\\{') AND (${nested.map(({ reaches }) => reaches).join(" OR ")})`;
    const strings = `extractAll(if(${isRead}, v, ''), ${clickHouseLiteral(JSON_STRING)})`;
    const matches = nested.map(
      ({ reaches, keyPattern }) => `(${reaches} AND match(s, ${keyPattern}))`,
    );
    kept.push(`NOT arrayExists(s -> ${matches.join(" OR ")}, ${strings})`);
  }
  return `mapFilter((k, v) -> ${kept.join(" AND ")}, ${column})`;
}

/** Every part of every column name the statement writes, lowercased. */
function writtenNameParts(statements: readonly SqlAstNode[]): ReadonlySet<string> {
  return new Set(
    collectNodes(statements, (node) => node.type === "Identifier").flatMap(({ name }) =>
      typeof name === "string" ? name.toLowerCase().split(".") : [],
    ),
  );
}

/**
 * Per view, the `REPLACE` that reads each attribute map the statement names without its hidden
 * entries. Empty for a view whose maps it never names: a caller with hidden attributes cannot use
 * a wildcard, so a map is read by name only, and any other statement is sent as written.
 */
export function attributeReplacements({
  statements,
  views,
  hiddenAttributes,
}: {
  statements: readonly SqlAstNode[];
  views: readonly LangWatchQLViewDefinition[];
  hiddenAttributes: readonly string[];
}): ReadonlyMap<LangWatchQLViewDefinition, string> {
  if (hiddenAttributes.length === 0) return new Map();
  const written = writtenNameParts(statements);
  return new Map(
    views.flatMap((view) => {
      const maps = view.columns.filter(
        ({ name, type }) => type === ATTRIBUTE_MAP_TYPE && written.has(name.toLowerCase()),
      );
      if (maps.length === 0) return [];
      const replaced = maps.map(
        ({ name }) => `${filteredMapSql({ column: name, hiddenAttributes })} AS ${name}`,
      );
      return [[view, ` REPLACE(${replaced.join(", ")})`] as const];
    }),
  );
}
