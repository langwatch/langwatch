import {
  type CompiledAttributeMatcher,
  compileAttributePattern,
  compileAttributePatterns,
  CONTENT_CATEGORIES,
  CONTENT_KEY_CATALOG,
  type ContentCategory,
  matchesAnyAttributePattern,
} from "@langwatch/data-privacy-contract";
import type { CategoryVisibility, Protections } from "@langwatch/trace-contract";

import { MAX_DEPTH } from "../features/read/rules/trace-tool-turn-shapes.rules.ts";

/** One pattern whose values are hidden, and who may still read them. */
export interface HiddenAttributeRule {
  pattern: string;
  visibleTo: string;
  /** Keys under a record the pattern matches that still name the tool call, by full path. */
  identityKeys?: readonly string[];
  /** The pattern is a content key: a dotted key under it (`gen_ai.prompt.0.content`) hides too. */
  coversChildKeys?: boolean;
}

type HiddenMatcher = HiddenAttributeRule & CompiledAttributeMatcher;

type RedactionResult = { value: Record<string, unknown>; changed: boolean };

/** Replaces what one viewer may not read in a span's, trace's or event's attributes. */
export type AttributeRedactor = <T extends Record<string, unknown> | null | undefined>(
  attributes: T,
) => T;

/** The text that stands in for a value hidden from the viewer, naming who can read it. */
export function redactedPlaceholder(visibleTo: string): string {
  return `[REDACTED] (visible to ${visibleTo})`;
}

/** A plain record; class instances (Date, Map, ...) are values. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  // Span params are unflattened into bare records, which may carry a null
  // prototype; class instances (Date, Map, ...) stay leaves.
  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

/** The keys holding a list of messages, as a pattern: dotted child keys start with the index. */
const MESSAGE_LIST_KEYS = [
  "gen_ai.prompt",
  "gen_ai.completion",
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.response.choices",
  "ai.prompt.messages",
  "llm.input_messages",
  "llm.output_messages",
]
  .map((key) => key.replaceAll(".", String.raw`\.`))
  .join("|");

/**
 * The dotted keys under a content key that say how a call went and hold none of its text. Each is
 * spelt out whole: the same name deeper down (`ai.response.object.role`) is the model's own words.
 */
const READABLE_CHILD_KEY = new RegExp(
  [
    `^(?:${MESSAGE_LIST_KEYS})${String.raw`\.\d+\.(?:message\.)?(?:role|finish_reason)$`}`,
    String.raw`^gen_ai\.prompt\.(?:id|name|version)$`,
    String.raw`^(?:input|output)\.mime_type$`,
    String.raw`^ai\.response\.(?:id|model|timestamp|status|stop_reason|embeddings_count)$`,
    String.raw`^ai\.response\.(?:finishReason|finish_reasons?(?:\.\d+)?)$`,
    String.raw`^ai\.response\.(?:msToFirstChunk|msToFinish|time_to_first_chunk)$`,
    String.raw`^ai\.response\.avg(?:Completion|Output)TokensPerSecond$`,
  ].join("|"),
);

/** Whether a dotted key under a content key stays readable while that content is hidden. */
function isReadableChildKey(path: string): boolean {
  return READABLE_CHILD_KEY.test(path) || isKnownSafeKey(path);
}

function hidesPath({ matcher, path }: { matcher: HiddenMatcher; path: string }): boolean {
  if (matcher.regex.test(path)) return true;

  return (
    matcher.coversChildKeys === true &&
    path.startsWith(`${matcher.pattern}.`) &&
    !isReadableChildKey(path)
  );
}

/** A list of outcomes the output category hides with the text, though it quotes none of it. */
const OUTCOME_KEY = "gen_ai.response.finish_reasons";

/**
 * The text a record holds under one category's content keys, each value beside its own key, to look
 * for copies of it elsewhere. Keys that stay readable are left out: a model's name is no copy.
 */
export function findContentUnderKeys({
  attributes,
  category,
}: {
  attributes: Record<string, unknown>;
  category: ContentCategory;
}): Record<string, unknown>[] {
  const keys = CONTENT_KEY_CATALOG[category].filter((key) => key !== OUTCOME_KEY);
  const isContent = (path: string): boolean =>
    keys.some((key) => path === key || path.startsWith(`${key}.`)) && !isReadableChildKey(path);
  const under = ({ node, path }: { node: object; path: string[] }): Record<string, unknown>[] =>
    Object.entries(node).flatMap(([key, value]: [string, unknown]) => {
      const place = [...path, key];
      // Past the limit a record is taken whole: its path already says whether it is content.
      if (isPlainObject(value) && place.length <= MAX_DEPTH)
        return under({ node: value, path: place });

      return isContent(place.join(".")) ? [{ [key]: value }] : [];
    });

  return under({ node: attributes, path: [] });
}

/** What replaces a value a rule hides: a placeholder, or a record keeping the call's identity. */
function redactMatched({
  marker,
  matchers,
  rule,
  value,
  path,
}: {
  marker?: string;
  matchers: readonly HiddenMatcher[];
  rule: HiddenMatcher;
  value: unknown;
  path: string;
}): unknown {
  const placeholder = marker ?? redactedPlaceholder(rule.visibleTo);
  const identityKeys = rule.identityKeys ?? [];
  if (!isPlainObject(value)) return placeholder;
  const hasIdentity = Object.keys(value).some((key) => identityKeys.includes(`${path}.${key}`));
  if (!hasIdentity) return placeholder;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const itemPath = `${path}.${key}`;
      const hiddenBy = matchers.find((matcher) => hidesPath({ matcher, path: itemPath }));
      if (hiddenBy) return [key, marker ?? redactedPlaceholder(hiddenBy.visibleTo)];
      const isIdentity = identityKeys.includes(itemPath) && typeof item !== "object";

      return [key, isIdentity || item == null ? item : placeholder];
    }),
  );
}

function redactNode({
  marker,
  matchers,
  node,
  prefix,
  depth,
}: {
  marker?: string;
  matchers: readonly HiddenMatcher[];
  node: Record<string, unknown>;
  prefix: string;
  depth: number;
}): RedactionResult {
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const hiddenBy = matchers.find((matcher) => hidesPath({ matcher, path }));
    if (hiddenBy) {
      next[key] = redactMatched({ marker, matchers, rule: hiddenBy, value, path });
      changed = true;
      continue;
    }

    if (isPlainObject(value) && depth >= MAX_DEPTH) {
      next[key] = marker ?? "[REDACTED]";
      changed = true;
      continue;
    }

    if (isPlainObject(value)) {
      const child = redactNode({ marker, matchers, node: value, prefix: path, depth: depth + 1 });
      next[key] = child.value;
      changed = changed || child.changed;
      continue;
    }

    next[key] = value;
  }

  return changed ? { value: next, changed } : { value: node, changed };
}

/**
 * Replaces each value whose dotted path matches a hidden pattern with `marker`, or by default a
 * placeholder naming who can see it, and hides a record nested too deep to check. Arrays are
 * leaves, input is never mutated, and the original reference returns when nothing matches.
 */
export function createAttributeRedactor({
  hidden,
  marker,
}: {
  hidden: readonly HiddenAttributeRule[] | undefined;
  /** What a message shows for every hidden value; the app leaves it out and names the audience. */
  marker?: string;
}): AttributeRedactor {
  const matchers: HiddenMatcher[] = (hidden ?? []).map((rule) => ({
    ...rule,
    regex: compileAttributePattern(rule.pattern),
  }));

  return <T extends Record<string, unknown> | null | undefined>(value: T): T => {
    if (!value || matchers.length === 0) {
      return value;
    }

    const result = redactNode({ marker, matchers, node: value, prefix: "", depth: 0 });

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
> & {
  contentCategories?: Readonly<Partial<Record<ContentCategory, CategoryVisibility>>>;
};

/** Whether the viewer may read a category, and the audience label when a rule restricts it. */
function categoryVisibility(
  protections: CategoryProtections,
): Record<ContentCategory, { canSee: boolean; visibleTo: string | null | undefined }> {
  const categories = protections.contentCategories;

  return {
    input: {
      canSee: categories?.input?.canSee ?? protections.canSeeCapturedInput === true,
      visibleTo: categories?.input?.restrictVisibleTo ?? protections.capturedInputVisibleTo,
    },
    output: {
      canSee: categories?.output?.canSee ?? protections.canSeeCapturedOutput === true,
      visibleTo: categories?.output?.restrictVisibleTo ?? protections.capturedOutputVisibleTo,
    },
    system: {
      canSee: categories?.system?.canSee ?? true,
      visibleTo: categories?.system?.restrictVisibleTo,
    },
    tools: {
      canSee: categories?.tools?.canSee ?? true,
      visibleTo: categories?.tools?.restrictVisibleTo,
    },
  };
}

/**
 * Hidden-attribute rules for the keys carrying each content category the viewer cannot see, and for
 * the keys under them: their values become the audience placeholder. Shared by the span protections
 * and the v2 read mappers, so one attribute never carries two different audience labels.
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
      return contentKeyCatalog[category].map((pattern) => ({
        pattern,
        visibleTo,
        coversChildKeys: true,
      }));
    }

    return [...contentKeyCatalog.tools, ...TOOL_DEFINITION_KEYS].map((pattern) => ({
      pattern,
      visibleTo,
      identityKeys: TOOL_CALL_IDENTITY_KEYS,
      coversChildKeys: true,
    }));
  });
}

/** Vercel's call record is hidden as one key, but its name and id are as public as any tool's. */
const TOOL_CALL_IDENTITY_KEYS: readonly string[] = ["ai.toolCall.name", "ai.toolCall.id"];

/** One tool's definition on its own span; a request's list of tools is hidden by its shape. */
const TOOL_DEFINITION_KEYS: readonly string[] = ["gen_ai.tool.description", "tool.description"];

/**
 * The attributes a viewer who may not see tool calls reads by their key alone, on any span, event,
 * log record or trace: what it is, whose it is, how long it took, how it ended and what it cost.
 * An allowlist, since keys are open-ended and any other can hold an argument or a result.
 */
const KNOWN_SAFE_KEYS: readonly string[] = [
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
  "langwatch.api_key.id",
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
  "sdk.name",
  "sdk.version",
  "sdk.language",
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

/** Compiled once, as every leaf asks. */
const isKnownSafeKey: (path: string) => boolean = patternTest(KNOWN_SAFE_KEYS);

/** What the model providers' SDKs raise, which Python records under the package's name too. */
const PROVIDER_ERROR_NAMES: readonly string[] = [
  "APIConnectionError",
  "APIError",
  "APIStatusError",
  "APITimeoutError",
  "AuthenticationError",
  "BadRequestError",
  "ConflictError",
  "InternalServerError",
  "NotFoundError",
  "PermissionDeniedError",
  "RateLimitError",
  "UnprocessableEntityError",
];

/** Python's HTTP clients' timeouts, recorded under either package's name too. */
const HTTP_CLIENT_ERROR_NAMES: readonly string[] = ["ConnectTimeout", "ReadTimeout"];

/** The error names a viewer may read: a class name is free text, so any other can hold content. */
const STANDARD_ERROR_NAMES: ReadonlySet<unknown> = new Set([
  // OpenTelemetry's own fallback
  "_OTHER",
  // JavaScript
  "AbortError",
  "AggregateError",
  "AxiosError",
  "DOMException",
  "Error",
  "EvalError",
  "FetchError",
  "HeadersTimeoutError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  // Node.js system error codes
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  // Python
  "ArithmeticError",
  "AssertionError",
  "AttributeError",
  "BrokenPipeError",
  "CancelledError",
  "ConnectionAbortedError",
  "ConnectionError",
  "ConnectionRefusedError",
  "ConnectionResetError",
  "EOFError",
  "Exception",
  "ExceptionGroup",
  "FileExistsError",
  "FileNotFoundError",
  "ImportError",
  "IndexError",
  "JSONDecodeError",
  "KeyError",
  "KeyboardInterrupt",
  "LookupError",
  "MemoryError",
  "ModuleNotFoundError",
  "NameError",
  "NotImplementedError",
  "OSError",
  "OverflowError",
  "PermissionError",
  "RecursionError",
  "RuntimeError",
  "StopAsyncIteration",
  "StopIteration",
  "SystemExit",
  "TimeoutError",
  "UnicodeDecodeError",
  "UnicodeEncodeError",
  "UnicodeError",
  "ValueError",
  "ZeroDivisionError",
  ...PROVIDER_ERROR_NAMES.flatMap((name) => [name, `openai.${name}`, `anthropic.${name}`]),
  ...HTTP_CLIENT_ERROR_NAMES.flatMap((name) => [
    name,
    `httpx.${name}`,
    `requests.exceptions.${name}`,
  ]),
]);

const isStandardErrorName = (value: unknown): boolean => STANDARD_ERROR_NAMES.has(value);

/** 100 to 599, as a number or as the text a string map stores it in. */
const isHttpStatusCode = (value: unknown): boolean =>
  (typeof value === "number" || typeof value === "string") && /^[1-5]\d{2}$/.test(String(value));

/** The database's id for an API key: a nanoid. */
const isApiKeyId = (value: unknown): boolean =>
  typeof value === "string" && /^[\w-]{21}$/.test(value);

/** The known safe keys whose value anyone can choose, each with the values that may be read. */
const VALUE_CHECKS: ReadonlyMap<string, (value: unknown) => boolean> = new Map([
  // OpenTelemetry records a failed HTTP call's status code as its error type.
  ["error.type", (value: unknown) => isStandardErrorName(value) || isHttpStatusCode(value)],
  ["exception.type", isStandardErrorName],
  ["http.status_code", isHttpStatusCode],
  ["http.response.status_code", isHttpStatusCode],
  // The receiver stamps it on the resource, but a collector caller can name its metadata this.
  ["langwatch.api_key.id", isApiKeyId],
]);

/** Whether an attribute stays readable while tool calls are hidden. */
export function isKnownSafeAttribute({ path, value }: { path: string; value: unknown }): boolean {
  return isKnownSafeKey(path) && (VALUE_CHECKS.get(path)?.(value) ?? true);
}

/** Every key that a known safe key or a content key is nested under. */
const PARENT_KEYS: ReadonlySet<string> = new Set(
  [...KNOWN_SAFE_KEYS, ...Object.values(CONTENT_KEY_CATALOG).flat()].flatMap((key) => {
    const parents = key.split(".").slice(0, -1);

    return parents.map((_, index) => parents.slice(0, index + 1).join("."));
  }),
);

/** Whether a record under this key is nested attributes; under any other its keys can be data. */
export function isAttributeNamespace(path: string): boolean {
  return PARENT_KEYS.has(path) || isKnownSafeKey(`${path}.*`);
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
