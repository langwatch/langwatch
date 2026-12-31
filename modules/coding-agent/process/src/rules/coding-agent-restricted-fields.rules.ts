/**
 * Which attribute each session, event and list field is copied from, and the row without those a
 * data-privacy rule restricts from the reader. Counts, times and costs are not copies of one.
 * @see modules/coding-agent/specs/coding-agent-restricted-attributes.feature
 */
import {
  DataPrivacyRulesUnavailableError,
  TraceAttributeValuesWithheldError,
} from "@langwatch/trace-contract";

/** Whether an attribute, or a record it is nested in, is restricted from the reader. */
export type IsAttributeRestricted = (attribute: string) => boolean;

const CONVERSATION = ["gen_ai.conversation.id", "session.id"];
const TITLE = [
  "langwatch.session.title",
  "langwatch.session.title_fallback",
  "langwatch.session.name",
];
const REPOSITORY = ["project.repo", "vcs.repository.host", "vcs.repository.owner"];
const REPOSITORY_NAME = ["project.repo", "vcs.repository.name"];
const BRANCH = ["vcs.ref.head.name"];
/** What finds the pull request a session worked on. */
const PULL_REQUEST = [...REPOSITORY, ...REPOSITORY_NAME, ...BRANCH];
const MODEL = ["metadata.model", "model"];
const TOOL = ["tool.name", "tool_name", "gen_ai.tool.name"];
/** An MCP call also names its server and its tool in the name of the tool. */
const MCP_SERVER = [
  "mcp_server.name",
  "mcp_server",
  "mcp_server_name",
  "server_name",
  "plugin.name",
];
const AGENT_TYPE = ["agent_type", "subagent_type", "query_source"];

const FIELD_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  sessionId: CONVERSATION,
  parentSessionId: [...CONVERSATION, "parent_session_id"],
  userId: ["langwatch.user_id", "user.id", "enduser.id", "user.account_uuid", "user.account_id"],
  agentVersion: ["app.version", "service.version"],
  finalRequestId: ["request_id"],
  requestId: ["request_id"],
  promptId: ["prompt.id"],
  terminalType: ["terminal.type"],
  entrypoint: ["app.entrypoint"],
  repositoryHost: ["project.repo", "vcs.repository.host"],
  repositoryOwner: ["project.repo", "vcs.repository.owner"],
  repositoryName: REPOSITORY_NAME,
  branch: BRANCH,
  gitBranch: BRANCH,
  gitBranches: BRANCH,
  gitWorktree: ["vcs.worktree.name"],
  pullRequests: PULL_REQUEST,
  title: TITLE,
  titleSource: TITLE,
  steps: TOOL,
  toolName: TOOL,
  toolCounts: TOOL,
  toolDurationMs: TOOL,
  // A file tool that sends no `file_path` names the file in its call arguments.
  filesTouched: ["file_path", "gen_ai.tool.call.arguments.path"],
  skills: ["skill.name", "skill_name"],
  agentType: AGENT_TYPE,
  subAgentTypes: AGENT_TYPE,
  subAgentIds: ["agent_id"],
  slashCommands: ["command_name"],
  model: MODEL,
  models: MODEL,
  isFork: ["is_fork"],
  mcpServers: [...TOOL, ...MCP_SERVER],
  mcpTools: [...TOOL, "mcp_tool.name"],
  compactionTrigger: ["trigger"],
  compactionTriggers: ["trigger"],
  errorType: ["error.type", "exception.type", "error_type"],
  errorTypes: ["error.type", "exception.type", "error_type"],
  refusalCategories: ["category"],
  permissionMode: ["to_mode"],
  languagesEdited: ["language"],
  language: ["language"],
  type: ["type"],
  stopReason: ["stop_reason"],
  truncated: ["stop_reason"],
  querySource: ["query_source"],
  speed: ["speed"],
  precomputeReuse: ["precompute_reuse"],
  statusCode: ["status_code"],
  success: ["success"],
  decision: ["decision"],
  decisionSource: ["decision_source"],
};

/** Whether a row's field is a copy of an attribute restricted from the reader. */
export function isFieldRestricted({
  field,
  isRestricted,
}: {
  field: string;
  isRestricted: IsAttributeRestricted;
}): boolean {
  return (FIELD_ATTRIBUTES[field] ?? []).some(isRestricted);
}

/** What the field reads as when nothing reported it; a count or an absent value stays as it is. */
function emptyOf(value: unknown): unknown {
  if (typeof value === "string") return "";
  if (typeof value === "boolean") return false;
  if (Array.isArray(value)) return [];
  return isRecord(value) ? {} : value;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A row with every restricted field empty, in the records it lists too. */
export function withoutRestrictedFields<T extends object>({
  row,
  isRestricted,
}: {
  row: T;
  isRestricted: IsAttributeRestricted;
}): T {
  const fields = Object.entries(row).map(([field, value]: [string, unknown]) => {
    if (isFieldRestricted({ field, isRestricted })) return [field, emptyOf(value)];
    if (!Array.isArray(value)) return [field, value];
    const items = value.map((item: unknown) =>
      isRecord(item) ? withoutRestrictedFields({ row: item, isRestricted }) : item,
    );
    return [field, items];
  });
  return Object.fromEntries(fields) as T;
}

/** Usage rows and a per-model split without the models restricted in their own projects. */
export function withoutRestrictedModels<
  Row extends { projectId: string; models: string[] },
  Split,
>({
  rows,
  modelBreakdown,
  hidesModels,
}: {
  rows: Row[];
  modelBreakdown: Split[];
  hidesModels: (projectId: string) => boolean;
}): { rows: Row[]; modelBreakdown: Split[] } {
  return {
    rows: rows.map((row) => (hidesModels(row.projectId) ? { ...row, models: [] } : row)),
    modelBreakdown: rows.some(({ projectId }) => hidesModels(projectId)) ? [] : modelBreakdown,
  };
}

/**
 * Refuses a list keyed by session, or a read of one named session, when a rule hides its id. While
 * the rules cannot be read, the refusal says so and may be retried.
 */
export function refuseRestrictedSessions({
  isRestricted,
  hasUnreadRules,
}: {
  isRestricted: IsAttributeRestricted;
  hasUnreadRules: boolean;
}): void {
  if (!isFieldRestricted({ field: "sessionId", isRestricted })) return;
  if (hasUnreadRules) throw new DataPrivacyRulesUnavailableError();
  throw new TraceAttributeValuesWithheldError("conversation");
}
