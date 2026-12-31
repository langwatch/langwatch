import {
  LOG_CONTENT_GATES,
  type LogContentCategory,
  logContentKeys,
  normalizeEventName,
} from "@langwatch/coding-agent-contract";
/**
 * Shared mapping/redaction layer for both trace-view transports (authenticated
 * and anonymous). Single implementation ensures a redaction cannot drift between
 * surfaces. Three capabilities injected to avoid cross-feature dependencies.
 */
import {
  type ChatArrayRoleStrip,
  compileAttributePatterns,
  CONTENT_CATEGORIES,
  type ContentCategory,
  matchesAnyAttributePattern,
} from "@langwatch/data-privacy-contract";
import { resolveNonBilledCost } from "@langwatch/span-normalisation";
import type {
  CategoryVisibility,
  Protections,
  ContentPrivacy,
  DerivedTraceEvent,
  OwnedSpan,
  Span,
  SpanBraid,
  SpanDetail,
  LegacySpanInputOutput,
  SpanTreeNode,
  SpanSummaryRow,
  TraceHeader,
  TraceListItem,
  TraceLogRecordDto,
  TraceMediaRef,
  TraceSummaryData,
  TruncatedAttribute,
} from "@langwatch/trace-contract";
import {
  deriveTraceConversationId,
  deriveTraceStatus,
  deriveTraceTimestamp,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  TRUNCATED_ATTRIBUTES_KEY,
  traceTotalTokensOf,
} from "@langwatch/trace-contract";

import { protectByOwner } from "../features/braid/rules/braided-span-owner.rules.ts";
import {
  findSerializedMediaRefsShownIn,
  mediaRefsShownIn,
  storedFileUrlsIn,
} from "../features/read/rules/trace-media-ref-redaction.rules.ts";
import {
  createSpanAttributeRedactor,
  HIDDEN_METADATA_KEY,
  mayReadAttributeKey,
  shownTextsIn,
  spanEventContentGate,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  hideAttributeToolTurns,
  hideToolTurns,
  type TextPlace,
} from "../features/read/rules/trace-tool-turn-redaction.rules.ts";
import { readTruncatedAttributes } from "./trace-attribute-cap.rules.ts";
import {
  type CategoryProtections,
  createAttributeRedactor,
  hiddenCategoryAudience,
  hiddenContentCategoryRules,
  isKnownSafeAttribute,
  redactedPlaceholder,
} from "./trace-attribute-redaction.rules.ts";
import {
  AGENT_NAME_ATTRIBUTES,
  CONVERSATION_ATTRIBUTE,
  PROMPT_ATTRIBUTES,
  PROMPT_VERSION_ATTRIBUTES,
  restrictedAttributeMatcher,
  shownEventName,
  TOOL_NAME_ATTRIBUTES,
  VENDOR_ATTRIBUTES,
  withoutRestrictedAttributes,
} from "./trace-field-attributes.rules.ts";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** How a span's captured input/output becomes the text the drawer renders. */
type TraceSpanDisplay = Readonly<{
  buildDisplayInput(span: Pick<Span, "input" | "params">): string | null;
  stringifySpanIO(io: LegacySpanInputOutput | null | undefined): string | null;
}>;

/**
 * The legacy span-protection pass: the one that redacts a span's own
 * input/output, strips its metrics behind `cost:view`, and scrubs hidden
 * content wherever it rides along inside `params` and events.
 */
type TraceSpanProtection = Readonly<{
  applySpanProtections(input: {
    span: Span;
    protections: Protections;
    redactions: Set<string>;
  }): Span;
  extractRedactionsFromAllSpanInputs(spans: Span[]): string[];
  extractRedactionsFromAllSpanOutputs(spans: Span[]): string[];
  redactObject<T>(object: T, redactions: Set<string>): T;
  applyDerivedTraceEventProtections(
    events: DerivedTraceEvent[],
    protections: Protections,
  ): DerivedTraceEvent[];
}>;

/**
 * The data-privacy vertical's read-side vocabulary: which attribute keys carry
 * each content category, the per-span markers ingestion stamps, and the
 * conversation rewriter that removes hidden chat turns.
 */
export type TraceContentPrivacy = Readonly<{
  /** Built-in span-attribute keys per content category. */
  contentKeyCatalog: Record<ContentCategory, readonly string[]>;
  /** Attribute naming the categories ingestion dropped from this span. */
  droppedMarkerAttribute: string;
  /** Attribute marking a span whose strict-PII pass did not complete. */
  piiIncompleteMarkerAttribute: string;
  /** Removes hidden roles / tool calls from a JSON-encoded conversation. */
  stripRolesFromChatArrayJson(
    json: string,
    roles: ReadonlySet<string>,
    stripToolCalls: boolean,
  ): ChatArrayRoleStrip;
  /**
   * The project's resolved data-privacy policy, for the trace-level DROP
   * banner. Only the four categories' dispositions are read.
   */
  getResolvedPolicyForProject(input: {
    projectId: string;
  }): Promise<{ categories: Record<ContentCategory, { disposition: string }> }>;
}>;

/** The three application capabilities the trace-view mappers take. */
export type TraceReadMapperMembers = Readonly<{
  spanDisplay: TraceSpanDisplay;
  spanProtection: TraceSpanProtection;
  contentPrivacy: TraceContentPrivacy;
}>;

// ---------------------------------------------------------------------------
// Span tree
// ---------------------------------------------------------------------------

/**
 * The legacy whole-tree and shared-trace transports still read their own
 * bounded summary anchor. Cursor-paged and delta reads use TraceService.
 */
export function mapLegacySpanSummaryToTreeNode(row: SpanSummaryRow): SpanTreeNode {
  let status: SpanTreeNode["status"] = "unset";
  if (row.statusCode === 2) {
    status = "error";
  } else if (row.statusCode === 1) {
    status = "ok";
  }

  return {
    spanId: row.spanId,
    parentSpanId: row.parentSpanId,
    name: row.spanName,
    type: row.spanType,
    startTimeMs: row.startTimeMs,
    endTimeMs: row.startTimeMs + row.durationMs,
    durationMs: row.durationMs,
    status,
    model: row.model,
    toolName: row.toolName,
    cost: row.cost,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheCreationTokens: row.cacheCreationTokens,
    updatedAtMs: row.updatedAtMs,
    agentName: row.agentName ?? null,
    isA2aCall: row.isA2aCall ?? false,
    ...(row.ownerProjectId === undefined ? {} : { ownerProjectId: row.ownerProjectId }),
  };
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export function mapTraceSummaryToHeader(summary: TraceSummaryData): TraceHeader {
  const totalTokens = traceTotalTokensOf(summary);

  const status = deriveTraceStatus(summary);

  const nonBilledCost = resolveNonBilledCost({
    foldedNonBilledCost: summary.nonBilledCost,
    totalCost: summary.totalCost,
    attributes: summary.attributes,
  });

  return {
    traceId: summary.traceId,
    timestamp: deriveTraceTimestamp({
      occurredAt: summary.occurredAt,
      storageAnchorMs: summary.storageAnchorMs,
    }),
    name: summary.attributes["langwatch.span.name"] ?? summary.traceId.slice(0, 8),
    serviceName: summary.attributes["service.name"] ?? "",
    origin: summary.attributes["langwatch.origin"] ?? "application",
    conversationId: deriveTraceConversationId(summary.attributes) || null,
    userId: summary.attributes["langwatch.user_id"] ?? null,
    durationMs: summary.totalDurationMs,
    spanCount: summary.spanCount,
    status,
    error: summary.errorMessage,
    input: summary.computedInput,
    output: summary.computedOutput,
    redactedByVisibilityWindow: summary.redactedByVisibilityWindow,
    models: summary.models,
    totalCost: summary.totalCost,
    nonBilledCost,
    totalTokens,
    inputTokens: summary.totalPromptTokenCount,
    outputTokens: summary.totalCompletionTokenCount,
    tokensEstimated: summary.tokensEstimated,
    ttft: summary.timeToFirstTokenMs,
    traceName: summary.traceName,
    rootSpanType: summary.rootSpanType,
    scenarioRunId: summary.attributes["scenario.run_id"] ?? null,
    containsPrompt: summary.containsPrompt ?? false,
    selectedPromptId: summary.selectedPromptId ?? null,
    selectedPromptSpanId: summary.selectedPromptSpanId ?? null,
    lastUsedPromptId: summary.lastUsedPromptId ?? null,
    lastUsedPromptVersionNumber: summary.lastUsedPromptVersionNumber ?? null,
    lastUsedPromptVersionId: summary.lastUsedPromptVersionId ?? null,
    lastUsedPromptSpanId: summary.lastUsedPromptSpanId ?? null,
    attributes: summary.attributes,
  };
}

/**
 * Trace-level DROP banner: checks original content to detect categories dropped
 * at ingestion. Resolution failures yield no banner (non-breaking). Shared by
 * both transports (ADR-057).
 */
export async function deriveTraceDropPrivacy(
  rawHeader: Pick<TraceHeader, "input" | "output">,
  projectId: string,
  contentPrivacy: TraceContentPrivacy,
): Promise<TraceHeader["privacy"]> {
  try {
    const policy = await contentPrivacy.getResolvedPolicyForProject({ projectId });
    const droppedCategories: string[] = [];
    const dropsInput = policy.categories.input.disposition === "drop";
    const dropsOutput = policy.categories.output.disposition === "drop";
    if (dropsInput && !rawHeader.input) {
      droppedCategories.push("input");
    }
    if (dropsOutput && !rawHeader.output) {
      droppedCategories.push("output");
    }
    return droppedCategories.length > 0 ? { droppedCategories } : null;
  } catch {
    // Skip the drop derivation on resolver/cache/db failure.
    return null;
  }
}

// ---------------------------------------------------------------------------
// Span detail
// ---------------------------------------------------------------------------

export function mapSpanToDetail(
  span: Span,
  rawEvents: {
    name: string;
    timeUnixMs: number;
    attributes: Record<string, unknown>;
  }[],
  spanDisplay: TraceSpanDisplay,
): SpanDetail {
  let status: SpanDetail["status"] = "unset";
  if (span.error) status = "error";
  else if (span.timestamps.finished_at > 0) status = "ok";

  return {
    spanId: span.span_id,
    parentSpanId: span.parent_id ?? null,
    name: span.name ?? "(unnamed)",
    type: span.type,
    startTimeMs: span.timestamps.started_at,
    endTimeMs: span.timestamps.finished_at,
    durationMs: span.timestamps.finished_at - span.timestamps.started_at,
    status,
    model: "model" in span ? (span.model ?? null) : null,
    vendor: "vendor" in span ? (span.vendor ?? null) : null,
    input: spanDisplay.buildDisplayInput(span),
    output: spanDisplay.stringifySpanIO(span.output),
    error: span.error ? { message: span.error.message, stacktrace: span.error.stacktrace } : null,
    metrics: span.metrics
      ? {
          promptTokens: span.metrics.prompt_tokens,
          completionTokens: span.metrics.completion_tokens,
          cost: span.metrics.cost,
          tokensEstimated: span.metrics.tokens_estimated,
        }
      : null,
    params: span.params ?? null,
    events: rawEvents.map((e) => ({
      name: e.name,
      timestampMs: e.timeUnixMs,
      attributes: e.attributes,
    })),
  };
}

/**
 * The string values of hidden span content, so the legacy span protections can
 * scrub them wherever they ride along (raw message attributes inside params).
 */
export function buildSpanContentRedactions(
  spans: Span[],
  protections: {
    canSeeCapturedInput?: boolean | null;
    canSeeCapturedOutput?: boolean | null;
  },
  spanProtection: TraceSpanProtection,
): Set<string> {
  return new Set<string>([
    ...(protections.canSeeCapturedInput !== true
      ? spanProtection.extractRedactionsFromAllSpanInputs(spans)
      : []),
    ...(protections.canSeeCapturedOutput !== true
      ? spanProtection.extractRedactionsFromAllSpanOutputs(spans)
      : []),
  ]);
}

/** Every span's detail under its owner's protections; a braided span carries its `braid`. */
export function mapSpanDetailsByOwner({
  spans,
  protections,
  owners,
  braids,
  ports,
}: {
  spans: OwnedSpan[];
  protections: Protections;
  owners: ReadonlyMap<string, Protections>;
  braids: readonly (SpanBraid | null)[];
  ports: TraceReadMapperMembers;
}): SpanDetail[] {
  const details = protectByOwner({
    items: spans,
    reader: protections,
    owners,
    protect: (group, groupProtections) =>
      mapSpansToDetailDtos({ spans: group, protections: groupProtections, ports }),
  });
  return details.map((detail, index) => {
    const braid = braids[index];
    return braid ? { ...detail, braid } : detail;
  });
}

/** One project's spans under its protections, hidden content scrubbed wherever it rides along. */
export function protectSpans({
  spans,
  protections,
  spanProtection,
}: {
  spans: Span[];
  protections: Protections;
  spanProtection: TraceSpanProtection;
}): Span[] {
  const redactions = buildSpanContentRedactions(spans, protections, spanProtection);
  return spans.map((span) =>
    spanProtection.applySpanProtections({ span, protections, redactions }),
  );
}

/**
 * Spans after a read-time join (coding-agent log content), protected again: the caller protected
 * the trace before the join, so content it adds must pass the same content rules. The plan window's
 * preview is not cut again: neither from the added text nor twice from a field the join left alone.
 */
export function protectEnrichedSpans({
  spans,
  original,
  protections,
  spanProtection,
}: {
  spans: Span[];
  original: Span[] | undefined;
  protections: Protections;
  spanProtection: TraceSpanProtection;
}): Span[] {
  if (spans === original) return spans;
  const before = new Map((original ?? []).map((span) => [span.span_id, span]));
  const reprotected = protectSpans({
    spans,
    protections: { ...protections, visibilityCutoffMs: null },
    spanProtection,
  });

  return reprotected.map((protectedSpan, index) => {
    const joined = spans[index]!;
    const prior = before.get(joined.span_id);
    if (prior === joined) return prior;
    // A join that changes the type or params can make the span a tool call: protect it afresh.
    if (!prior || joined.type !== prior.type || joined.params !== prior.params) {
      return protectedSpan;
    }

    return {
      ...protectedSpan,
      input: joined.input === prior.input ? prior.input : protectedSpan.input,
      output: joined.output === prior.output ? prior.output : protectedSpan.output,
    } as Span;
  });
}

/**
 * Full per-span redaction pipeline: protections, DTO mapping, content redaction, privacy
 * annotations. Per-span events deliberately absent (ADR-057 follow-up).
 */
export function mapSpansToDetailDtos({
  spans,
  protections,
  ports,
}: {
  spans: Span[];
  protections: Protections;
  ports: TraceReadMapperMembers;
}): SpanDetail[] {
  const redactions = buildSpanContentRedactions(spans, protections, ports.spanProtection);
  return spans.map((span) => {
    const detail = mapSpanToDetail(
      ports.spanProtection.applySpanProtections({ span, protections, redactions }),
      [],
      ports.spanDisplay,
    );
    const redacted = redactSpanDetail({
      detail,
      protections,
      contentPrivacy: ports.contentPrivacy,
    });
    const detailParams = detail.params as Record<string, unknown> | null;
    redacted.contentPrivacy = buildContentPrivacy(
      protections,
      readDroppedFromParams(detailParams, ports.contentPrivacy),
    );
    redacted.piiAnalysisIncomplete = readPiiIncompleteFromParams(
      detailParams,
      ports.contentPrivacy,
    );
    redacted.truncatedAttributes = findTruncatedAttributesInParams(detailParams);
    redacted.restrictedAttributes = protections.restrictedAttributes ?? null;
    return redacted;
  });
}

// ---------------------------------------------------------------------------
// Content redaction
// ---------------------------------------------------------------------------

type V2RedactionFlags = {
  inputRedacted: boolean;
  outputRedacted: boolean;
  inputVisibleTo: string | null;
  outputVisibleTo: string | null;
};

/** Protection facts the V2 read mappers consume to enforce restrict at read. */
export type V2Protections = {
  canSeeCosts?: boolean | null;
  canSeeCapturedInput?: boolean | null;
  canSeeCapturedOutput?: boolean | null;
  capturedInputVisibleTo?: string | null;
  capturedOutputVisibleTo?: string | null;
  contentCategories?: Record<ContentCategory, CategoryVisibility>;
  hiddenAttributes?: { pattern: string; visibleTo: string }[];
};

/**
 * Strip system/tool turns from surviving input/output to match policy
 * visibility. Returns roles to remove and whether to drop tool_calls.
 */
function turnsHiddenForViewer(protections: V2Protections): {
  roles: Set<string>;
  stripToolCalls: boolean;
} {
  const roles = new Set<string>();
  let stripToolCalls = false;
  const cats = protections.contentCategories;
  if (cats) {
    if (!cats.system.canSee) {
      roles.add("system");
      // OpenAI's newer name for the system role.
      roles.add("developer");
    }
    if (!cats.tools.canSee) {
      roles.add("tool");
      roles.add("function");
      stripToolCalls = true;
    }
  }
  return { roles, stripToolCalls };
}

/**
 * Search terms for transcript bodies, gated per viewer: any content protection
 * drops transcript search entirely (body cannot be narrowed per category).
 */
export function contentSearchTermsForViewer({
  terms,
  protections,
}: {
  terms: string[];
  protections: V2Protections;
}): string[] {
  if (terms.length === 0) return terms;
  return canSearchCapturedContent(protections) ? terms : [];
}

/** Whether a viewer's words may match captured content: only under no content protection. */
export function canSearchCapturedContent(protections: V2Protections): boolean {
  if (protections.canSeeCapturedInput !== true || protections.canSeeCapturedOutput !== true) {
    return false;
  }
  const { roles, stripToolCalls } = turnsHiddenForViewer(protections);
  if (roles.size > 0 || stripToolCalls) return false;
  return (protections.hiddenAttributes?.length ?? 0) === 0;
}

/**
 * Whether an attribute key holds a value the viewer may not read: one the span reads or facets
 * would hide, or captured input/output (and its derived keys) when hidden. A key read off a span
 * event is judged as the event reads judge it.
 */
export function hiddenAttributeKeyMatcher({
  protections,
  contentPrivacy,
  derivedPrefixes,
  isEventAttribute = false,
}: {
  protections: V2Protections;
  contentPrivacy: TraceContentPrivacy;
  derivedPrefixes: { input: string; output: string };
  isEventAttribute?: boolean;
}): (key: string) => boolean {
  const patterns = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({
      protections,
      contentKeyCatalog: contentPrivacy.contentKeyCatalog,
    }),
  ].map((rule) => rule.pattern);
  for (const side of ["input", "output"] as const) {
    const canSee =
      side === "input" ? protections.canSeeCapturedInput : protections.canSeeCapturedOutput;
    if (canSee === true) continue;
    patterns.push(`${derivedPrefixes[side]}*`);
    for (const key of contentPrivacy.contentKeyCatalog[side]) patterns.push(key, `${key}.*`);
  }
  const matchers = compileAttributePatterns(patterns);
  return (key) =>
    matchesAnyAttributePattern(key, matchers) ||
    !mayReadAttributeKey({ key, isEventAttribute, protections });
}

/**
 * Recursively strip hidden chat turns from attribute values: drop messages by
 * role, strip tool_calls, apply to JSON-encoded conversations. Input not mutated.
 */
function stripHiddenChatTurnsFromArray({
  node,
  roles,
  stripToolCalls,
  contentPrivacy,
}: {
  node: unknown[];
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  contentPrivacy: TraceContentPrivacy;
}): unknown[] {
  const out: unknown[] = [];
  for (const item of node) {
    const role = item && typeof item === "object" ? (item as { role?: unknown }).role : undefined;
    if (typeof role === "string" && roles.has(role)) continue;
    out.push(stripHiddenChatTurnsDeep({ node: item, roles, stripToolCalls, contentPrivacy }));
  }

  return out;
}

function stripHiddenChatTurnsFromObject({
  node,
  roles,
  stripToolCalls,
  contentPrivacy,
}: {
  node: object;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  contentPrivacy: TraceContentPrivacy;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (stripToolCalls && key === "tool_calls") continue;
    out[key] = stripHiddenChatTurnsDeep({ node: value, roles, stripToolCalls, contentPrivacy });
  }

  return out;
}

function stripHiddenChatTurnsDeep({
  node,
  roles,
  stripToolCalls,
  contentPrivacy,
}: {
  node: unknown;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  contentPrivacy: TraceContentPrivacy;
}): unknown {
  if (Array.isArray(node)) {
    return stripHiddenChatTurnsFromArray({ node, roles, stripToolCalls, contentPrivacy });
  }
  if (node && typeof node === "object") {
    return stripHiddenChatTurnsFromObject({ node, roles, stripToolCalls, contentPrivacy });
  }
  if (typeof node === "string") {
    const result = contentPrivacy.stripRolesFromChatArrayJson(node, roles, stripToolCalls);
    return result.kind === "stripped" ? result.json : node;
  }

  return node;
}

/** The shape `redactV2Content` narrows to; every field is optional on the DTOs it serves. */
type RedactableV2Dto = {
  input?: string | null;
  output?: string | null;
  inputRedacted?: boolean | null;
  outputRedacted?: boolean | null;
  inputVisibleTo?: string | null;
  outputVisibleTo?: string | null;
  inputMediaRefs?: unknown;
  outputMediaRefs?: unknown;
  attributes?: Record<string, string>;
  params?: Record<string, unknown> | null;
};

/**
 * Media refs point at the exact content that was just redacted, and the /api/files URLs they
 * carry are fetchable on their own — so the parsed ref fields AND their reserved-attribute
 * copies must be dropped alongside the text, never just hidden by the UI.
 */
function dropRedactedMediaRefs<T extends RedactableV2Dto>(
  redacted: T & V2RedactionFlags,
  flags: Readonly<{ inputRedacted: boolean; outputRedacted: boolean }>,
): void {
  const { inputRedacted, outputRedacted } = flags;
  if (inputRedacted) delete redacted.inputMediaRefs;
  if (outputRedacted) delete redacted.outputMediaRefs;
  if (!inputRedacted && !outputRedacted) return;
  if (!redacted.attributes) return;

  const attributes = { ...redacted.attributes };
  if (inputRedacted) delete attributes[RESERVED_INPUT_MEDIA_REFS];
  if (outputRedacted) delete attributes[RESERVED_OUTPUT_MEDIA_REFS];
  redacted.attributes = attributes;
}

/**
 * Under a hidden tools category, the media refs the shown input and output do not hold. A V2 row
 * carries no spans to prove where a ref came from, so any other ref fails closed.
 */
function dropToolMediaRefs(redacted: RedactableV2Dto): void {
  const shownUrls = storedFileUrlsIn([redacted.input, redacted.output]);
  for (const key of ["inputMediaRefs", "outputMediaRefs"] as const) {
    if (!redacted[key]) continue;
    const refs = mediaRefsShownIn({ refs: redacted[key] as TraceMediaRef[], shownUrls });
    if (refs.length > 0) redacted[key] = refs;
    else delete redacted[key];
  }
  if (!redacted.attributes) return;

  const attributes = { ...redacted.attributes };
  for (const key of [RESERVED_INPUT_MEDIA_REFS, RESERVED_OUTPUT_MEDIA_REFS]) {
    const serialized = attributes[key];
    if (serialized === undefined) continue;
    const kept = findSerializedMediaRefsShownIn({ serialized, shownUrls });
    if (kept === undefined) delete attributes[key];
    else attributes[key] = kept;
  }
  redacted.attributes = attributes;
}

/**
 * Custom attribute rules with a restrict disposition, plus the attribute keys of every content
 * category hidden from the viewer: replace the matched attribute values (header attributes, span
 * params, span-event attributes) with the placeholder naming who can see them.
 */
function redactHiddenAttributes<T extends RedactableV2Dto>({
  redacted,
  dto,
  protections,
  contentPrivacy,
  isProtectedSpan,
}: {
  redacted: T & V2RedactionFlags;
  dto: T;
  protections: V2Protections;
  contentPrivacy: TraceContentPrivacy;
  isProtectedSpan: boolean;
}): void {
  // Span-detail events carry their own attribute records (list-item events
  // do not, hence the localized cast instead of a constraint field).
  const { events } = dto as { events?: ContentCarriers["events"] };
  const hasEventAttributes = events?.some((event) => event.attributes) === true;
  const hasOpenParams = redacted.params != null && !isProtectedSpan;
  if (!redacted.attributes && !hasOpenParams && !hasEventAttributes) return;

  const hidden = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({
      protections,
      contentKeyCatalog: contentPrivacy.contentKeyCatalog,
    }),
  ];
  if (hidden.length === 0) return;

  const redactor = createAttributeRedactor({ hidden });
  // Build on the already-redacted records: starting again from `dto` would put back the
  // media-ref attributes dropped above.
  if (redacted.attributes) {
    redacted.attributes = redactor(redacted.attributes);
  }
  if (hasOpenParams) {
    redacted.params = redactor(redacted.params);
  }
  if (!hasEventAttributes) return;

  (redacted as Record<string, unknown>).events = events?.map((event) =>
    event.attributes ? { ...event, attributes: redactor(event.attributes) } : event,
  );
}

/** The fields copied out of an attribute, and what each reads as when a rule hides it. */
const COPIED_FIELDS: readonly { field: string; attributes: readonly string[]; hidden: unknown }[] =
  [
    { field: "conversationId", attributes: [CONVERSATION_ATTRIBUTE], hidden: null },
    { field: "userId", attributes: ["langwatch.user_id"], hidden: null },
    { field: "serviceName", attributes: ["service.name"], hidden: "" },
    { field: "origin", attributes: ["langwatch.origin"], hidden: "" },
    { field: "scenarioRunId", attributes: ["scenario.run_id"], hidden: null },
    { field: "models", attributes: ["metadata.model"], hidden: [] },
    { field: "model", attributes: ["metadata.model"], hidden: null },
    { field: "primaryModel", attributes: ["metadata.model"], hidden: "" },
    { field: "vendor", attributes: VENDOR_ATTRIBUTES, hidden: null },
    { field: "toolName", attributes: TOOL_NAME_ATTRIBUTES, hidden: null },
    { field: "agentName", attributes: AGENT_NAME_ATTRIBUTES, hidden: null },
    { field: "type", attributes: ["langwatch.span.type"], hidden: "span" },
    { field: "rootSpanType", attributes: ["langwatch.span.type"], hidden: null },
    { field: "selectedPromptId", attributes: PROMPT_ATTRIBUTES, hidden: null },
    { field: "lastUsedPromptId", attributes: PROMPT_ATTRIBUTES, hidden: null },
    {
      field: "lastUsedPromptVersionId",
      attributes: [...PROMPT_ATTRIBUTES, "langwatch.prompt.version.id"],
      hidden: null,
    },
    { field: "lastUsedPromptVersionNumber", attributes: PROMPT_VERSION_ATTRIBUTES, hidden: null },
    // A row of the trace list.
    { field: "labels", attributes: ["langwatch.labels"], hidden: [] },
    { field: "promptId", attributes: PROMPT_ATTRIBUTES, hidden: null },
    { field: "promptVersionNumber", attributes: PROMPT_VERSION_ATTRIBUTES, hidden: null },
  ];

/** A copied field is left out rather than replaced, as the app links by its value. */
function hideCopiedFields({
  redacted,
  protections,
}: {
  redacted: Record<string, unknown>;
  protections: Pick<V2Protections, "hiddenAttributes">;
}): void {
  if (!protections.hiddenAttributes?.length) return;
  const isRestricted = restrictedAttributeMatcher(protections);
  for (const { field, attributes, hidden } of COPIED_FIELDS) {
    if (redacted[field] !== undefined && attributes.some(isRestricted)) redacted[field] = hidden;
  }
}

/** A row that carries no captured text, without the fields copied from a restricted attribute. */
export function withoutRestrictedCopies<T extends object>({
  row,
  protections,
}: {
  row: T;
  protections: Pick<V2Protections, "hiddenAttributes">;
}): T {
  const shown = { ...row };
  hideCopiedFields({ redacted: shown as Record<string, unknown>, protections });
  return shown;
}

/**
 * The raw chat-array attributes still carry the hidden system/tool turns (they are
 * input/output-category keys, untouched by the attribute rules), so an expanded attribute could
 * reveal them. Strips those turns from params and attributes too.
 */
function stripHiddenTurnsFromCarriers<T extends RedactableV2Dto>({
  redacted,
  roles,
  stripToolCalls,
  contentPrivacy,
}: {
  redacted: T & V2RedactionFlags;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  contentPrivacy: TraceContentPrivacy;
}): void {
  if (roles.size === 0 && !stripToolCalls) return;

  if (redacted.params) {
    redacted.params = stripHiddenChatTurnsDeep({
      node: redacted.params,
      roles,
      stripToolCalls,
      contentPrivacy,
    }) as T["params"];
  }
  if (redacted.attributes) {
    redacted.attributes = stripHiddenChatTurnsDeep({
      node: redacted.attributes,
      roles,
      stripToolCalls,
      contentPrivacy,
    }) as T["attributes"];
  }
}

export function redactV2Content<T extends RedactableV2Dto>(
  dto: T,
  protections: V2Protections,
  contentPrivacy: TraceContentPrivacy,
): T & V2RedactionFlags {
  return redactV2Dto({ dto, protections, contentPrivacy, isProtectedSpan: false });
}

/**
 * An opened trace's header: {@link redactV2Content}, but its input or output stays where one of
 * `shownSteps`, the trace's own spans as this viewer reads them, still shows the same text.
 */
export function redactTraceHeader({
  header,
  shownSteps,
  protections,
  contentPrivacy,
}: {
  header: TraceHeader;
  shownSteps: readonly SpanDetail[];
  protections: V2Protections;
  contentPrivacy: TraceContentPrivacy;
}): TraceHeader & V2RedactionFlags {
  return redactV2Dto({
    dto: header,
    protections,
    contentPrivacy,
    isProtectedSpan: false,
    shownSteps,
  });
}

/** The detail of a span that came through the span protections: its events are left to gate. */
export function redactSpanDetail({
  detail,
  protections,
  contentPrivacy,
}: {
  detail: SpanDetail;
  protections: V2Protections;
  contentPrivacy: TraceContentPrivacy;
}): SpanDetail & V2RedactionFlags {
  return redactV2Dto({ dto: detail, protections, contentPrivacy, isProtectedSpan: true });
}

/**
 * {@link redactV2Content}, told whether the DTO is a span the span protections already hid content
 * in. Any other DTO shows a trace's text, which names no span it came from.
 */
function redactV2Dto<T extends RedactableV2Dto>({
  dto,
  protections,
  contentPrivacy,
  isProtectedSpan,
  shownSteps = [],
}: {
  dto: T;
  protections: V2Protections;
  contentPrivacy: TraceContentPrivacy;
  isProtectedSpan: boolean;
  shownSteps?: readonly SpanDetail[];
}): T & V2RedactionFlags {
  // A field is redacted only when there WAS content the viewer may not see, so a
  // genuinely empty input never renders the placeholder. The audience label
  // rides along so the drawer can say who it is visible to.
  const inputRedacted = protections.canSeeCapturedInput !== true && dto.input != null;
  const outputRedacted = protections.canSeeCapturedOutput !== true && dto.output != null;

  // Strip hidden system/tool turns from any surviving (visible) conversation.
  const { roles, stripToolCalls } = turnsHiddenForViewer(protections);
  const stripTurns = (json: string | null): string | null => {
    if (json == null || (roles.size === 0 && !stripToolCalls)) return json;
    const result = contentPrivacy.stripRolesFromChatArrayJson(json, roles, stripToolCalls);
    return result.kind === "stripped" ? result.json : json;
  };
  const visibleInput = protections.canSeeCapturedInput === true ? (dto.input ?? null) : null;
  const visibleOutput = protections.canSeeCapturedOutput === true ? (dto.output ?? null) : null;

  const redacted: T & V2RedactionFlags = {
    ...dto,
    input: stripTurns(visibleInput),
    output: stripTurns(visibleOutput),
    inputRedacted,
    outputRedacted,
    inputVisibleTo: inputRedacted ? (protections.capturedInputVisibleTo ?? null) : null,
    outputVisibleTo: outputRedacted ? (protections.capturedOutputVisibleTo ?? null) : null,
  };

  dropRedactedMediaRefs(redacted, { inputRedacted, outputRedacted });
  hideCopiedFields({ redacted, protections });
  redactHiddenAttributes({ redacted, dto, protections, contentPrivacy, isProtectedSpan });
  stripHiddenTurnsFromCarriers({ redacted, roles, stripToolCalls, contentPrivacy });
  const carriers = redacted as T & V2RedactionFlags & ContentCarriers;
  if (carriers.events) {
    const { events: stored } = dto as ContentCarriers;
    const gated = carriers.events.map(spanEventContentGate({ protections }));
    carriers.events = withShownNames({ events: gated, stored, protections });
  }
  hideToolContentForViewer({ carriers, protections, isProtectedSpan, shownSteps });

  return redacted;
}

/** The fields of a V2 read content can ride in, beyond input, output, params and attributes. */
type ContentCarriers = {
  error?: unknown;
  events?: { name?: string; attributes?: Record<string, unknown> }[];
};

/** Gated events, each named as the viewer may read it: the gate knows it by its stored name. */
function withShownNames({
  events,
  stored = [],
  protections,
}: {
  events: NonNullable<ContentCarriers["events"]>;
  stored: ContentCarriers["events"];
  protections: V2Protections;
}): NonNullable<ContentCarriers["events"]> {
  return events.map((event, index) => {
    if (event.name === undefined) return event;
    const attributes = stored[index]?.attributes;
    const name = shownEventName({ name: event.name, attributes, protections });
    return name === event.name ? event : { ...event, name };
  });
}

/**
 * Under a hidden tools category a trace's text and error read the audience placeholder, as they may
 * be a tool call's; input or output one of `shownSteps` still shows stays. Attributes keep the
 * known safe keys. A span was judged by its own protections, which know its type.
 */
function hideToolContentForViewer({
  carriers,
  protections,
  isProtectedSpan,
  shownSteps,
}: {
  carriers: RedactableV2Dto & V2RedactionFlags & ContentCarriers;
  protections: V2Protections;
  isProtectedSpan: boolean;
  shownSteps: readonly SpanDetail[];
}): void {
  const audience = hiddenCategoryAudience({ protections, category: "tools" });
  if (!audience.hidden) return;
  if (!isProtectedSpan) {
    const placeholder = redactedPlaceholder(audience.visibleTo);
    const shownTexts = shownTextsIn(shownSteps.flatMap((step) => [step.input, step.output]));
    for (const side of ["input", "output"] as const) {
      const text = carriers[side];
      if (text == null || shownTexts.has(text)) continue;
      carriers[side] = placeholder;
      carriers[`${side}Redacted`] = true;
      carriers[`${side}VisibleTo`] = audience.visibleTo;
    }
    // A checked text proves nothing about the media beside it, so no ref stays with it.
    dropRedactedMediaRefs(carriers, { inputRedacted: true, outputRedacted: true });
    if (typeof carriers.error === "string" && carriers.error !== "") carriers.error = placeholder;
    if (carriers.params) {
      carriers.params = createSpanAttributeRedactor({ protections, showsMessages: false })(
        carriers.params,
      );
    }
    if (carriers.attributes) {
      carriers.attributes = protectAttributes({ attributes: carriers.attributes, protections });
    }
  }
  dropToolMediaRefs(carriers);
}

/**
 * A trace's or a resource's attributes as this viewer may read them: the key rules, the known safe
 * keys alone under a hidden tools category, and custom metadata then without its names.
 */
export function protectAttributes({
  attributes,
  protections,
}: {
  attributes: Record<string, string>;
  protections: CategoryProtections & Pick<Protections, "hiddenAttributes">;
}): Record<string, string> {
  const redact = createSpanAttributeRedactor({ protections, showsMessages: false });
  const redacted = redact(attributes);
  const tools = hiddenCategoryAudience({ protections, category: "tools" });
  if (!tools.hidden) return redacted;

  return hideMetadataNames({
    attributes: redacted,
    placeholder: redactedPlaceholder(tools.visibleTo),
  });
}

/** The prefixes of a metadata key a caller sent: on a trace, and on the collector's resource. */
const METADATA_ATTRIBUTE_PREFIXES: readonly string[] = ["metadata.", "langwatch.metadata."];

/** Attributes with every custom metadata name behind one entry, as the REST read does. */
function hideMetadataNames({
  attributes,
  placeholder,
}: {
  attributes: Record<string, string>;
  placeholder: string;
}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => {
      const prefix = METADATA_ATTRIBUTE_PREFIXES.find((candidate) => key.startsWith(candidate));

      return prefix === undefined ? [key, value] : [`${prefix}${HIDDEN_METADATA_KEY}`, placeholder];
    }),
  );
}

/**
 * Session turn with redaction flags: hidden turns render "Redacted" marker, not
 * empty placeholders. Includes totals for counting above loaded window.
 */
export function toConversationContextTurn({
  trace: t,
  protections,
  contentPrivacy,
}: {
  trace: TraceListItem;
  protections: V2Protections;
  contentPrivacy: TraceContentPrivacy;
}): {
  traceId: string;
  timestamp: number;
  name: string;
  rootSpanType: string | null;
  status: "error" | "ok" | "warning";
  input: string | null;
  output: string | null;
  inputRedacted: boolean;
  outputRedacted: boolean;
  inputVisibleTo: string | null;
  outputVisibleTo: string | null;
  totalTokens: number;
  totalCost: number | null;
} {
  const {
    input,
    output,
    rootSpanType,
    inputRedacted,
    outputRedacted,
    inputVisibleTo,
    outputVisibleTo,
  } = redactV2Content(
    {
      traceId: t.traceId,
      timestamp: t.timestamp,
      name: t.traceName || t.name,
      rootSpanType: t.rootSpanType ?? null,
      status: t.status,
      input: t.input ?? null,
      output: t.output ?? null,
    },
    protections,
    contentPrivacy,
  );
  return {
    traceId: t.traceId,
    timestamp: t.timestamp,
    name: t.traceName || t.name,
    rootSpanType,
    status: t.status,
    input,
    output,
    inputRedacted,
    outputRedacted,
    inputVisibleTo,
    outputVisibleTo,
    totalTokens: t.totalTokens,
    // Spend follows the viewer's own `cost:view` (ADR-057), the same rule the
    // session rows and the trace header apply through `gateSessionCost` /
    // `gateHeaderCost`. Without it a viewer who may not read the session
    // rollup could add the same total up one turn at a time.
    totalCost: protections.canSeeCosts === true ? t.totalCost : null,
  };
}

/**
 * Read a dotted-key string attribute from mapped span params. The span mapper
 * unflattens dotted attribute keys into nested objects, so a marker lands at the
 * matching nested path rather than as a flat key.
 */
function findNestedString(
  params: Record<string, unknown> | null | undefined,
  dottedKey: string,
): string | null {
  let node: unknown = params;
  for (const key of dottedKey.split(".")) {
    if (typeof node !== "object" || node === null) return null;
    node = (node as Record<string, unknown>)[key];
  }
  return typeof node === "string" ? node : null;
}

/**
 * The per-span drop marker (`langwatch.privacy.dropped`) as a category set.
 * Reading the marker (not the live policy) means traces from before a drop rule
 * was added are never mislabeled.
 */
export function readDroppedFromParams(
  params: Record<string, unknown> | null | undefined,
  contentPrivacy: TraceContentPrivacy,
): Set<string> {
  const value = findNestedString(params, contentPrivacy.droppedMarkerAttribute);
  if (value == null) return new Set();
  return new Set(
    value
      .split(",")
      .map((category) => category.trim())
      .filter(Boolean),
  );
}

/** Whether a span carries the incomplete-strict-PII marker. */
export function readPiiIncompleteFromParams(
  params: Record<string, unknown> | null | undefined,
  contentPrivacy: TraceContentPrivacy,
): boolean {
  return findNestedString(params, contentPrivacy.piiIncompleteMarkerAttribute) != null;
}

/**
 * The attributes the span's truncation marker names, empty when it names none. Params nest dotted
 * keys, so the marker sits under `langwatch.truncated_attributes`, as a list or its JSON string.
 */
export function findTruncatedAttributesInParams(
  params: Record<string, unknown> | null | undefined,
): TruncatedAttribute[] {
  let node: unknown = params;
  for (const key of TRUNCATED_ATTRIBUTES_KEY.split(".")) {
    if (typeof node !== "object" || node === null) return [];
    node = (node as Record<string, unknown>)[key];
  }
  return readTruncatedAttributes(node);
}

/**
 * Per-category privacy status combining read-time restrict and per-span drop
 * markers. Drop wins when both apply.
 */
export function buildContentPrivacy(
  protections: {
    contentCategories?: Record<ContentCategory, CategoryVisibility>;
  },
  droppedCategories: ReadonlySet<string>,
): ContentPrivacy {
  const cats = protections.contentCategories;
  return Object.fromEntries(
    CONTENT_CATEGORIES.map((category) => {
      if (droppedCategories.has(category)) {
        return [category, { state: "dropped", visibleTo: null }];
      }
      const c = cats?.[category];
      if (c && !c.canSee) {
        return [category, { state: "restricted", visibleTo: c.restrictVisibleTo }];
      }
      // Visible: a non-null label means restricted but THIS viewer is in the
      // audience (the "visible to you" badge); null means ordinary capture.
      return [category, { state: "visible", visibleTo: c?.restrictVisibleTo ?? null }];
    }),
  ) as ContentPrivacy;
}

// ---------------------------------------------------------------------------
// Trace-correlated log records
// ---------------------------------------------------------------------------

/** The log-record attribute carrying the emitter's event name. */
const LOG_EVENT_NAME_ATTR = "event.name";

/**
 * The two ingest-derived content attribute prefixes. A derived attribute is
 * the same captured content re-shaped at ingest, so each is stripped behind
 * the category it was computed from.
 */
export type TraceDerivedAttrPrefixes = Readonly<{
  input: string;
  output: string;
}>;

type LogVisibility = Readonly<{
  canSeeCapturedInput?: boolean | null;
  canSeeCapturedOutput?: boolean | null;
  capturedInputVisibleTo?: string | null;
  capturedOutputVisibleTo?: string | null;
  contentCategories?: Readonly<Partial<Record<ContentCategory, CategoryVisibility>>>;
  hiddenAttributes?: { pattern: string; visibleTo: string }[];
}>;

/** Protections without a tools entry show tool calls, as the span reads' category rules do. */
function canSeeToolCalls(protections: LogVisibility): boolean {
  return protections.contentCategories?.tools?.canSee ?? true;
}

/** Whether one content gate is open for this viewer. */
function isGateOpen(gate: ContentCategory, protections: LogVisibility): boolean {
  if (gate === "input") return protections.canSeeCapturedInput === true;
  if (gate === "output") return protections.canSeeCapturedOutput === true;
  return canSeeToolCalls(protections);
}

/** Whether one content category is visible: every gate it needs is open. */
function canSeeCategory(category: LogContentCategory, protections: LogVisibility): boolean {
  return LOG_CONTENT_GATES[category].every((gate) => isGateOpen(gate, protections));
}

/**
 * The category a derived attribute was computed from, empty for one that is not derived
 * content; the derived tool calls are tool content.
 */
function findDerivedKeyCategories({
  key,
  derivedAttrPrefixes,
}: {
  key: string;
  derivedAttrPrefixes: TraceDerivedAttrPrefixes;
}): LogContentCategory[] {
  if (key === `${derivedAttrPrefixes.output}tool_calls`) return ["tool_output"];
  if (key.startsWith(derivedAttrPrefixes.input)) return ["input"];
  if (key.startsWith(derivedAttrPrefixes.output)) return ["output"];

  return [];
}

/** Ingest-stamped derived content, stripped behind the category it was computed from. */
function findHiddenDerivedKeys(
  attributes: Record<string, string>,
  protections: LogVisibility,
  derivedAttrPrefixes: TraceDerivedAttrPrefixes,
): string[] {
  return Object.keys(attributes).filter((key) =>
    findDerivedKeyCategories({ key, derivedAttrPrefixes }).some(
      (category) => !canSeeCategory(category, protections),
    ),
  );
}

/** Every category a record withheld, across its keys, its body and its derived keys. */
function collectHiddenCategories(
  input: Readonly<{
    hiddenKeys: readonly { category: LogContentCategory }[];
    hiddenDerivedKeys: readonly string[];
    shouldHideBody: boolean;
    bodyCategory: LogContentCategory;
    derivedAttrPrefixes: TraceDerivedAttrPrefixes;
  }>,
): ReadonlySet<LogContentCategory> {
  const { hiddenDerivedKeys, derivedAttrPrefixes } = input;
  return new Set<LogContentCategory>([
    ...input.hiddenKeys.map((entry) => entry.category),
    ...(input.shouldHideBody ? [input.bodyCategory] : []),
    ...hiddenDerivedKeys.flatMap((key) => findDerivedKeyCategories({ key, derivedAttrPrefixes })),
  ]);
}

/** The gates that withheld a category from this viewer. */
function findClosedGates(
  category: LogContentCategory,
  protections: LogVisibility,
): ContentCategory[] {
  return LOG_CONTENT_GATES[category].filter((gate) => !isGateOpen(gate, protections));
}

/**
 * The audience label only means something when ONE restriction withheld everything the record
 * shed: a record that shed content for two reasons has no single audience to name.
 */
function formatVisibleToLabel(
  hidden: ReadonlySet<LogContentCategory>,
  protections: LogVisibility,
): string | null {
  const closed = [...hidden].map((category) => findClosedGates(category, protections));
  if (closed.some((gates) => gates.length !== 1)) return null;
  const reasons = new Set(closed.flat());
  const [reason] = [...reasons];
  if (reasons.size !== 1 || !reason) return null;
  if (reason === "input") return protections.capturedInputVisibleTo ?? null;
  if (reason === "output") return protections.capturedOutputVisibleTo ?? null;

  return protections.contentCategories?.[reason]?.restrictVisibleTo ?? null;
}

/**
 * Enforce captured-content visibility per event key (not per record): gating
 * matches span endpoints. Metadata (event name, cost) passes through untouched.
 */
export function redactTraceLogContent({
  row: capturedRow,
  protections,
  derivedAttrPrefixes,
}: {
  row: TraceLogRecordDto;
  protections: LogVisibility;
  derivedAttrPrefixes: TraceDerivedAttrPrefixes;
}): TraceLogRecordDto {
  const row = {
    ...withLogToolContentHidden({ row: capturedRow, protections, derivedAttrPrefixes }),
    resourceAttributes: protectAttributes({
      attributes: capturedRow.resourceAttributes,
      protections,
    }),
  };
  const eventName = row.attributes[LOG_EVENT_NAME_ATTR] ?? "";

  const contentKeys = logContentKeys(eventName);
  const hiddenKeys = contentKeys.filter((entry) => {
    const value = row.attributes[entry.key];
    return (
      typeof value === "string" && value.length > 0 && !canSeeCategory(entry.category, protections)
    );
  });
  const hiddenDerivedKeys = findHiddenDerivedKeys(row.attributes, protections, derivedAttrPrefixes);
  // The top-level OTLP body is content only when it is NOT merely echoing the
  // event-name marker (claude_code stamps the marker there; a generic
  // content-of-record emitter puts the record's content there). It follows the
  // event's own `body` category, or fails closed when the event is unknown.
  const bodyCategory: LogContentCategory =
    contentKeys.find((entry) => entry.key === "body")?.category ?? "all";
  const shouldHideBody =
    row.body.length > 0 && row.body !== eventName && !canSeeCategory(bodyCategory, protections);

  // A body that repeats the event's name is a copy of it, so the rule on the name hides both.
  const isNameHidden = restrictedAttributeMatcher(protections)(LOG_EVENT_NAME_ATTR);
  const body = isNameHidden && row.body === eventName ? "" : row.body;
  const shownOf = (attributes: TraceLogRecordDto["attributes"]) =>
    withoutRestrictedAttributes({ attributes, protections });
  if (hiddenKeys.length === 0 && hiddenDerivedKeys.length === 0 && !shouldHideBody) {
    return { ...row, body, attributes: shownOf(row.attributes) };
  }

  const attributes = { ...row.attributes };
  for (const entry of hiddenKeys) delete attributes[entry.key];
  for (const key of hiddenDerivedKeys) delete attributes[key];

  const hiddenCategories = collectHiddenCategories({
    hiddenKeys,
    hiddenDerivedKeys,
    shouldHideBody,
    bodyCategory,
    derivedAttrPrefixes,
  });

  return {
    ...row,
    body: shouldHideBody ? "" : body,
    attributes: shownOf(attributes),
    bodyRedacted: true,
    bodyVisibleTo: formatVisibleToLabel(hiddenCategories, protections),
  };
}

/** The coding-agent events that report a model call, whose figures the agent counts itself. */
const MODEL_CALL_EVENTS: ReadonlySet<string | null> = new Set(["api_request", "api_response"]);

/** A model call's figures; on any other record a tool may have been the one to write them. */
const MODEL_CALL_FIGURE_KEYS: ReadonlySet<string> = new Set([
  "cost_usd",
  "cost_usd_micros",
  "ttft_ms",
]);

/** The keys LangWatch reads as a figure, so that text under one of them is not known safe. */
const LOG_FIGURE_KEYS: ReadonlySet<string> = new Set([
  ...MODEL_CALL_FIGURE_KEYS,
  "duration_ms",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_creation_tokens",
  "result_tokens",
  "total_tokens",
]);

/** Whether a log value is a number, as itself or as text. */
function isNumericLogValue(value: unknown): boolean {
  const text = String(value).trim();

  return text !== "" && Number.isFinite(Number(text));
}

/** Whether a log attribute stays readable while tool calls are hidden. */
function isKnownSafeLogAttribute({
  path,
  value,
  eventName,
}: {
  path: string;
  value: unknown;
  eventName: string;
}): boolean {
  if (path === LOG_EVENT_NAME_ATTR) return true;
  if (LOG_FIGURE_KEYS.has(path) && !isNumericLogValue(value)) return false;
  if (MODEL_CALL_FIGURE_KEYS.has(path)) return MODEL_CALL_EVENTS.has(normalizeEventName(eventName));

  return isKnownSafeAttribute({ path, value });
}

/**
 * A log record as a viewer who may not see tool calls reads it: the event's name, the known safe
 * keys, and the plain text of the keys its event declares as input or output.
 */
function withLogToolContentHidden({
  row,
  protections,
  derivedAttrPrefixes,
}: {
  row: TraceLogRecordDto;
  protections: LogVisibility;
  derivedAttrPrefixes: TraceDerivedAttrPrefixes;
}): TraceLogRecordDto {
  if (canSeeToolCalls(protections)) return row;
  const placeholder = redactedPlaceholder(
    protections.contentCategories?.tools?.restrictVisibleTo ?? "members of this project",
  );
  const eventName = row.attributes[LOG_EVENT_NAME_ATTR] ?? "";
  const contentKeys = logContentKeys(eventName);
  const placeOf = (key: string): TextPlace => {
    const categories = [
      ...contentKeys.filter((entry) => entry.key === key).map((entry) => entry.category),
      ...findDerivedKeyCategories({ key, derivedAttrPrefixes }),
    ];
    return categories.some((category) => category === "input" || category === "output")
      ? "value"
      : "data";
  };

  return {
    ...row,
    body:
      row.body === "" || row.body === eventName
        ? row.body
        : (hideToolTurns({ value: row.body, placeholder, place: placeOf("body") }) as string),
    attributes: hideAttributeToolTurns({
      attributes: row.attributes,
      placeholder,
      isVisible: (attribute) => isKnownSafeLogAttribute({ ...attribute, eventName }),
      placeOf,
    }),
  };
}

/**
 * Apply both visibility gates: plan teaser window and viewer permission. Pre-cutoff records are
 * gated as if no captured content were visible, and still under the viewer's own category rules:
 * an absent tools entry counts as visible.
 */
export function gateTraceLogVisibility({
  row,
  protections,
  visibilityCutoffMs,
  derivedAttrPrefixes,
}: {
  row: TraceLogRecordDto;
  protections: LogVisibility;
  visibilityCutoffMs: number | null;
  derivedAttrPrefixes: TraceDerivedAttrPrefixes;
}): TraceLogRecordDto {
  const isBeforeCutoff = visibilityCutoffMs !== null && row.timeUnixMs < visibilityCutoffMs;
  const { contentCategories, hiddenAttributes } = protections;
  return redactTraceLogContent({
    row,
    protections: isBeforeCutoff
      ? {
          canSeeCapturedInput: false,
          canSeeCapturedOutput: false,
          ...(contentCategories ? { contentCategories } : {}),
          ...(hiddenAttributes ? { hiddenAttributes } : {}),
        }
      : protections,
    derivedAttrPrefixes,
  });
}
