import {
  type CompiledAttributeMatcher,
  compileAttributePattern,
  compileAttributePatterns,
  CONTENT_CATEGORIES,
  CONTENT_KEY_CATALOG,
  type ContentCategory,
  matchesAnyAttributePattern,
} from "@langwatch/data-privacy-contract";
import type { Protections } from "@langwatch/trace-contract";

/** One pattern whose values are hidden, and who may still read them. */
export interface HiddenAttributeRule {
  pattern: string;
  visibleTo: string;
  /** Hide only a value that can hold words: a flag or a number under the key stays. */
  textOnly?: boolean;
  /** Keys under a record the pattern matches that still name the tool call, by full path. */
  identityKeys?: readonly string[];
}

type HiddenMatcher = HiddenAttributeRule & CompiledAttributeMatcher;

/** Which leaf keys stay visible on a record that hides every other one. */
interface VisibleKeys {
  isVisible: (path: string) => boolean;
  visibleTo: string;
}

type RedactionResult = { value: Record<string, unknown>; changed: boolean };

/** Replaces what one viewer may not read in a span's, trace's or event's attributes. */
export type AttributeRedactor = <T extends Record<string, unknown> | null | undefined>(
  attributes: T,
) => T;

/** The text that stands in for a value hidden from the viewer, naming who can read it. */
export function redactedPlaceholder(visibleTo: string): string {
  return `[REDACTED] (visible to ${visibleTo})`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  // Span params are unflattened into bare records, which may carry a null
  // prototype; class instances (Date, Map, ...) stay leaves.
  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

/** Whether a value can hold words: a flag cannot, and a record's own keys are tested instead. */
function holdsText(value: unknown): boolean {
  if (typeof value === "string") return !/^\s*(true|false)\s*$/i.test(value);

  return Array.isArray(value);
}

/** What replaces a value a rule hides: a placeholder, or a record keeping the call's identity. */
function redactMatched({
  matchers,
  rule,
  value,
  path,
}: {
  matchers: readonly HiddenMatcher[];
  rule: HiddenMatcher;
  value: unknown;
  path: string;
}): unknown {
  const placeholder = redactedPlaceholder(rule.visibleTo);
  const identityKeys = rule.identityKeys ?? [];
  if (!isPlainObject(value)) return placeholder;
  const hasIdentity = Object.keys(value).some((key) => identityKeys.includes(`${path}.${key}`));
  if (!hasIdentity) return placeholder;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const itemPath = `${path}.${key}`;
      const hiddenBy = matchers.find((matcher) => matcher.regex.test(itemPath));
      if (hiddenBy) return [key, redactedPlaceholder(hiddenBy.visibleTo)];
      const isIdentity = identityKeys.includes(itemPath) && typeof item !== "object";

      return [key, isIdentity || item == null ? item : placeholder];
    }),
  );
}

function redactNode({
  matchers,
  onlyVisible,
  node,
  prefix,
}: {
  matchers: readonly HiddenMatcher[];
  onlyVisible: VisibleKeys | undefined;
  node: Record<string, unknown>;
  prefix: string;
}): RedactionResult {
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const hiddenBy = matchers.find(
      (matcher) => matcher.regex.test(path) && (!matcher.textOnly || holdsText(value)),
    );
    if (hiddenBy) {
      next[key] = redactMatched({ matchers, rule: hiddenBy, value, path });
      changed = true;
      continue;
    }

    if (isPlainObject(value)) {
      const child = redactNode({ matchers, onlyVisible, node: value, prefix: path });
      next[key] = child.value;
      changed = changed || child.changed;
      continue;
    }

    if (onlyVisible && value != null && !onlyVisible.isVisible(path)) {
      next[key] = redactedPlaceholder(onlyVisible.visibleTo);
      changed = true;
      continue;
    }

    next[key] = value;
  }

  return changed ? { value: next, changed } : { value: node, changed };
}

/**
 * Read-time redaction of restricted custom attributes: a value whose dotted path matches a hidden
 * pattern becomes a placeholder naming who can see it. Arrays are leaves, input is never mutated,
 * the original reference returns when nothing matches. `onlyVisible` hides every other leaf too.
 */
export function createAttributeRedactor({
  hidden,
  onlyVisible,
}: {
  hidden: readonly HiddenAttributeRule[] | undefined;
  onlyVisible?: VisibleKeys | undefined;
}): AttributeRedactor {
  const matchers: HiddenMatcher[] = (hidden ?? []).map((rule) => ({
    ...rule,
    regex: compileAttributePattern(rule.pattern),
  }));

  return <T extends Record<string, unknown> | null | undefined>(value: T): T => {
    if (!value || (matchers.length === 0 && !onlyVisible)) {
      return value;
    }

    const result = redactNode({ matchers, onlyVisible, node: value, prefix: "" });

    return (result.changed ? result.value : value) as T;
  };
}

/** The part of a viewer's protections that says which content categories they may read. */
export type CategoryProtections = Pick<
  Protections,
  | "canSeeCapturedInput"
  | "canSeeCapturedOutput"
  | "capturedInputVisibleTo"
  | "capturedOutputVisibleTo"
  | "contentCategories"
>;

/** Whether the viewer may read a category, and the audience label when a rule restricts it. */
function categoryVisibility(
  protections: CategoryProtections,
): Record<ContentCategory, { canSee: boolean; visibleTo: string | null | undefined }> {
  const categories = protections.contentCategories;

  return {
    input: {
      canSee: categories?.input.canSee ?? protections.canSeeCapturedInput === true,
      visibleTo: categories?.input.restrictVisibleTo ?? protections.capturedInputVisibleTo,
    },
    output: {
      canSee: categories?.output.canSee ?? protections.canSeeCapturedOutput === true,
      visibleTo: categories?.output.restrictVisibleTo ?? protections.capturedOutputVisibleTo,
    },
    system: {
      canSee: categories?.system.canSee ?? true,
      visibleTo: categories?.system.restrictVisibleTo,
    },
    tools: {
      canSee: categories?.tools.canSee ?? true,
      visibleTo: categories?.tools.restrictVisibleTo,
    },
  };
}

/**
 * Hidden-attribute rules for the keys carrying each content category the viewer cannot see, so
 * their values are replaced whole by the audience placeholder. Shared by the span protections and
 * the v2 read mappers, so one attribute never carries two different audience labels.
 */
export function hiddenContentCategoryRules({
  protections,
  contentKeyCatalog,
}: {
  protections: CategoryProtections;
  contentKeyCatalog: Readonly<Record<ContentCategory, readonly string[]>>;
}): HiddenAttributeRule[] {
  return CONTENT_CATEGORIES.flatMap((category) => {
    const audience = hiddenCategoryAudience({ protections, category });
    if (!audience.hidden) return [];
    const { visibleTo } = audience;
    if (category !== "tools") {
      return contentKeyCatalog[category].map((pattern) => ({ pattern, visibleTo }));
    }

    return [...contentKeyCatalog.tools, ...TOOL_DEFINITION_KEYS].map((pattern) => ({
      pattern,
      visibleTo,
      identityKeys: TOOL_CALL_IDENTITY_KEYS,
    }));
  });
}

/** Vercel's call record is hidden as one key, but its name and id are as public as any tool's. */
const TOOL_CALL_IDENTITY_KEYS: readonly string[] = ["ai.toolCall.name", "ai.toolCall.id"];

/** One tool's definition on its own span; a request's list of tools is hidden by its shape. */
const TOOL_DEFINITION_KEYS: readonly string[] = ["gen_ai.tool.description", "tool.description"];

/**
 * All that stays readable on a tool-call span: what it is, whose it is, how long it took, how it
 * ended and what it cost. An allowlist, since a tool's own keys are open-ended and any of them
 * can hold an argument or a result; the drawer, transcript and log join need no other key.
 */
const TOOL_SPAN_VISIBLE_KEYS: readonly string[] = [
  // Identity, name and type
  "langwatch.span.type",
  "langwatch.type",
  "span.type",
  "span.kind",
  "otel.span.kind",
  "incomingSpan.kind",
  "openinference.span.kind",
  "traceloop.span.kind",
  "traceloop.entity.name",
  "traceloop.workflow.name",
  "mastra.span.type",
  "operation.name",
  "ai.operationId",
  "gen_ai.operation.name",
  "gen_ai.tool.name",
  "gen_ai.tool.type",
  "gen_ai.tool.call.id",
  "ai.toolCall.id",
  "ai.toolCall.name",
  "tool.name",
  "tool.id",
  "tool_name",
  "toolName",
  "tool_use_id",
  "toolUseId",
  "tool_call_id",
  "toolCallId",
  "call_id",
  "mcp_server.name",
  "mcp_tool.name",
  "mcp.method.name",
  "skill.name",
  "skill_name",
  "rpc.method",
  "rpc.service",
  "a2a.method",
  "a2a.context.id",
  "a2a.task.id",
  "a2a.task.state",
  "a2a.agent.name",
  "a2a.agent.card.name",
  "a2a.agent_card.name",
  // Who and which run
  "agent_id",
  "parent_agent_id",
  "gen_ai.agent.id",
  "gen_ai.agent.name",
  "gen_ai.conversation.id",
  "session.id",
  "thread.id",
  "user.id",
  "langwatch.session.id",
  "langwatch.thread.id",
  "langwatch.thread_id",
  "langwatch.user.id",
  "langwatch.user_id",
  "langwatch.customer.id",
  "langwatch.customer_id",
  "langwatch.labels",
  "langwatch.tags",
  "langwatch.langgraph.langgraph_node",
  "langwatch.langgraph.langgraph_step",
  "langwatch.langgraph.thread_id",
  "langwatch.origin",
  "langwatch.origin.*",
  "langwatch.ingestion_source.*",
  // Model, timing, status, tokens and cost
  "model",
  "ai.model.id",
  "ai.model.provider",
  "gen_ai.system",
  "gen_ai.provider.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.response.id",
  "gen_ai.usage.*",
  "ai.usage.*",
  "llm.token_count.*",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_creation_tokens",
  "result_tokens",
  "total_tokens",
  "duration_ms",
  "success",
  "decision",
  "request_id",
  "query_source",
  "error.type",
  "exception.type",
  "otel.status_code",
  "http.status_code",
  "http.response.status_code",
  "copilot_studio.tool_call_unfinished",
  "langwatch.span.cost",
  "langwatch.cost.*",
  "langwatch.metrics",
  "langwatch.metrics.*",
  "langwatch.model.*",
  "langwatch.timestamps",
  "langwatch.timestamps.*",
  "langwatch.tokens.*",
  // Service, resource, SDK and LangWatch's own markers
  "service.*",
  "telemetry.sdk.*",
  "langwatch.sdk.*",
  "otel.scope.*",
  "otel.library.*",
  "deployment.environment",
  "deployment.environment.name",
  "project.repo",
  "terminal.type",
  "langwatch.privacy.*",
  "langwatch.truncated_attributes",
  "langwatch.reserved.causality_depth",
  "langwatch.reserved.pii_redaction_status",
  "langwatch.reserved.skip_token_accumulation",
  "langwatch.reserved.value_types",
];

/** A test for a list of patterns, with the exact ones looked up instead of matched in turn. */
function patternTest(patterns: readonly string[]): (path: string) => boolean {
  const exact = new Set(patterns.filter((pattern) => !pattern.includes("*")));
  const matchers = compileAttributePatterns(patterns.filter((pattern) => pattern.includes("*")));

  return (path) => exact.has(path) || matchesAnyAttributePattern(path, matchers);
}

/** Whether a key stays readable on a tool-call span; compiled once, as every leaf asks. */
export const isToolSpanVisibleKey: (path: string) => boolean = patternTest(TOOL_SPAN_VISIBLE_KEYS);

/**
 * Attributes, on their own or as the parent of others, that tie a whole span to one tool call:
 * the call's id, or the keys its input or output is read from. The span detail and the light
 * summary row both ask these, so the two reads agree on which spans are tool calls.
 */
export const TOOL_CALL_SPAN_KEYS: readonly string[] = [
  ...CONTENT_KEY_CATALOG.tools,
  "gen_ai.tool.call.id",
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
];

/**
 * Keys instrumentations write a tool's arguments, result or error under with nothing in the key
 * naming a tool. A span read hides them by the span; a facet knows no span, so it asks here.
 */
export const TOOL_SPAN_CONTENT_KEYS: readonly string[] = [
  "full_command",
  "bash_command",
  "command",
  "file_path",
  "arguments",
  "args",
  "parameters",
  "result",
  "stdout",
  "stderr",
  "diff",
  "content",
  "error",
  "model_request_parameters",
];

/**
 * Generic event keys: the same key carries a tool's result on a tool event and a person's message
 * on another, and an evaluation event's text can quote either.
 */
export const EVENT_CONTENT_KEYS: readonly string[] = [
  ...TOOL_SPAN_CONTENT_KEYS,
  "body",
  "message",
  "text",
  "gen_ai.event.content",
  "gen_ai.evaluation.explanation",
  "json_encoded_event",
];

/** A span's recorded error text: on a tool call it can repeat the call's arguments or result. */
const TOOL_ERROR_KEYS: readonly string[] = [
  "exception.message",
  "exception.stacktrace",
  "error.message",
  "span.error.message",
  "status.message",
  "otel.status_description",
];

/** Rules hiding error text that may be a tool's; a bare `error` can also be only a flag. */
export function toolErrorRules(visibleTo: string): HiddenAttributeRule[] {
  return [
    ...TOOL_ERROR_KEYS.map((pattern) => ({ pattern, visibleTo })),
    { pattern: "error", visibleTo, textOnly: true },
  ];
}

/**
 * Whether a category is hidden from this viewer and, if so, who may read it for the placeholder.
 * No restrict label means the content is hidden by membership (or a fail-closed policy read),
 * not by an audience rule.
 */
export function hiddenCategoryAudience({
  protections,
  category,
}: {
  protections: CategoryProtections;
  category: ContentCategory;
}): { hidden: false } | { hidden: true; visibleTo: string } {
  const visibility = categoryVisibility(protections)[category];
  if (visibility.canSee) {
    return { hidden: false };
  }

  return { hidden: true, visibleTo: visibility.visibleTo ?? "members of this project" };
}
