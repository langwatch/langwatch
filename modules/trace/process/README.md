# @langwatch/trace-process

The server half of [trace](../README.md). Traces: ingestion and canonicalisation of spans, the projections built from them, and the reads, renderings and exports other modules ask for.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("trace").withRepositories(traceRepositories).withChannels(traceChannels).withApi(TraceModule).withTransports(tracesTrpcTransport, sharedTraceTrpcTransport, spansTrpcTransport, exportProgressTrpcTransport, traceEditOverlayTrpcTransport, traceRemovalTrpcTransport, traceExportRest, traceLegacyRest, tracesRest, trackedEventRest, trackedEventLegacyPathRest, traceImportRest, collectorRest, otlpIngestRest).provideMiddlewareContext(…).withDoors(…).withEventing(traceProcessingEventing).withEventing(traceProjectMilestonesEventing).withEventing(traceCollectorEvaluationsEventing).withEventing(traceIngestSourceBillingEventing).withEventing(traceRemovalEventing).withEventing(traceErasureEventing).withMigrations(…).withIdIndexes(TRACE_ID_INDEXES, …)`, `src/trace.module.ts:97`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`TraceApi`)

Peers call these through the token, declared at `../contract/src/trace.api.ts:253`; nothing else in this package is public.
It extends `TraceOtlpIngestApi`, `TraceRemovalApi`, `TraceRemovalReadsApi`, `TraceErasureRepeatApi`, `FailedTraceErasureApi`.

#### `extractInlineMediaFromEvent`

```typescript
extractInlineMediaFromEvent(input: { event: unknown; projectId: string; ownerKind: "scenario_run"; ownerId: string; purpose: "scenario_event"; }): Promise<{ rewrittenEvent: unknown; refs: readonly { id: string }[] }>;
```

#### `downloadTraceExport`

```typescript
downloadTraceExport(input: TraceExportDownloadInput): Promise<TraceExportDownload>;
```

#### `formatSpansDigest`

```typescript
formatSpansDigest(input: { spans: Span[] }): Promise<string>;
```

#### `renderReadableTrace`

The trace as the LLM-readable span digest, under a token budget. What a reader that is a model gets, where `formatSpansDigest` is unbounded.

```typescript
renderReadableTrace(input: { trace: Trace; maxTokens: number }): Promise<string>;
```

#### `renderThreadTranscript`

A thread as one markdown transcript, traces already ordered and cut: `conversation` reads like the chat view, `steps` lists each turn's tool calls and results. Under `maxTokens` turns shorten before any drops.

```typescript
renderThreadTranscript(input: { threadKey: string; traces: readonly Trace[]; view: ConversationView; maxTokens?: number; }): Promise<string>;
```

#### `renderTraceMessages`

The trace's chat messages as JSON: `"both"` answers `{input, output}`, a one-sided ask answers a bare array. Null when the trace carries no readable conversation at all, which is a different answer from an empty one.

```typescript
renderTraceMessages(input: { trace: Trace; side: TraceMessagesSide }): Promise<string | null>;
```

#### `getSpanAnalyticsFloor`

Where the span widgets' history starts, from the span_analytics replay's recorded since.

```typescript
getSpanAnalyticsFloor(): Promise<SpanAnalyticsFloor>;
```

#### `getManagedPromptVersionFloor`

Where `LastUsedPromptVersionId` is known from, read from the managed prompt version replay's ledger row. Read-only; a failed step or an unreadable ledger answers `unknown`, never throws.

```typescript
getManagedPromptVersionFloor(): Promise<TraceManagedPromptVersionFloor>;
```

#### `renderSpanMessages`

One named span's chat messages as JSON, and whether the trace holds it.

```typescript
renderSpanMessages(input: { trace: Trace; spanId: string }): Promise<TraceRenderedSpanMessages>;
```

#### `renderTraceJson`

The whole trace as one JSON object, spans included.

```typescript
renderTraceJson(input: { trace: Trace }): Promise<string>;
```

#### `recordCapturedSpan`

```typescript
recordCapturedSpan(input: RecordCapturedSpanInput): Promise<void>;
```

#### `recordSpan`

Main's `traces.recordSpan`: one raw OTLP span through the ingress command.

```typescript
recordSpan(input: RecordSpanCommandData): Promise<void>;
```

#### `findNormalizedSpansByTraceId`

Main's `getNormalizedSpansByTraceId`: a trace's stored spans, attributes unresolved.

```typescript
findNormalizedSpansByTraceId(input: { authorization: Authorization; traceId: string; limit?: number; }): Promise<NormalizedSpan[]>;
```

#### `resolveTraceSettleSettings`

The project's recommended verdict-time trace wait, measured on its own span arrivals.

```typescript
resolveTraceSettleSettings(input: TraceIngestWaitInput): Promise<TraceSettleSettings>;
```

#### `getEvaluationSpans`

```typescript
getEvaluationSpans(input: EvaluationTraceReadInput): Promise<EvaluationTraceSpan[]>;
```

#### `getEvaluationEvents`

```typescript
getEvaluationEvents(input: EvaluationTraceReadInput): Promise<EvaluationTraceEvent[]>;
```

#### `getEvaluationMatchSpans`

One trace's span names, types and statuses, for `matchesFilterQuery` (ADR-239).

```typescript
getEvaluationMatchSpans(input: EvaluationTraceReadInput): Promise<TraceMatchSpans>;
```

#### `getById`

The canonical trace record, closed under payload-parity review.

```typescript
getById(input: TraceByIdInput): Promise<TraceRecord>;
```

#### `getFullRecord`

```typescript
getFullRecord(input: TraceFullReadInput): Promise<TraceFullRecord>;
```

#### `getFullThread`

```typescript
getFullThread(input: TraceFullThreadReadInput): Promise<TraceFullRecord[]>;
```

#### `deriveEvents`

```typescript
deriveEvents(input: TraceDerivedEventsInput): Promise<DerivedTraceEvent[]>;
```

#### `buildQueryFieldCatalogue`

The query-language field catalogue an AI composer's prompt is grounded on.

```typescript
buildQueryFieldCatalogue(request: { input: TraceQueryFieldCatalogueInput; authorization: Authorization; }): Promise<string>;
```

#### `classifyQuery`

```typescript
classifyQuery(input: TraceQueryClassificationInput): TraceQueryClassification;
```

#### `findSummary`

A polling read: absent summaries and disabled projections both read as null.

```typescript
findSummary(input: TraceSummaryLookupInput): Promise<TraceSummaryData | null>;
```

#### `listTraces`

```typescript
listTraces(input: { query: TraceLegacyListInput; protections: unknown; options?: { dateField?: TraceDateField; downloadMode?: boolean; includeSpans?: boolean; resolveBlobs?: boolean; scrollId?: string | null; /** The v1 REST search's compiled query-language filter, ANDed into the read. */ filterWhere?: { sql: string; params: Record<string, unknown> }; /** The proof `filterWhere`'s tenant markers expand into (ADR-177 block C). */ authorization?: Authorization; /** Refuse above this plan bound instead of clamping; a spans read takes the spans bound. */ refuseAbove?: TracePageSizeBound; }; }): Promise<TracesForProjectResult>;
```

#### `listTraceSummaries`

The project's latest trace summaries on the `dateField` axis, paged by `scrollId`: no content, spans, evaluations or protections, for a system reader.

```typescript
listTraceSummaries(input: { query: TraceSummaryListQuery; options?: TraceSummaryListOptions; }): Promise<TraceSummaryPage>;
```

#### `findTrace`

```typescript
findTrace(input: { projectId: string; traceId: string; protections: unknown; withEditOverlay?: boolean; }): Promise<Trace | undefined>;
```

#### `getTraceByIdForApiKey`

`GET /api/traces/:traceId` for an API key: the trace, its evaluations and its address.

```typescript
getTraceByIdForApiKey(input: { projectId: string; traceId: string; format: "digest" | "json"; projectSlug: string; principal: PrincipalRef | null; }): Promise<Record<string, unknown>>;
```

#### `getTraceForViewer`

One trace through the viewer's protections; refuses with `TraceNotFoundError`.

```typescript
getTraceForViewer(input: { projectId: string; traceId: string; withEditOverlay?: boolean; viewerUserId: string; }): Promise<Trace>;
```

#### `streamTenantUpdates`

A tenant's `trace_updated` or `discover_updated` pushes, until `signal` aborts.

```typescript
streamTenantUpdates(input: { projectId: string; eventName: "trace_updated" | "discover_updated"; signal?: AbortSignal; }): AsyncIterable<unknown>;
```

#### `readConversationContextForViewer`

One conversation's turns, oldest first, through the viewer's protections.

```typescript
readConversationContextForViewer(input: { projectId: string; conversationId: string; viewerUserId: string; authorization: Authorization; tenantId?: string | undefined; }): Promise<TracesConversationContext>;
```

#### `previewBraid`

ADR-201 §7: the reader's trace ids under its proof, then the owner's spans under its own.

```typescript
previewBraid(input: { ownerAuthorization: Authorization; readerAuthorization: Authorization; where?: string | undefined; fromMs: number; /** The braid being edited, which the draft replaces in the count; absent for a new braid. */ braidId?: string | undefined; }): Promise<BraidPreview>;
```

#### `readBraidAttributeKeys`

The owner's span attribute keys over the last 7 days, most frequent first.

```typescript
readBraidAttributeKeys(input: { authorization: Authorization }): Promise<BraidAttributeKeys>;
```

#### `readBraidActivity`

Each of the project's braids' spans in the last 24 hours, under the project's own proof.

```typescript
readBraidActivity(input: { projectId: string; authorization: Authorization; braidIds: readonly string[]; }): Promise<BraidActivity>;
```

#### `readBraidTestTrace`

One reader trace, the owner's spans marked by the pair's live braids and the draft.

```typescript
readBraidTestTrace(input: { ownerAuthorization: Authorization; readerAuthorization: Authorization; where?: string | undefined; fromMs: number; traceId: string; /** The braid being edited, which the draft replaces; absent for a new braid. */ braidId?: string | undefined; }): Promise<BraidTestTrace>;
```

#### `readSpanDetailForViewer`

One span's detail through the viewer's protections; refuses with `SpanNotFoundError`.

```typescript
readSpanDetailForViewer(input: { projectId: string; authorization: Authorization; traceId: string; spanId: string; /** A braided span's owner (ADR-201 §5); absent, the reader's own span. */ ownerProjectId?: string | undefined; occurredAtMs?: number; viewerUserId: string; /** The member the drawer named; the route's proof is narrowed to the trace's member inside. */ tenantId?: string | undefined; }): Promise<SpanDetail>;
```

#### `readTraceHeaderForViewer`

The drawer header, its cost and its `braided` totals gated per owner (ADR-201 §5).

```typescript
readTraceHeaderForViewer(input: TraceDrawerReadInput & { full?: boolean | undefined }): Promise<TraceHeader>;
```

#### `readSpansPageForViewer`

One page of a trace's spans, each braided span protected by its owner; audited (§8).

```typescript
readSpansPageForViewer(input: TraceDrawerReadInput & { limit: number; offset: number }): Promise<{ spans: Span[]; total: number }>;
```

#### `readSpansSinceForViewer`

A live trace's spans since a start-time mark, protected by owner; audited (§8).

```typescript
readSpansSinceForViewer(input: TraceDrawerReadInput & { sinceStartTimeMs: number }): Promise<Span[]>;
```

#### `readSpanTreePageForViewer`

One page of the span tree, each span's cost gated by its owner; audited (§8).

```typescript
readSpanTreePageForViewer(input: TraceDrawerReadInput & Omit<SpanTreeInput, "canSeeCosts">): Promise<SpanTreePage>;
```

#### `readSpanTreeDeltaForViewer`

The tree nodes of a live trace newer than a mark, cost gated by owner; audited (§8).

```typescript
readSpanTreeDeltaForViewer(input: TraceDrawerReadInput & Omit<SpanTreeDeltaInput, "canSeeCosts">): Promise<SpanTreeNode[]>;
```

#### `readSpanTreeForViewer`

The whole span tree in one answer, each span's cost gated by its owner.

```typescript
readSpanTreeForViewer(input: TraceDrawerReadInput): Promise<SpanTreeNode[]>;
```

#### `readSpansFullForViewer`

Every span's detail, protected and described by its owner (ADR-201 §5).

```typescript
readSpansFullForViewer(input: TraceDrawerReadInput): Promise<SpanDetail[]>;
```

#### `readAgentCallGraphForViewer`

Agents in one trace, the calls between them and each agent's tokens and cost.

```typescript
readAgentCallGraphForViewer(input: TraceDrawerReadInput): Promise<AgentCallGraph>;
```

#### `readSpanResourcesForViewer`

The resource pane, each braided span's resources gated by its owner.

```typescript
readSpanResourcesForViewer(input: TraceDrawerReadInput): Promise<TraceResourceInfoDto>;
```

#### `readTraceEventsForViewer`

The drawer timeline, each braided span's events protected by its owner.

```typescript
readTraceEventsForViewer(input: TraceDrawerReadInput): Promise<DerivedTraceEvent[]>;
```

#### `readLangwatchSignalsForViewer`

Signal buckets per span, the trace opened and owners grouped as the span tree is.

```typescript
readLangwatchSignalsForViewer(input: TraceDrawerReadInput): Promise<SpanLangwatchSignals[]>;
```

#### `readTraceFacetsForApiKey`

`GET /api/traces/facets` for an API key: the discovery payload or one field's paged values.

```typescript
readTraceFacetsForApiKey(input: { projectId: string; query: TraceFacetsQuery; principal: PrincipalRef | null; authorization: Authorization; }): Promise<TraceFacetsAnswer>;
```

#### `readDiscoverForQuery`

The discover vocabulary, or the facet counts under `query` when one is given.

```typescript
readDiscoverForQuery(input: { projectId: string; timeRange: { from: number; to: number; live?: boolean }; query?: string | null; evalRuns?: Readonly<Record<string, InstantEvalRunReference>>; authorization: Authorization; protections?: Protections; }): Promise<DiscoverResult>;
```

#### `renameTrace`

Renames a trace after trimming; a name out of bounds refuses with `ValidationError`.

```typescript
renameTrace(input: { projectId: string; traceId: string; newName: string }, by: { id: string }): Promise<{ traceId: string; newName: string }>;
```

#### `getPromptStudioSpan`

The Prompt Studio span through the viewer's protections; refuses with `SpanNotFoundError`.

```typescript
getPromptStudioSpan(input: { projectId: string; spanId: string; viewerUserId: string; trace?: { authorization: Authorization; traceId: string; tenantId?: string; occurredAtMs?: number; }; }): Promise<unknown>;
```

#### `readTraceEditOverlayForViewer`

The trace's edit overlay as the viewer may see it; `overlay` is null when none exists.

```typescript
readTraceEditOverlayForViewer(input: { projectId: string; authorization: Authorization; traceId: string; viewerUserId: string; }): Promise<{ overlay: TraceEditOverlayDto | null }>;
```

#### `saveTraceEditOverlayAsViewer`

Saves the viewer's patch, carrying over edits their protections withheld from them.

```typescript
saveTraceEditOverlayAsViewer(input: { projectId: string; traceId: string; patch: TraceEditOverlayPatch; viewerUserId: string; }): Promise<TraceEditOverlayDto>;
```

#### `readTracesWithSpans`

```typescript
readTracesWithSpans(input: { projectId: string; traceIds: string[]; protections: unknown; occurredAt?: { from: number; to: number }; withEditOverlay?: boolean; /** One named trace may be answered from a copy read within the last minute, if unchanged. */ allowsRecentCopy?: boolean; }): Promise<Trace[]>;
```

#### `readTracesWithSpansPreview`

```typescript
readTracesWithSpansPreview(input: { projectId: string; traceIds: string[]; protections: unknown; withEditOverlay?: boolean; }): Promise<Trace[]>;
```

#### `readOrderedSpansForTrace`

```typescript
readOrderedSpansForTrace(input: { projectId: string; traceId: string; protections: unknown; }): Promise<Span[]>;
```

#### `readThreadTraces`

```typescript
readThreadTraces(input: { projectId: string; threadId: string; protections: unknown; }): Promise<Trace[]>;
```

#### `readThreadsTraces`

The named threads' newest traces. `maxTraces` is the ceiling across all of them together; `maxBytesPerThread` cuts each thread to its newest traces whose stored spans fit, weighed before any span is read, always keeping the newest.

```typescript
readThreadsTraces(input: { projectId: string; threadIds: string[]; protections: unknown; withEditOverlay?: boolean; maxTraces?: number; maxBytesPerThread?: number; }): Promise<Trace[]>;
```

#### `readThreadsTraceIds`

The newest trace ids of the named threads, one list per thread, oldest first. Reads the trace summaries' keys only: no content, so it needs no protections. `maxTraces` is the ceiling across all of the threads together.

```typescript
readThreadsTraceIds(input: { projectId: string; threadIds: string[]; maxTraces?: number; }): Promise<ThreadTraceIds[]>;
```

#### `readSampleTraces`

```typescript
readSampleTraces(input: { query: TraceLegacyListInput; protections: unknown; pageSize: number; }): Promise<Trace[]>;
```

#### `readPreconditionSampleTraces`

Main's `traces.getSampleTraces`: up to `expectedResults` sampled traces a check would run on, topped up with ones it would not while fewer than ten pass.

```typescript
readPreconditionSampleTraces(input: TracePreconditionSampleInput): Promise<(Trace & { passesPreconditions: boolean })[]>;
```

#### `readForViewer`

```typescript
readForViewer(input: { projectId: string; userId: string; traceIds: readonly string[]; }): Promise<Trace[]>;
```

#### `resolveViewerProtections`

The caller's read-time redactions for one project, resolved from who they are.

```typescript
resolveViewerProtections(input: { projectId: string; userId: string | null; /** The read's proof; its projects' policies fold in, strictest wins (ADR-177 decision 9). */ authorization?: Authorization; }): Promise<Protections>;
```

#### `resolveApiKeyProtections`

The same redactions for a REST credential: an API key reads the public branch of every content category, a project-bound access token (`user` principal) reads as its person. Costs are the credential's own `cost:view` grant; a legacy key (`null`) sees them.

```typescript
resolveApiKeyProtections(input: { projectId: string; principal: PrincipalRef | null; /** The read's proof, folded in for an access token as for its person (ADR-177 decision 9). */ authorization?: Authorization; }): Promise<Protections>;
```

#### `resolveAdminProtections`

The redactions for a system reader standing in for the project's Admins: a scenario run's judge reading its own run's trace (ADR-229). Content restricted to no one stays hidden.

```typescript
resolveAdminProtections(input: { projectId: string }): Promise<Protections>;
```

#### `hideRestrictedContent`

Trace text for a message whose reader is unknown (an alert, a scheduled report): what the project's privacy rules hide from an anonymous viewer reads as `marker`, the rest unchanged. A limit on any content category hides input, output, custom metadata and event details whole.

```typescript
hideRestrictedContent(input: { projectId: string; contents: readonly Content[]; marker: TraceOutgoingMarker; }): Promise<Content[]>;
```

#### `setTraceLabels`

Adds and removes platform labels on one trace for one source; idempotent.

```typescript
setTraceLabels(input: SetTraceLabelsInput): Promise<void>;
```

#### `findTraceLabels`

The platform labels one trace holds now, with who wrote each.

```typescript
findTraceLabels(input: { projectId: string; traceId: string }): Promise<TracePlatformLabel[]>;
```

#### `findExistingTraceIds`

```typescript
findExistingTraceIds(input: { projectId: string; traceIds: readonly string[]; }): Promise<string[]>;
```

#### `listTraceCandidates`

One page of the project's stored traces in the range, newest first.

```typescript
listTraceCandidates(input: TraceCandidatePageInput): Promise<TraceCandidate[]>;
```

#### `countTraceCandidates`

The range's distinct stored traces.

```typescript
countTraceCandidates(input: TraceCandidateRange): Promise<number>;
```

#### `findTraceCandidateSample`

A spread of the range's stored traces by the hash of their ids, for an estimate.

```typescript
findTraceCandidateSample(input: TraceCandidateSampleInput): Promise<TraceCandidate[]>;
```

#### `findThumbsDownTraceIds`

The traces whose latest vote in the range is a thumbs down, the latest vote first.

```typescript
findThumbsDownTraceIds(input: ThumbsDownTracesInput): Promise<string[]>;
```

#### `countLateTraces`

Traces that reached the project before `until` more than {@link LATE_TRACE_LIMIT_MS} after they started, counted from each moment of `since` (epoch ms), in the order asked.

```typescript
countLateTraces(input: LateTraceCountInput): Promise<number[]>;
```

#### `findLateArrivals`

Traces stored after a window holding their start was read, once per such window. Only those that arrived within {@link LATE_TRACE_LIMIT_MS} of their start. A summary rebuilt after the read is none when its trace arrived over a day before it.

```typescript
findLateArrivals(input: LateArrivalsInput): Promise<LateArrival[]>;
```

#### `findTraceCosts`

Each named trace's latest summary cost inside `occurredAt` (epoch ms); unknown ids absent.

```typescript
findTraceCosts(input: { projectId: string; traceIds: readonly string[]; occurredAt: { from: number; to: number }; }): Promise<TraceCost[]>;
```

#### `findTraceHeadlines`

Each named trace's latest name and duration, at most 50 ids; unknown or removed ids absent.

```typescript
findTraceHeadlines(input: TraceHeadlinesInput): Promise<TraceHeadline[]>;
```

#### `loadTraces`

```typescript
loadTraces(input: { userId: string; projectId: string; traceIds: readonly string[]; }): Promise<readonly Trace[]>;
```

#### `writeSuggestion`

```typescript
writeSuggestion(input: { projectId: string; traceId: string; target: TraceSuggestionTarget; text: string; userId: string; }): Promise<void>;
```

#### `recordAnnotation`

```typescript
recordAnnotation(input: TraceAnnotationMarker): Promise<void>;
```

#### `removeAnnotation`

```typescript
removeAnnotation(input: TraceAnnotationMarker): Promise<void>;
```

#### `isCodingAgentShapedSpan`

```typescript
isCodingAgentShapedSpan(span: Span): boolean;
```

#### `enrichSpansFromCodingAgentLogs`

The reader's own spans get their coding-agent log content; a braided span shows as stored.

```typescript
enrichSpansFromCodingAgentLogs(input: { projectId: string; traceId: string; spans: OwnedSpan[]; occurredAtMs?: number; }): Promise<OwnedSpan[]>;
```

#### `enrichSpanFromCodingAgentLogs`

```typescript
enrichSpanFromCodingAgentLogs(input: { span: Span; modelCallRefs: unknown; logRows: TraceLogRecordDto[]; }): Span;
```

#### `mapCodingAgentSummaryRows`

```typescript
mapCodingAgentSummaryRows(rows: SpanSummaryRow[]): unknown;
```

#### `getLogsByTraceId`

```typescript
getLogsByTraceId(input: { tenantId: string; traceId: string; occurredAtMs?: number; limit?: number; }): Promise< readonly { spanId: string; timeUnixMs: number; body: string; attributes: Record<string, string>; resourceAttributes: Record<string, string>; scopeName: string; scopeVersion: string | null; }[] >;
```

#### `readSpanSummaries`

```typescript
readSpanSummaries(input: { authorization: Authorization; traceId: string; occurredAtMs?: number; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<SpanSummaryRow[]>;
```

#### `readSpans`

```typescript
readSpans(input: { authorization: Authorization; traceId: string; occurredAtMs?: number; visibilityCutoffMs?: number | null; limit?: number; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<OwnedSpan[]>;
```

#### `readSpansPage`

```typescript
readSpansPage(input: { authorization: Authorization; traceId: string; limit: number; offset: number; occurredAtMs?: number; visibilityCutoffMs?: number | null; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<{ spans: OwnedSpan[]; total: number }>;
```

#### `readSpansSince`

```typescript
readSpansSince(input: { authorization: Authorization; traceId: string; sinceStartTimeMs: number; occurredAtMs?: number; visibilityCutoffMs?: number | null; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<OwnedSpan[]>;
```

#### `findSpan`

```typescript
findSpan(input: { authorization: Authorization; traceId: string; spanId: string; ownerProjectId?: string | undefined; occurredAtMs?: number; visibilityCutoffMs?: number | null; }): Promise<Span | null>;
```

#### `readSpanEvents`

```typescript
readSpanEvents(input: { authorization: Authorization; traceId: string; spanId: string; ownerProjectId?: string | undefined; occurredAtMs?: number; }): Promise<ElasticSearchEvent[]>;
```

#### `readLangwatchSignals`

```typescript
readLangwatchSignals(input: { authorization: Authorization; traceId: string; occurredAtMs?: number; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise< { spanId: string; signals: SpanLangwatchSignals["signals"]; ownerProjectId?: string }[] >;
```

#### `readSpanResources`

```typescript
readSpanResources(input: { authorization: Authorization; traceId: string; occurredAtMs?: number; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<SpanResourceInfo[]>;
```

#### `readSpansWithResources`

A trace's spans and their resource rows in one read, audited once for both.

```typescript
readSpansWithResources(input: { authorization: Authorization; traceId: string; occurredAtMs?: number; visibilityCutoffMs?: number | null; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<{ spans: OwnedSpan[]; resources: SpanResourceInfo[] }>;
```

#### `readTraceEvents`

```typescript
readTraceEvents(input: { authorization: Authorization; traceId: string; occurredAtMs?: number; /** `spans`: the trace view's read, where the proof's braids show owners' spans (ADR-201 §5). */ reads?: "spans" | "traces"; }): Promise<DerivedTraceEvent[]>;
```

#### `readTraceEventRollups`

```typescript
readTraceEventRollups(input: { authorization: Authorization; traceIds: string[]; timeRange: { from: number; to: number }; }): Promise<Record<string, TraceEventRollup>>;
```

#### `readSpanTreePage`

```typescript
readSpanTreePage(input: SpanTreeInput & { authorization: Authorization }): Promise<SpanTreePage>;
```

#### `readSpanTreeDelta`

```typescript
readSpanTreeDelta(input: SpanTreeDeltaInput & { authorization: Authorization }): Promise<SpanTreeNode[]>;
```

#### `readModelUsageStats`

```typescript
readModelUsageStats(input: { authorization: Authorization; fromMs: number; limit: number; }): Promise<ModelUsageStatsRow[]>;
```

#### `findModelSpend`

The project's most-spent models in the window, most spent first, at most `limit`.

```typescript
findModelSpend(input: { projectId: string; window: TraceModelSpendWindow; limit: number; }): Promise<TraceModelSpend[]>;
```

#### `getSpendSummary`

The project's deduped spend and token totals in the window.

```typescript
getSpendSummary(input: { projectId: string; window: TraceModelSpendWindow; }): Promise<TraceSpendSummary>;
```

#### `findTopModelsByRequests`

The project's most-used models by trace count in the window, most first, at most `limit`.

```typescript
findTopModelsByRequests(input: { projectId: string; window: TraceModelSpendWindow; limit: number; }): Promise<TraceModelRequests[]>;
```

#### `findDailySpend`

The project's spend per UTC day in the window, oldest first.

```typescript
findDailySpend(input: { projectId: string; window: TraceModelSpendWindow; }): Promise<TraceDailySpend[]>;
```

#### `findSpendByAttributeValue`

Per attribute value in `values`, the project's deduped spend and trace count in the window.

```typescript
findSpendByAttributeValue(input: { projectId: string; attributeKey: string; values: string[]; window: TraceModelSpendWindow; }): Promise<TraceAttributeValueSpend[]>;
```

#### `findAttributeUsageBuckets`

Traces with the attribute (or one of `values`) across `projectIds`, per value, model, day.

```typescript
findAttributeUsageBuckets(input: { projectIds: readonly string[]; attributeKey: string; window: TraceModelSpendWindow; values?: string[]; }): Promise<TraceAttributeUsageBucket[]>;
```

#### `findAttributedTraces`

Newest traces with the attribute across `projectIds`, at most `limit`; `model` is first.

```typescript
findAttributedTraces(input: { projectIds: readonly string[]; attributeKey: string; window: TraceModelSpendWindow; values?: string[]; model?: string; limit: number; }): Promise<TraceAttributedTrace[]>;
```

#### `getAttributedSpendComparison`

Current and previous window spend of the traces matching every attribute; distinct actors.

```typescript
getAttributedSpendComparison(input: { projectId: string; matches: readonly TraceAttributeMatch[]; actorKey: string; previousStartMs: number; currentStartMs: number; endMs: number; }): Promise<TraceAttributedSpendComparison>;
```

#### `findAttributedSpendByValue`

Spend per non-empty `valueKey` value of the matching traces, sorted and paged in the store.

```typescript
findAttributedSpendByValue(input: { projectId: string; matches: readonly TraceAttributeMatch[]; valueKey: string; window: TraceModelSpendWindow; sortBy: TraceAttributedSpendSort; sortDirection: "asc" | "desc"; limit: number; offset: number; }): Promise<TraceAttributedValueSpend[]>;
```

#### `findAttributedSpendComparisonByValue`

Per non-empty `valueKey` value, spend split at `currentStartMs`; unsorted.

```typescript
findAttributedSpendComparisonByValue(input: { projectId: string; matches: readonly TraceAttributeMatch[]; valueKey: string; previousStartMs: number; currentStartMs: number; endMs: number; }): Promise<TraceAttributedValueComparison[]>;
```

#### `findSpendByProjectAndValue`

Spend per (project, `valueKey` value) across one organisation's projects; unsorted.

```typescript
findSpendByProjectAndValue(input: { projectIds: readonly string[]; valueKey: string; window: TraceModelSpendWindow; }): Promise<TraceProjectValueSpend[]>;
```

#### `findDailyAttributedSpend`

Spend of the matching traces per UTC day and group value, oldest day first.

```typescript
findDailyAttributedSpend(input: { projectId: string; matches: readonly TraceAttributeMatch[]; groupBy: TraceDailySpendGroup; window: TraceModelSpendWindow; }): Promise<TraceDailyGroupSpend[]>;
```

#### `countAttributedTracesByValue`

Matching traces since `sinceMs`, counted per `valueKey` value that equals one of `values` or starts with one of `valuePrefixes`.

```typescript
countAttributedTracesByValue(input: { projectId: string; matches: readonly TraceAttributeMatch[]; valueKey: string; values: readonly string[]; valuePrefixes?: readonly string[]; sinceMs: number; }): Promise<{ value: string; count: number }[]>;
```

#### `findAttributedTracesBefore`

The newest matching traces before `beforeMs`, at most `limit`, with the asked attributes.

```typescript
findAttributedTracesBefore(input: { projectId: string; matches: readonly TraceAttributeMatch[]; attributeKeys: readonly string[]; beforeMs: number; limit: number; }): Promise<TraceAttributedTraceDetail[]>;
```

#### `getAttributedTraceRecency`

Matching trace counts since each of `countSinceMs`, and their newest occurrence ever.

```typescript
getAttributedTraceRecency(input: { projectId: string; matches: readonly TraceAttributeMatch[]; countSinceMs: readonly number[]; }): Promise<TraceAttributedRecency>;
```

#### `readRecentSpansByModels`

```typescript
readRecentSpansByModels(input: { authorization: Authorization; models: string[]; fromMs: number; perModelLimit: number; limit: number; }): Promise<ModelSpanSampleRow[]>;
```

#### `readEvaluations`

With a proof, one trace's evaluations from its member, for the viewer (ADR-177 block F).

```typescript
readEvaluations(input: | { projectId: string; traceIds: string[]; protections: unknown } | { projectId: string; traceId: string; tenantId?: string | undefined; authorization: Authorization; viewerUserId: string; }): Promise<Record<string, unknown[]>>;
```

#### `readTopicCounts`

```typescript
readTopicCounts(input: TraceLegacyListInput): Promise<unknown>;
```

#### `readCustomersAndLabels`

```typescript
readCustomersAndLabels(input: TraceLegacyListInput): Promise<unknown>;
```

#### `translateTraceFilter`

The trace query language's free-text filter, compiled to a parameterized ClickHouse WHERE fragment. Null for an empty query; throws `FilterParseError` on invalid syntax.

```typescript
translateTraceFilter(input: { query: string; tenantId: string; timeRange: { from: number; to: number }; /** The Instant Eval runs registered for the query's `eval` chips. */ evalRuns?: readonly ResolvedInstantEvalRun[]; /** The viewer's; under any content protection free text skips captured I/O. */ protections?: Protections; }): { sql: string; params: Record<string, unknown> } | null;
```

#### `translateLegacyFilters`

A legacy `filters` document compiled to parameterized ClickHouse conditions over `trace_summaries ts`; Trace owns the grammar because it owns the tables. `fenced` writes side-table subqueries for a statement read through a proof's fence (ADR-177).

```typescript
translateLegacyFilters(input: { filters: Readonly<Record<string, unknown>>; window?: { startDate?: number; endDate?: number }; fenced?: boolean; /** Lets a span-type filter read span_analytics where it is complete. */ spanAnalyticsFloor?: SpanAnalyticsFloor | null; }): { conditions: string[]; params: Record<string, unknown>; hasUnsupportedFilters: boolean };
```

#### `compileExplorerTraceFilter`

The Explorer's own filter: the query compiled, hidden origins left out unless the query (or `originNamed`) names one or the project is personal; `dateField` refuses a span/event clause on the `updated` axis; `traceIds`, the ids the read selects, bound the hidden-origin lookup.

```typescript
compileExplorerTraceFilter(input: { query: string; tenantId: string; timeRange: { from: number; to: number }; evalRuns?: readonly ResolvedInstantEvalRun[]; originNamed?: boolean; dateField?: TraceDateField; protections?: Protections; traceIds?: readonly string[]; }): Promise<{ sql: string; params: Record<string, unknown> }>;
```

#### `compileLangWatchQLTraceFilter`

The filter compiled against the LangWatchQL trace view, for a statement a caller runs; throws `FilterParseError` on syntax the language cannot read.

```typescript
compileLangWatchQLTraceFilter(input: { filter: string }): LangWatchQLTraceFilter;
```

#### `compileLangWatchQLTraceConditions`

The filter as a trace statement's WHERE conditions, one per top-level conjunct, values as literals; an evaluator group becomes an evaluations subquery (ADR-258).

```typescript
compileLangWatchQLTraceConditions(input: { filter: string }): LangWatchQLTraceConditions;
```

#### `translateLegacyFiltersToQuery`

A legacy `filters` document in the filter language, where its in-memory reading is equal.

```typescript
translateLegacyFiltersToQuery(input: { filters: Readonly<Record<string, unknown>>; }): LegacyFiltersQuery;
```

#### `sameTraceFilterTree`

Whether two filters are valid and parse to the same canonical tree, so the in-memory matcher answers the same for both on every trace (ADR-258).

```typescript
sameTraceFilterTree(input: { left: string; right: string }): boolean;
```

#### `findTraceIdsForFilter`

The trace ids a filter selects, newest first and capped: the predicate the Explorer's table shows. What an Instant Eval run started from the Explorer judges when its own dialect cannot compile the filter.

```typescript
findTraceIdsForFilter(input: { projectId: string; authorization: Authorization; filter: string; window: { from: number; to: number }; limit: number; }): Promise<readonly string[]>;
```

#### `extractTraceFreeTextTerms`

The query's positive bare-word terms, for a content (log-body) search.

```typescript
extractTraceFreeTextTerms(query: string): string[];
```

#### `readFieldNames`

```typescript
readFieldNames(input: { projectId: string; startDate: number; endDate: number; }): Promise<unknown>;
```

#### `findPromptStudioSpan`

```typescript
findPromptStudioSpan(input: { projectId: string; spanId: string; protections: unknown; }): Promise<unknown>;
```

#### `readTraceList`

```typescript
readTraceList(params: { authorization: Authorization; timeRange: { from: number; to: number }; sort: { columnId: string; direction: "asc" | "desc" }; page?: number; pageSize: number; cursor?: { sortValue: number; traceId: string }; filterWhere?: { sql: string; params: Record<string, unknown> }; visibilityCutoffMs?: number | null; /** Over-plan withholding: later rows are left out and counted on `withheld`. */ withholding?: TraceWithholding; }): Promise<TraceListPage>;
```

#### `readSessionGroups`

One page of the Sessions lens through the viewer's protections: content redacted and spend gated, with `codingAgent` left null for coding-agent, which serves the lens, to fill and gate.

```typescript
readSessionGroups(input: TraceSessionGroupsInput & { protections: Protections; authorization: Authorization }): Promise<TracesSessionsPage>;
```

#### `readFilteredFacets`

The sidebar's facets under the active query: descriptors counted in the window the list reads, each facet exempt from its own terms (ADR-139).

```typescript
readFilteredFacets(input: { projectId: string; timeRange: { from: number; to: number; live?: boolean }; query: string; evalRuns?: readonly ResolvedInstantEvalRun[]; authorization: Authorization; protections?: Protections; }): Promise<unknown>;
```

#### `readNewCount`

```typescript
readNewCount(params: unknown): Promise<number>;
```

#### `readSuggestions`

```typescript
readSuggestions(params: unknown): Promise<string[]>;
```

#### `readDiscover`

```typescript
readDiscover(params: { authorization: Authorization; timeRange: { from: number; to: number; live?: boolean }; }): Promise<DiscoverResult>;
```

#### `readFacetValues`

With `protections`, a facet the viewer may not list answers no values.

```typescript
readFacetValues(params: { authorization: Authorization; timeRange: { from: number; to: number }; facetKey: string; prefix?: string; limit: number; offset: number; protections?: Protections; }): Promise<FacetValuesResult>;
```

#### `aiQuery`

A sentence to a trace query, on the project's `traces.ai_search` model.

```typescript
aiQuery(input: { projectId: string; authorization: Authorization; protections: Protections; prompt: string; timeRange: { from: number; to: number }; }): Promise<AiQueryResult>;
```

#### `aiAction`

A sentence to an applied query or a new lens.

```typescript
aiAction(input: { projectId: string; authorization: Authorization; protections: Protections; prompt: string; timeRange: { from: number; to: number }; }): Promise<AiActionResult>;
```

#### `routeSearch`

Enter on a sentence: a filter, a judgement, a phrase or the assistant.

```typescript
routeSearch(input: RouteSearchInput & { authorization: Authorization; protections: Protections }): Promise<RouteSearchResult>;
```

#### `authorizationForTrace`

The proof narrowed to the member holding the trace; an unreadable member is not found.

```typescript
authorizationForTrace(input: { authorization: Authorization; traceId: string; tenantId?: string | undefined; }): Promise<Authorization>;
```

#### `readTraceSummary`

```typescript
readTraceSummary(input: { authorization: Authorization; traceId: string; /** The member the header named; narrows an aggregate's proof (ADR-177 block F). */ tenantId?: string | undefined; occurredAtMs?: number; visibilityCutoffMs?: number | null; /** Refuses a summary the over-plan cutoff withholds (`trace_withheld_over_plan`). */ withholding?: TraceWithholding; full?: boolean; }): Promise<unknown>;
```

#### `assertTraceNotWithheld`

Throws `trace_withheld_over_plan` when the viewer's plan withholds this trace.

```typescript
assertTraceNotWithheld(input: { authorization: Authorization; traceId: string; tenantId?: string | undefined; occurredAtMs?: number; protections: Protections; }): Promise<void>;
```

#### `isTraceWindowRedacted`

```typescript
isTraceWindowRedacted(input: { authorization: Authorization; traceId: string; visibilityCutoffMs: number | null | undefined; }): Promise<boolean>;
```

#### `readTraceLogRecords`

```typescript
readTraceLogRecords(input: { projectId: string; traceId: string; occurredAtMs?: number; limit?: number; }): Promise<TraceLogRecordDto[]>;
```

#### `changeTraceName`

```typescript
changeTraceName(input: { projectId: string; traceId: string; newName: string; occurredAt?: number }, by: { id: string }): Promise<unknown>;
```

#### `findTraceEditOverlay`

```typescript
findTraceEditOverlay(input: { projectId: string; traceId: string; }): Promise<TraceEditOverlayDto | null>;
```

#### `saveTraceEditOverlay`

```typescript
saveTraceEditOverlay(input: { projectId: string; traceId: string; patch: TraceEditOverlayPatch }, by: { id: string }): Promise<TraceEditOverlayDto>;
```

#### `deleteTraceEditOverlay`

```typescript
deleteTraceEditOverlay(input: { projectId: string; traceId: string }): Promise<void>;
```

#### `readEvaluationRuns`

With a proof, the trace member's runs, content gated for the viewer (ADR-177 block F).

```typescript
readEvaluationRuns(input: | { tenantId: string; traceId: string } | { projectId: string; traceId: string; tenantId?: string | undefined; authorization: Authorization; viewerUserId: string; }): Promise<unknown>;
```

#### `readInstantEvalResults`

The trace member's kept Instant Evals results, asked of instant-eval over the trace's time window (ADR-189 section 3); empty where its flag is off or no member holds the trace.

```typescript
readInstantEvalResults(input: { projectId: string; traceId: string; tenantId?: string | undefined; occurredFrom: number; occurredUntil: number; authorization: Authorization; viewerUserId: string; }): Promise<InstantEvalTraceResultWire[]>;
```

#### `readCodingAgentTranscript`

The transcript through the viewer's own protections; `codingAgents.transcript` reads it.

```typescript
readCodingAgentTranscript(input: { projectId: string; traceId: string; occurredAtMs?: number | undefined; viewerUserId: string; authorization?: Authorization; }): Promise<unknown>;
```

#### `readTraceTranscript`

Main's `GET /api/traces/:traceId/transcript`: the key's protections, the trace by id or prefix, then its transcript.

```typescript
readTraceTranscript(input: { projectId: string; traceId: string; principal: PrincipalRef | null; }): Promise<unknown>;
```

#### `updateTraceMetadata`

Main's `PATCH /api/traces/:traceId/metadata`: one synthetic span carrying the metadata, recorded through the collector's ingress command. Refuses by name where no recorder is.

```typescript
updateTraceMetadata(input: { projectId: string; traceId: string; metadata: TraceMetadataUpdate; }): Promise<void>;
```

#### `streamExportProgress`

One export's progress frames from the tenant broadcast, ending at `done` or `error`.

```typescript
streamExportProgress(input: { projectId: string; exportId: string; signal?: AbortSignal | undefined; }): AsyncGenerator<ExportProgressEvent>;
```

#### `resolveShareForViewer`

```typescript
resolveShareForViewer(input: { token: string; viewer: unknown; viewerKey?: string; }): Promise<unknown>;
```

#### `readCachedSharePayload`

```typescript
readCachedSharePayload(input: { token: string; protections: unknown }): Promise<unknown>;
```

#### `writeCachedSharePayload`

```typescript
writeCachedSharePayload(input: { token: string; protections: unknown; payload: unknown; }): Promise<void>;
```

#### `findProject`

```typescript
findProject(projectId: string): Promise<unknown>;
```

#### `getSharedTrace`

The anonymous share page's whole payload for one token (port of main's `sharedTrace.get`, ADR-057). `viewerUserId` is the signed-in caller, if any.

```typescript
getSharedTrace(input: { token: string; viewerUserId: string | null; clientIp: string | null; userAgent: string | null; }): Promise<SharedTraceDto>;
```

#### `findExplorerEvalRuns`

The runs a query's `eval` chips claim, checked against the project and dated for the compiler. A claim the project does not own is dropped, so the chip behind it stays pending and selects no rows.

```typescript
findExplorerEvalRuns(input: { projectId: string; evalRuns?: Readonly<Record<string, InstantEvalRunReference>>; }): Promise<readonly ResolvedInstantEvalRun[]>;
```

#### `platformUrl`

The platform's own address for one trace resource, built from the project's slug and the path the caller already resolved.

```typescript
platformUrl(input: { projectSlug: string; path: string }): string;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<TraceUsageCount>;
```

#### `classifyClaudeCall`

```typescript
classifyClaudeCall(input: ClassifyClaudeCallInput): ClassifyClaudeCallResult;
```

#### `deriveClaudeResponseContent`

```typescript
deriveClaudeResponseContent(input: DeriveClaudeResponseContentInput): DeriveClaudeResponseContentResult;
```

#### `canonicalizeLogRecord`

Lifts a log record's attributes into Trace's canonical names.

```typescript
canonicalizeLogRecord(input: CanonicalizeLogRecordInput): CanonicalizeLogRecordResult;
```

#### `canonicalizeSpanAttributes`

Lifts a decoded span's attributes and events into Trace's canonical names, as ingest does.

```typescript
canonicalizeSpanAttributes(input: CanonicalizeSpanAttributesInput): CanonicalizeSpanAttributesResult;
```

#### `extractLogRecordIO`

A log record's input and output, each cut to Trace's 64 KiB projection preview.

```typescript
extractLogRecordIO(input: LogRecordReceivedEventData): { input: string | null; output: string | null; outputDeclared: boolean; truncated: boolean; };
```

#### `recordLogContributions`

Sends trace_processing's recordLogContribution batch; refuses where none is registered.

```typescript
recordLogContributions(input: readonly LogTraceContribution[]): Promise<void>;
```

#### `recordMetricCorrelations`

Sends trace_processing's recordMetricCorrelation batch; refuses where none is registered.

```typescript
recordMetricCorrelations(input: readonly RecordMetricCorrelationCommandData[]): Promise<void>;
```

#### `assignTopic`

Sends trace_processing's assignTopic command; refuses where this process registered none.

```typescript
assignTopic(input: AssignTopicCommandData): Promise<void>;
```

#### `assignEvaluationTopic`

Labels one trace with a topic its project's default topic evaluation found (ADR-266).

```typescript
assignEvaluationTopic(input: AssignEvaluationTopicInput): Promise<void>;
```

#### `deriveScenarioRoleMetrics`

```typescript
deriveScenarioRoleMetrics(input: ScenarioRoleMetricsInput): Promise<ScenarioRoleMetrics>;
```

#### `matchesFilterQuery`

A saved query against one folded trace, in memory; fails closed on anything it cannot read.

```typescript
matchesFilterQuery(input: { query: string; foldState: TraceSummaryData; evaluations: TraceQueryEvaluationRun[] | null; events: DerivedTraceEvent[] | null; /** The trace's spans; absent or null, span fields fail closed. */ spans?: TraceQuerySpanRow[] | null; }): boolean;
```

#### `matchesTraceFilters`

A trigger's legacy trace filters against one folded trace; evaluation fields fail closed.

```typescript
matchesTraceFilters(input: { filters: Readonly<Record<string, unknown>>; foldState: TraceSummaryData; events: DerivedTraceEvent[] | null; }): boolean;
```

#### `readTopicClusteringCounts`

```typescript
readTopicClusteringCounts(input: { projectId: string }): Promise<TraceTopicClusteringCounts>;
```

#### `readTopicClusteringPage`

```typescript
readTopicClusteringPage(input: TraceTopicClusteringPageInput): Promise<TraceTopicClusteringPage>;
```

#### `readTopicLabelCounts`

Ids and counts only (ADR-202): hot-tier conversations by how their topic label resolves.

```typescript
readTopicLabelCounts(input: TraceTopicLabelCountsInput): Promise<TraceTopicLabelCounts>;
```

#### `readTopicAssignmentPage`

Ids only (ADR-202): the traces that carry a topic, newest first, for the topic move.

```typescript
readTopicAssignmentPage(input: TraceTopicAssignmentPageInput): Promise<TraceTopicAssignmentPage>;
```

#### `readConversationPresence`

Whether the traces in `[occurredSinceMs, occurredBeforeMs)` carry conversation ids.

```typescript
readConversationPresence(input: { projectId: string; occurredSinceMs: number; occurredBeforeMs: number; }): Promise<TraceConversationPresence>;
```

#### `countTracesInLastDay`

The project's distinct traces over the last 24 hours.

```typescript
countTracesInLastDay(input: { projectId: string }): Promise<number>;
```

#### `countIngestionByProject`

A staff investigation's ingestion figures (ADR-202): one row per asked project, zeros when nothing arrived in `[since, until)` (epoch ms). Refusals are counted per UTC day, so a range takes every day it touches. The projects are one organization's, read as one set.

```typescript
countIngestionByProject(input: { projectIds: string[]; since: number; until: number; }): Promise<TraceIngestionCount[]>;
```

#### `countStoredSpanContent`

One project's stored Claude Code spans that hold a field of a dropped category under a name of Claude Code's own, for staff (ADR-202). Reads attribute names, never a value.

```typescript
countStoredSpanContent(input: StoredSpanContentQuery): Promise<StoredSpanContentCount>;
```

#### `findTracePresence`

Whether a trace id is stored in the project, with counts and arrival times only (ADR-202).

```typescript
findTracePresence(input: { projectId: string; traceId: string }): Promise<TracePresence[]>;
```

#### `findTraceStartTimes`

A staff investigation's trace start times (ADR-202, ADR-087): each named trace's latest summary `EarliestSpanStartMs`, or `OccurredAt` on a pre-anchor row or a trace with no span yet. The window `occurredAt` is matched on `OccurredAt`; unknown ids are absent.

```typescript
findTraceStartTimes(input: { projectId: string; traceIds: readonly string[]; occurredAt: { from: number; to: number }; }): Promise<TraceStartTime[]>;
```

#### `hasTraceWithAttribute`

Whether any trace carrying `attribute` landed for the project at or after `sinceMs`.

```typescript
hasTraceWithAttribute(input: { projectId: string; sinceMs: number; attribute: TraceAttributeMatch; }): Promise<boolean>;
```

#### `findTraceCountsByAttribute`

Rows carrying `attribute` since `sinceMs`, counted per `groupByKey` value, most first.

```typescript
findTraceCountsByAttribute(input: { projectId: string; sinceMs: number; attribute: TraceAttributeMatch; groupByKey: string; }): Promise<{ value: string; count: number }[]>;
```

#### `findAgentsSeen`

Distinct `gen_ai.agent.name` values in the project's spans since `sinceMs`, busiest first.

```typescript
findAgentsSeen(input: { projectId: string; sinceMs: number; limit: number; }): Promise<TraceAgentSeen[]>;
```

## REST transport

### `collectorRest`

|             |                                        |
| ----------- | -------------------------------------- |
| Declared at | `src/transport/collector.rest.ts:300`  |
| Base URL    | none: each route's path is its address |
| Addressing  | literal                                |
| Credential  | project                                |

#### `POST /api/collector` · `collectTrace`

Public: Trace collection API key resolved in-handler, so the refusal carries the credential chain's own body; the route itself is gated on traces:create. Hidden from the OpenAPI document. Declared at `src/transport/collector.rest.ts:306`.

Answers at `/api/collector`.

```typescript
// Body: inline, src/transport/collector.rest.ts:309
type Body = Record<string, unknown>;
// Response: inline, src/transport/collector.rest.ts:317
type Response = unknown;
```

### `otlpIngestRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/otlp-ingest.rest.ts:263` |
| Base URL    | none: each route's path is its address  |
| Addressing  | literal                                 |
| Credential  | otlp_ingest                             |

#### `POST /api/otel/v1/traces` · `ingestOtlpTraces`

Authenticated: the OTLP ingest door's resolved key is the whole gate, as on main. Credential `otlp_ingest`. Hidden from the OpenAPI document. Declared at `src/transport/otlp-ingest.rest.ts:269`.

Answers at `/api/otel/v1/traces`.

```typescript
// Rawbody: "bytes" (inline, src/transport/otlp-ingest.rest.ts:273)
// Response: inline, src/transport/otlp-ingest.rest.ts:276
type Response = unknown;
```

### `traceExportRest`

|             |                                         |
| ----------- | --------------------------------------- |
| Declared at | `src/transport/trace-export.rest.ts:25` |
| Base URL    | none: each route's path is its address  |
| Addressing  | literal                                 |
| Credential  | browser                                 |

#### `POST /api/export/traces/download` · `downloadTraceExport`

Permission `traces:view`. Hidden from the OpenAPI document. Declared at `src/transport/trace-export.rest.ts:30`.

Answers at `/api/export/traces/download`.

```typescript
type Body = z.infer<typeof traceExportRequestSchema>; // ../contract/src/features/export/trace-export.vocabulary.ts:87
// Response: inline, src/transport/trace-export.rest.ts:36
type Response = unknown;
```

### `traceImportRest`

|             |                                                  |
| ----------- | ------------------------------------------------ |
| Declared at | `src/transport/trace-import.rest.ts:32`          |
| Base URL    | `/api/trace-import`, twin `/api/v1/trace-import` |
| Addressing  | dated                                            |
| Credential  | project                                          |
| Versions    | `2026-08-07`                                     |

#### `GET /` · `getTraceImportSettings`

Read the trace import settings

Permission `traces:create`. Declared at `src/transport/trace-import.rest.ts:37`.

Answers at `/api/trace-import`, `/api/v1/trace-import`; also, undocumented, `/api/trace-import/2026-08-07`, `/api/v1/trace-import/2026-08-07`, `/api/trace-import/latest`, `/api/v1/trace-import/latest`.

```typescript
// Response: traceImportSettingsSchema, ../contract/src/trace-import/index.ts:170
interface Response {
  project_id: string;
  max_past_days: number;
  retention_days: number;
  max_traces: number;
  max_body_bytes: number;
}
```

#### `POST /` · `importTraces`

Import old traces

Permission `traces:create`. Declared at `src/transport/trace-import.rest.ts:55`.

Answers at `/api/trace-import`, `/api/v1/trace-import`; also, undocumented, `/api/trace-import/2026-08-07`, `/api/v1/trace-import/2026-08-07`, `/api/trace-import/latest`, `/api/v1/trace-import/latest`.

```typescript
// Body: traceImportBodySchema, ../contract/src/trace-import/index.ts:129
interface Body {
  traces: Record<string, unknown>[];
}
// Response: traceImportResponseSchema, ../contract/src/trace-import/index.ts:153
interface Response {
  results: {
    trace_id: string;
    status: "imported" | "rejected" | "failed" | "over_limit";
    counted: boolean;
    error?: string;
  }[];
}
```

### `traceLegacyRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/trace-legacy.rest.ts:375` |
| Base URL    | none: each route's path is its address   |
| Addressing  | literal                                  |
| Credential  | project                                  |

#### `GET /api/trace/:id` · `getLegacyTrace`

Returns single trace details based on the ID supplied

Permission `traces:view`. Declared at `src/transport/trace-legacy.rest.ts:382`.

Answers at `/api/trace/:id`.

```typescript
// Params: traceLegacyIdParamsSchema, ../contract/src/trace-rest.schemas.ts:159
interface Params {
  id: string;
}
// Query: traceFormatQuerySchema, ../contract/src/trace-rest.schemas.ts:254
interface Query {
  format?: string;
  llmMode?: string;
}
// Response: inline, src/transport/trace-legacy.rest.ts:387
type Response = unknown;
```

#### `POST /api/trace/:id/share` · `shareLegacyTrace`

Returns a public path for a trace

Permission `traces:share`. Declared at `src/transport/trace-legacy.rest.ts:407`.

Answers at `/api/trace/:id/share`.

```typescript
type Params = z.infer<typeof traceLegacyIdParamsSchema>; // ../contract/src/trace-rest.schemas.ts:159
// Response: inline, src/transport/trace-legacy.rest.ts:412
type Response = unknown;
```

#### `POST /api/trace/:id/unshare` · `unshareLegacyTrace`

Deletes a public path for a trace

Permission `traces:share`. Declared at `src/transport/trace-legacy.rest.ts:428`.

Answers at `/api/trace/:id/unshare`.

```typescript
type Params = z.infer<typeof traceLegacyIdParamsSchema>; // ../contract/src/trace-rest.schemas.ts:159
// Response: inline, src/transport/trace-legacy.rest.ts:433
type Response = unknown;
```

#### `POST /api/trace/search` · `searchLegacyTraces`

Search traces

Permission `traces:view`. Declared at `src/transport/trace-legacy.rest.ts:452`.

Answers at `/api/trace/search`.

```typescript
// Body: inline, src/transport/trace-legacy.rest.ts:455
type Body = Record<string, unknown>;
// Response: inline, src/transport/trace-legacy.rest.ts:459
type Response = unknown;
```

#### `GET /api/thread/:threadId` · `getLegacyThread`

Permission `traces:view`. Hidden from the OpenAPI document. Declared at `src/transport/trace-legacy.rest.ts:481`.

Answers at `/api/thread/:threadId`.

```typescript
// Params: traceLegacyThreadParamsSchema, ../contract/src/trace-rest.schemas.ts:169
interface Params {
  threadId: string;
}
// Response: inline, src/transport/trace-legacy.rest.ts:485
type Response = unknown;
```

### `router`

|             |                                      |
| ----------- | ------------------------------------ |
| Declared at | `src/transport/traces.rest.ts:308`   |
| Base URL    | `/api/traces`, twin `/api/v1/traces` |
| Addressing  | dated                                |
| Credential  | project                              |
| Versions    | `2026-08-07`                         |

#### `POST /search` · `searchTraces`

Search traces for a project

Permission `traces:view`. Declared at `src/transport/traces.rest.ts:312`.

Answers at `/api/traces/search`, `/api/v1/traces/search`; also, undocumented, `/api/traces/2026-08-07/search`, `/api/v1/traces/2026-08-07/search`, `/api/traces/latest/search`, `/api/v1/traces/latest/search`.

```typescript
type Body = z.infer<typeof traceSearchBodySchema>; // ../contract/src/trace-rest.schemas.ts:131
// Response: inline, src/transport/traces.rest.ts:317
type Response = unknown;
```

#### `GET /settle-settings` · `getTraceSettleSettings`

Recommended trace wait for a scenario judge

Permission `traces:view`. Declared at `src/transport/traces.rest.ts:339`.

Answers at `/api/traces/settle-settings`, `/api/v1/traces/settle-settings`; also, undocumented, `/api/traces/2026-08-07/settle-settings`, `/api/v1/traces/2026-08-07/settle-settings`, `/api/traces/latest/settle-settings`, `/api/v1/traces/latest/settle-settings`.

```typescript
// Response: traceSettleSettingsSchema, ../contract/src/trace.queries.ts:76
interface Response {
  waitTimeoutMs: number;
  waitExtensionMs: number;
  quietPeriodMs: number;
}
```

#### `GET /facets` · `getTraceFacets`

Discover what the trace filter fields hold

Permission `traces:view`. Declared at `src/transport/traces.rest.ts:363`.

Answers at `/api/traces/facets`, `/api/v1/traces/facets`; also, undocumented, `/api/traces/2026-08-07/facets`, `/api/v1/traces/2026-08-07/facets`, `/api/traces/latest/facets`, `/api/v1/traces/latest/facets`.

```typescript
// Query: traceFacetsQuerySchema, ../contract/src/trace-rest.schemas.ts:430
interface Query {
  field?: string;
  prefix?: string;
  limit?: number;
  offset?: number;
  startDate?: string;
  endDate?: string;
}
// Response: traceFacetsResponseSchema, ../contract/src/trace-rest.schemas.ts:455
type Response = Record<string, unknown>;
```

#### `GET /:traceId/transcript` · `getTraceTranscript`

Derived coding-agent transcript for a trace: what the agent did, in order, with per-call token and cost economics. Empty entries for traces without coding-agent content.

Permission `traces:view`. Declared at `src/transport/traces.rest.ts:396`.

Answers at `/api/traces/:traceId/transcript`, `/api/v1/traces/:traceId/transcript`; also, undocumented, `/api/traces/2026-08-07/:traceId/transcript`, `/api/v1/traces/2026-08-07/:traceId/transcript`, `/api/traces/latest/:traceId/transcript`, `/api/v1/traces/latest/:traceId/transcript`.

```typescript
// Params: traceIdParamsSchema, ../contract/src/trace-rest.schemas.ts:244
interface Params {
  traceId: string;
}
type Response = z.infer<typeof transcriptRestResponseSchema>; // ../contract/src/trace-rest.schemas.ts:319
```

#### `PATCH /:traceId/metadata` · `updateTraceMetadata`

Update metadata on a trace after creation. Inserts a synthetic span carrying the new attributes through the standard ingestion pipeline. New keys are added, existing keys are updated, missing keys are preserved. Labels replace entirely.

Permission `traces:update`. Declared at `src/transport/traces.rest.ts:435`.

Answers at `/api/traces/:traceId/metadata`, `/api/v1/traces/:traceId/metadata`; also, undocumented, `/api/traces/2026-08-07/:traceId/metadata`, `/api/v1/traces/2026-08-07/:traceId/metadata`, `/api/traces/latest/:traceId/metadata`, `/api/v1/traces/latest/:traceId/metadata`.

```typescript
type Params = z.infer<typeof traceIdParamsSchema>; // ../contract/src/trace-rest.schemas.ts:244
// Body: traceMetadataBodySchema, ../contract/src/trace-rest.schemas.ts:289
interface Body {
  metadata: Record<string, string | number | boolean | string[] | Record<string, unknown>>;
}
// Response: traceMetadataResponseSchema, ../contract/src/trace-rest.schemas.ts:261
interface Response {
  traceId: string;
}
```

#### `GET /:traceId` · `getTrace`

Get a single trace by ID.

Permission `traces:view`. Declared at `src/transport/traces.rest.ts:461`.

Answers at `/api/traces/:traceId`, `/api/v1/traces/:traceId`; also, undocumented, `/api/traces/2026-08-07/:traceId`, `/api/v1/traces/2026-08-07/:traceId`, `/api/traces/latest/:traceId`, `/api/v1/traces/latest/:traceId`.

```typescript
type Params = z.infer<typeof traceIdParamsSchema>; // ../contract/src/trace-rest.schemas.ts:244
type Query = z.infer<typeof traceFormatQuerySchema>; // ../contract/src/trace-rest.schemas.ts:254
// Response: traceDetailResponseSchema, ../contract/src/trace-rest.schemas.ts:121
type Response = Record<string, unknown>;
```

### `trackedEventRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/tracked-event.rest.ts:43` |
| Base URL    | `/api/events`, twin `/api/v1/events`     |
| Addressing  | dated                                    |
| Credential  | project                                  |
| Versions    | `2026-08-07`                             |

#### `POST /track` · `trackEvent`

Record a user event

Permission `traces:create`. Declared at `src/transport/tracked-event.rest.ts:48`.

Answers at `/api/events/track`, `/api/v1/events/track`; also, undocumented, `/api/events/2026-08-07/track`, `/api/v1/events/2026-08-07/track`, `/api/events/latest/track`, `/api/v1/events/latest/track`.

```typescript
// Rawbody: "text" (inline, src/transport/tracked-event.rest.ts:51)
// Response: trackEventResponseSchema, ../contract/src/trace-rest.schemas.ts:298
interface Response {
  message: "Event tracked";
}
```

### `trackedEventLegacyPathRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/tracked-event.rest.ts:84` |
| Base URL    | none: each route's path is its address   |
| Addressing  | literal                                  |
| Credential  | project                                  |

#### `POST /api/track_event` · `trackEventLegacyAlias`

Track an event (legacy path)

Permission `traces:create`. Declared at `src/transport/tracked-event.rest.ts:89`.

Answers at `/api/track_event`.

```typescript
// Rawbody: "text" (inline, src/transport/tracked-event.rest.ts:92)
type Response = z.infer<typeof trackEventResponseSchema>; // ../contract/src/trace-rest.schemas.ts:298
```

## tRPC transport

### `export`

Contract `../contract/src/features/export/export-progress.trpc.ts:25`, router `src/transport/export-progress.trpc.ts:6`.

| Procedure                            | Kind         | Gate                        | Input                       | Output                      |
| ------------------------------------ | ------------ | --------------------------- | --------------------------- | --------------------------- |
| `export.onExportProgress`            | subscription | Permission `traces:view`    | `exportProgressInputSchema` | `exportProgressEventSchema` |
| `export.onScenarioRunExportProgress` | subscription | Permission `scenarios:view` | `exportProgressInputSchema` | `exportProgressEventSchema` |

```typescript
// export.onExportProgress
// Input: exportProgressInputSchema, ../contract/src/features/export/export-progress.trpc.ts:19
interface Input {
  projectId: string;
  exportId: string;
}
// Output: exportProgressEventSchema, ../contract/src/features/export/export-progress.trpc.ts:16
interface Output {
  exportId: string;
  type: "progress" | "done" | "error";
  exported?: number;
  total?: number;
  message?: string;
}

// export.onScenarioRunExportProgress
type Input = z.infer<typeof exportProgressInputSchema>; // ../contract/src/features/export/export-progress.trpc.ts:19
type Output = z.infer<typeof exportProgressEventSchema>; // ../contract/src/features/export/export-progress.trpc.ts:16
```

### `sharedTrace`

Contract `../contract/src/traces.trpc.ts:707`, router `src/transport/shared-trace.trpc.ts:30`.

| Procedure         | Kind  | Gate                                                                                                                                                | Input                       | Output                 |
| ----------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------- |
| `sharedTrace.get` | query | Public: the share token in the input is the whole authorization; audience, expiry, view cap and the kill switch are checked on every read (ADR-057) | `sharedTraceGetInputSchema` | `sharedTraceDtoSchema` |

```typescript
// sharedTrace.get
// Input: sharedTraceGetInputSchema, ../contract/src/traces.trpc.ts:705
interface Input {
  token: string;
}
type Output = z.infer<typeof sharedTraceDtoSchema>; // ../contract/src/trace-share.schemas.ts:221
```

### `spans`

Contract `../contract/src/traces.trpc.ts:716`, router `src/transport/spans.trpc.ts:10`.

| Procedure                  | Kind  | Gate                     | Input              | Output                   |
| -------------------------- | ----- | ------------------------ | ------------------ | ------------------------ |
| `spans.getAllForTrace`     | query | Permission `traces:view` | `traceScopeSchema` | `spansForTraceSchema`    |
| `spans.getForPromptStudio` | query | Permission `traces:view` | inline             | `promptStudioSpanSchema` |

```typescript
// spans.getAllForTrace
// Input: traceScopeSchema, ../contract/src/traces.trpc.ts:160
interface Input {
  projectId: string;
  traceId: string;
}
type Output = z.infer<typeof spansForTraceSchema>; // ../contract/src/trace.responses.ts:63

// spans.getForPromptStudio
// Input: inline, ../contract/src/traces.trpc.ts:723
interface Input {
  projectId: string;
  spanId: string;
  traceId?: string;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof promptStudioSpanSchema>; // ../contract/src/trace.responses.ts:102
```

### `traceEditOverlay`

Contract `../contract/src/features/edit-overlay/trace-edit-overlay.trpc.ts:19`, router `src/transport/trace-edit-overlay.trpc.ts:12`.

| Procedure                       | Kind     | Gate                            | Input               | Output                         |
| ------------------------------- | -------- | ------------------------------- | ------------------- | ------------------------------ |
| `traceEditOverlay.getByTraceId` | query    | Permission `traces:view`        | `traceScopeSchema`  | `traceEditOverlayOrNullSchema` |
| `traceEditOverlay.upsert`       | mutation | Permission `annotations:update` | `upsertInputSchema` | `traceEditOverlayDtoSchema`    |
| `traceEditOverlay.delete`       | mutation | Permission `annotations:update` | `traceScopeSchema`  | –                              |

```typescript
// traceEditOverlay.getByTraceId
// Input: traceScopeSchema, ../contract/src/features/edit-overlay/trace-edit-overlay.trpc.ts:12
interface Input {
  projectId: string;
  traceId: string;
}
type Output = z.infer<typeof traceEditOverlayOrNullSchema>; // ../contract/src/trace.responses.ts:58

// traceEditOverlay.upsert
type Input = z.infer<typeof upsertInputSchema>; // ../contract/src/features/edit-overlay/trace-edit-overlay.trpc.ts:14
type Output = z.infer<typeof traceEditOverlayDtoSchema>; // ../contract/src/trace.responses.ts:50

// traceEditOverlay.delete
type Input = z.infer<typeof traceScopeSchema>; // ../contract/src/features/edit-overlay/trace-edit-overlay.trpc.ts:12
```

### `traceRemoval`

Contract `../contract/src/traces.trpc.ts:752`, router `src/transport/trace-removal.trpc.ts:19`.

| Procedure                          | Kind     | Gate                                                                                                                                                                                                                                                                                        | Input                            | Output                       |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------- |
| `traceRemoval.archive`             | mutation | Permission `traces:delete`                                                                                                                                                                                                                                                                  | `traceSelectionInputSchema`      | `traceArchiveResultSchema`   |
| `traceRemoval.restore`             | mutation | Permission `traces:delete`                                                                                                                                                                                                                                                                  | `traceSelectionInputSchema`      | `traceRestoreResultSchema`   |
| `traceRemoval.requestErasure`      | mutation | Permission `traces:delete`                                                                                                                                                                                                                                                                  | `traceErasureInputSchema`        | `traceErasureFiledSchema`    |
| `traceRemoval.listTracesByUser`    | query    | Service-authorized: traces:delete; a person's traces span every project of the organization, so the application keeps only the projects where the caller holds traces:delete and refuses as forbidden when none is left; nothing is hidden or deleted                                       | `tracesByUserInputSchema`        | `tracesByUserSchema`         |
| `traceRemoval.requestUserErasure`  | mutation | Service-authorized: traces:delete; a person's traces span every project of the organization, so the application keeps only the projects where the caller holds traces:delete and refuses as forbidden when none is left; projects the caller named outside that set are left out            | `userErasureInputSchema`         | `traceErasureFiledSchema`    |
| `traceRemoval.listErasureRequests` | query    | Service-authorized: traces:delete; a person's traces span every project of the organization, so the application keeps only the projects where the caller holds traces:delete and refuses as forbidden when none is left; only requests touching one of those projects are listed            | `erasureOrganizationInputSchema` | `erasureRequestListSchema`   |
| `traceRemoval.getErasureRequest`   | query    | Service-authorized: traces:delete; a person's traces span every project of the organization, so the application keeps only the projects where the caller holds traces:delete and refuses as forbidden when none is left; a request touching none of those projects is answered as not found | `erasureRequestInputSchema`      | `erasureRequestDetailSchema` |
| `traceRemoval.retryErasure`        | mutation | Service-authorized: traces:delete; a person's traces span every project of the organization, so the application keeps only the projects where the caller holds traces:delete and refuses as forbidden when none is left; a request touching none of those projects is answered as not found | `erasureRequestInputSchema`      | `erasureRetryResultSchema`   |
| `traceRemoval.removalState`        | query    | Permission `traces:view`                                                                                                                                                                                                                                                                    | `traceRemovalStateInputSchema`   | `traceRemovalStateSchema`    |

```typescript
// traceRemoval.archive
// Input: traceSelectionInputSchema, ../contract/src/trace.ts:127
interface Input {
  projectId: string;
  traceIds: string[];
}
// Output: traceArchiveResultSchema, ../contract/src/trace.ts:139
interface Output {
  archived: number;
  eraseAt: number | null;
}

// traceRemoval.restore
type Input = z.infer<typeof traceSelectionInputSchema>; // ../contract/src/trace.ts:127
// Output: traceRestoreResultSchema, ../contract/src/trace.ts:149
interface Output {
  restored: number;
}

// traceRemoval.requestErasure
// Input: traceErasureInputSchema, ../contract/src/trace.ts:159
interface Input {
  projectId: string;
  traceIds: string[];
  reference?: string;
  source: "drawer" | "table";
}
// Output: traceErasureFiledSchema, ../contract/src/trace.ts:167
interface Output {
  requestId: string;
  traceCount: number;
}

// traceRemoval.listTracesByUser
// Input: tracesByUserInputSchema, ../contract/src/trace.ts:175
interface Input {
  organizationId: string;
  userId: string;
}
// Output: tracesByUserSchema, ../contract/src/trace.ts:192
interface Output {
  total: number;
  firstOccurredAt: number | null;
  lastOccurredAt: number | null;
  projects: {
    projectId: string;
    projectName: string;
    count: number;
  }[];
}

// traceRemoval.requestUserErasure
// Input: userErasureInputSchema, ../contract/src/trace.ts:203
interface Input {
  organizationId: string;
  userId: string;
  projectIds?: string[];
  reference?: string;
}
type Output = z.infer<typeof traceErasureFiledSchema>; // ../contract/src/trace.ts:167

// traceRemoval.listErasureRequests
// Input: erasureOrganizationInputSchema, ../contract/src/trace.ts:211
interface Input {
  organizationId: string;
}
type Output = z.infer<typeof erasureRequestListSchema>; // ../contract/src/trace.ts:274

// traceRemoval.getErasureRequest
// Input: erasureRequestInputSchema, ../contract/src/trace.ts:222
interface Input {
  organizationId: string;
  requestId: string;
}
type Output = z.infer<typeof erasureRequestDetailSchema>; // ../contract/src/trace.ts:304

// traceRemoval.retryErasure
type Input = z.infer<typeof erasureRequestInputSchema>; // ../contract/src/trace.ts:222
// Output: erasureRetryResultSchema, ../contract/src/trace.ts:234
interface Output {
  requestId: string;
  retriedChunkCount: number;
}

// traceRemoval.removalState
// Input: traceRemovalStateInputSchema, ../contract/src/trace.ts:315
interface Input {
  projectId: string;
  traceId: string;
}
// Output: traceRemovalStateSchema, ../contract/src/trace.ts:327
interface Output {
  state: "visible" | "archived" | "deleted";
  removedAt: number | null;
  removedBy: {
    id: string;
    name: string | null;
  } | null;
  eraseAt: number | null;
  requestId: string | null;
}
```

### `traces`

Contract `../contract/src/traces.trpc.ts:217`, router `src/transport/traces.trpc.ts:33`.

| Procedure                              | Kind         | Gate                                                                  | Input                           | Output                             |
| -------------------------------------- | ------------ | --------------------------------------------------------------------- | ------------------------------- | ---------------------------------- |
| `traces.getAllForProject`              | query        | Permission `traces:view`                                              | `traceListInputSchema`          | `tracesForProjectResultSchema`     |
| `traces.getById`                       | query        | Permission `traces:view`                                              | inline                          | `traceSchema`                      |
| `traces.getEvaluations`                | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getEvaluationsMultiple`        | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getCustomersAndLabels`         | query        | Permission `traces:view`                                              | `traceFilterInputSchema`        | `customersAndLabelsResultSchema`   |
| `traces.getTracesByThreadId`           | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getTracesWithSpans`            | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getFormattedSpansDigest`       | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getTracesWithSpansByThreadIds` | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getSampleTracesDataset`        | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getSampleTraces`               | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.getFieldNames`                 | query        | Permission `traces:view`                                              | inline                          | `distinctFieldNamesResultSchema`   |
| `traces.getFieldRedactionStatus`       | query        | Permission `project:view`                                             | inline                          | `tracesFieldRedactionStatusSchema` |
| `traces.getAllForDownload`             | mutation     | Permission `traces:view`                                              | inline                          | `tracesForProjectResultSchema`     |
| `traces.onTraceUpdate`                 | subscription | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.list`                          | query        | Permission `traces:view`                                              | inline                          | `tracesListPageSchema`             |
| `traces.listEvents`                    | query        | Permission `traces:view`                                              | inline                          | `tracesListEventsSchema`           |
| `traces.newCount`                      | query        | Permission `traces:view`                                              | inline                          | `tracesNewCountSchema`             |
| `traces.suggest`                       | query        | Permission `traces:view`                                              | inline                          | `tracesSuggestSchema`              |
| `traces.conversationContext`           | query        | Permission `traces:view`                                              | inline                          | `tracesConversationContextSchema`  |
| `traces.discover`                      | query        | Permission `traces:view`                                              | inline                          | `discoverResultSchema`             |
| `traces.facets`                        | query        | Permission `traces:view`                                              | inline                          | `discoverResultSchema`             |
| `traces.onDiscoverUpdate`              | subscription | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.facetValues`                   | query        | Permission `traces:view`                                              | inline                          | `facetValuesResultSchema`          |
| `traces.aiQuery`                       | mutation     | Permission `traces:view`                                              | inline                          | `aiQueryResultSchema`              |
| `traces.aiAction`                      | mutation     | Permission `traces:view`                                              | inline                          | `aiActionResultSchema`             |
| `traces.routeSearch`                   | mutation     | Permission `traces:view`                                              | `routeSearchInputSchema`        | `routeSearchResultSchema`          |
| `traces.header`                        | query        | Permission `traces:view`                                              | inline                          | `traceHeaderSchema`                |
| `traces.changeName`                    | mutation     | Permission `traces:update`                                            | inline                          | `tracesChangedNameSchema`          |
| `traces.changeMetadata`                | mutation     | Permission `traces:update`                                            | inline                          | `traceMetadataResponseSchema`      |
| `traces.evals`                         | query        | Permission `traces:view`                                              | inline                          | `tracesEvaluationRunsSchema`       |
| `traces.instantEvalResults`            | query        | Permission `traces:view`                                              | inline                          | inline                             |
| `traces.traceLogs`                     | query        | Permission `traces:view`                                              | inline                          | `tracesTraceLogsSchema`            |
| `traces.spansPaginated`                | query        | Permission `traces:view`                                              | inline                          | `tracesSpansPageSchema`            |
| `traces.spansDelta`                    | query        | Permission `traces:view`                                              | inline                          | `tracesSpansDeltaSchema`           |
| `traces.spanTreePaginated`             | query        | Permission `traces:view`                                              | inline                          | `spanTreePageSchema`               |
| `traces.spanTreeDelta`                 | query        | Permission `traces:view`                                              | inline                          | `tracesSpanTreeNodesSchema`        |
| `traces.spanTree`                      | query        | Permission `traces:view`                                              | inline                          | `tracesSpanTreeNodesSchema`        |
| `traces.spanLangwatchSignals`          | query        | Permission `traces:view`                                              | inline                          | `tracesSpanLangwatchSignalsSchema` |
| `traces.spansFull`                     | query        | Permission `traces:view`                                              | inline                          | `tracesSpanDetailsSchema`          |
| `traces.agentCallGraph`                | query        | Permission `traces:view`                                              | inline                          | `agentCallGraphSchema`             |
| `traces.spanDetail`                    | query        | Permission `traces:view`                                              | inline                          | `spanDetailSchema`                 |
| `traces.resourceInfo`                  | query        | Permission `traces:view`                                              | inline                          | `traceResourceInfoSchema`          |
| `traces.traceEvents`                   | query        | Permission `traces:view`                                              | inline                          | `tracesTraceEventsSchema`          |
| `traces.braidPreview`                  | query        | Permission `traces:view`; Entitlement `enterprise` (feature `BRAIDS`) | `braidPreviewInputSchema`       | `braidPreviewSchema`               |
| `traces.braidAttributeKeys`            | query        | Permission `traces:view`; Entitlement `enterprise` (feature `BRAIDS`) | `braidAttributeKeysInputSchema` | `braidAttributeKeysSchema`         |
| `traces.braidActivity`                 | query        | Permission `traces:view`; Entitlement `enterprise` (feature `BRAIDS`) | `braidActivityInputSchema`      | `braidActivitySchema`              |
| `traces.braidTestTrace`                | query        | Permission `traces:view`; Entitlement `enterprise` (feature `BRAIDS`) | `braidTestTraceInputSchema`     | `braidTestTraceSchema`             |

```typescript
// traces.getAllForProject
type Input = z.infer<typeof traceListInputSchema>; // ../contract/src/traces.trpc.ts:151
type Output = z.infer<typeof tracesForProjectResultSchema>; // ../contract/src/trace-read.contract.ts:202

// traces.getById
// Input: inline, ../contract/src/traces.trpc.ts:225
interface Input {
  projectId: string;
  traceId: string;
  withEditOverlay?: boolean;
}
type Output = z.infer<typeof traceSchema>; // ../contract/src/trace-format.schemas.ts:855

// traces.getEvaluations
// Input: inline, ../contract/src/traces.trpc.ts:229
interface Input {
  projectId: string;
  traceId: string;
  tenantId?: string;
}
// Output: evaluationSchema.array().optional() (inline, ../contract/src/traces.trpc.ts:230)

// traces.getEvaluationsMultiple
// Input: inline, ../contract/src/traces.trpc.ts:233
interface Input {
  projectId: string;
  traceIds: string[];
}
// Output: z.record(z.string(), evaluationSchema.array()) (inline, ../contract/src/traces.trpc.ts:234)

// traces.getCustomersAndLabels
type Input = z.infer<typeof traceFilterInputSchema>; // ../contract/src/traces.trpc.ts:139
// Output: customersAndLabelsResultSchema, ../contract/src/trace-read.contract.ts:219
interface Output {
  customers: string[];
  labels: string[];
}

// traces.getTracesByThreadId
// Input: inline, ../contract/src/traces.trpc.ts:241
interface Input {
  projectId: string;
  threadId: string;
}
// Output: traceSchema.array() (inline, ../contract/src/traces.trpc.ts:242)

// traces.getTracesWithSpans
// Input: inline, ../contract/src/traces.trpc.ts:246
interface Input {
  projectId: string;
  traceIds: string[];
  withEditOverlay?: boolean;
}
// Output: traceSchema.array() (inline, ../contract/src/traces.trpc.ts:252)

// traces.getFormattedSpansDigest
// Input: inline, ../contract/src/traces.trpc.ts:256
interface Input {
  projectId: string;
  traceIds: string[];
  withEditOverlay?: boolean;
}
// Output: inline, ../contract/src/traces.trpc.ts:262
type Output = Record<string, string>;

// traces.getTracesWithSpansByThreadIds
// Input: inline, ../contract/src/traces.trpc.ts:266
interface Input {
  projectId: string;
  threadIds: string[];
  withEditOverlay?: boolean;
}
// Output: traceSchema.array() (inline, ../contract/src/traces.trpc.ts:272)

// traces.getSampleTracesDataset
// Input: z.object({ ...traceFilterInputSchema.shape, ...sampleExtrasSchema.shape }) (inline, ../contract/src/traces.trpc.ts:275)
// Output: traceSchema.array() (inline, ../contract/src/traces.trpc.ts:276)

// traces.getSampleTraces
// Input: z.object({ ...traceFilterInputSchema.shape, ...sampleExtrasSchema.shape, query: z.string(… (inline, ../contract/src/traces.trpc.ts:280)
// Output: z.object({ ...traceSchema.shape, passesPreconditions: z.boolean() }).array() (inline, ../contract/src/traces.trpc.ts:289)

// traces.getFieldNames
// Input: inline, ../contract/src/traces.trpc.ts:292
interface Input {
  projectId: string;
  startDate: number;
  endDate: number;
}
type Output = z.infer<typeof distinctFieldNamesResultSchema>; // ../contract/src/trace-read.contract.ts:232

// traces.getFieldRedactionStatus
// Input: inline, ../contract/src/traces.trpc.ts:297
interface Input {
  projectId: string;
}
// Output: tracesFieldRedactionStatusSchema, ../contract/src/trace.responses.ts:278
interface Output {
  isRedacted: {
    input: boolean;
    output: boolean;
  };
  visibleTo: {
    input: string | null;
    output: string | null;
  };
}

// traces.getAllForDownload
// Input: z.object({ ...traceListInputSchema.shape, ...downloadExtrasSchema.shape, pageSize: z.numb… (inline, ../contract/src/traces.trpc.ts:302)
type Output = z.infer<typeof tracesForProjectResultSchema>; // ../contract/src/trace-read.contract.ts:202

// traces.onTraceUpdate
// Input: inline, ../contract/src/traces.trpc.ts:315
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/traces.trpc.ts:316
type Output = unknown;

// traces.list
// Input: z.object({ projectId: z.string(), timeRange: timeRangeSchema, sort: sortSchema, page: z.n… (inline, ../contract/src/traces.trpc.ts:324)
type Output = z.infer<typeof tracesListPageSchema>; // ../contract/src/trace.responses.ts:126

// traces.listEvents
// Input: inline, ../contract/src/traces.trpc.ts:347
interface Input {
  projectId: string;
  traceIds: string[];
  timeRange: {
    from: number;
    to: number;
    live?: boolean;
  };
}
// Output: tracesListEventsSchema, ../contract/src/trace.responses.ts:154
type Output = Record<
  string,
  {
    names: {
      name: string;
      count: number;
      firstTimestamp: number;
    }[];
    totalCount: number;
    distinctCount: number;
  }
>;

// traces.newCount
// Input: z.object({ projectId: z.string(), timeRange: timeRangeSchema, since: z.number(), query: z… (inline, ../contract/src/traces.trpc.ts:357)
// Output: tracesNewCountSchema, ../contract/src/trace.responses.ts:159
interface Output {
  count: number;
}

// traces.suggest
// Input: inline, ../contract/src/traces.trpc.ts:369
interface Input {
  projectId: string;
  field: string;
  prefix: string;
  limit?: number;
}
// Output: tracesSuggestSchema, ../contract/src/trace.responses.ts:164
interface Output {
  values: string[];
}

// traces.conversationContext
// Input: inline, ../contract/src/traces.trpc.ts:385
interface Input {
  projectId: string;
  conversationId: string;
  tenantId?: string;
}
type Output = z.infer<typeof tracesConversationContextSchema>; // ../contract/src/trace.responses.ts:189

// traces.discover
// Input: z.object({ projectId: z.string(), timeRange: timeRangeSchema, query: z.string().nullish()… (inline, ../contract/src/traces.trpc.ts:401)
type Output = z.infer<typeof discoverResultSchema>; // ../contract/src/features/list/trace-list-view.ts:173

// traces.facets
// Input: z.object({ projectId: z.string(), timeRange: timeRangeSchema, query: z.string().nullish()… (inline, ../contract/src/traces.trpc.ts:413)
type Output = z.infer<typeof discoverResultSchema>; // ../contract/src/features/list/trace-list-view.ts:173

// traces.onDiscoverUpdate
// Input: inline, ../contract/src/traces.trpc.ts:428
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/traces.trpc.ts:429
type Output = unknown;

// traces.facetValues
// Input: inline, ../contract/src/traces.trpc.ts:433
interface Input {
  projectId: string;
  timeRange: {
    from: number;
    to: number;
    live?: boolean;
  };
  facetKey: string;
  prefix?: string;
  limit?: number;
  offset?: number;
}
// Output: facetValuesResultSchema, ../contract/src/features/list/trace-list-view.ts:183
interface Output {
  values: {
    value: string;
    label?: string;
    count: number;
  }[];
  totalDistinct: number;
}

// traces.aiQuery
// Input: inline, ../contract/src/traces.trpc.ts:447
interface Input {
  projectId: string;
  prompt: string;
  timeRange: {
    from: number;
    to: number;
    live?: boolean;
  };
}
// Output: aiQueryResultSchema, ../contract/src/features/query/trace-ai-query.ts:20
type Output =
  | {
      ok: true;
      query: string;
      attempts: number;
    }
  | {
      ok: false;
      lastQuery: string;
      lastError: string;
      attempts: number;
    };

// traces.aiAction
// Input: inline, ../contract/src/traces.trpc.ts:458
interface Input {
  projectId: string;
  prompt: string;
  timeRange: {
    from: number;
    to: number;
    live?: boolean;
  };
}
// Output: aiActionResultSchema, ../contract/src/features/query/trace-ai-query.ts:38
type Output =
  | {
      ok: true;
      kind: "apply_query";
      query: string;
    }
  | {
      ok: true;
      kind: "create_lens";
      name: string;
      query: string;
    };

// traces.routeSearch
type Input = z.infer<typeof routeSearchInputSchema>; // ../contract/src/features/query/trace-search-route.ts:76
type Output = z.infer<typeof routeSearchResultSchema>; // ../contract/src/features/query/trace-search-route.ts:135

// traces.header
// Input: inline, ../contract/src/traces.trpc.ts:477
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  full?: boolean;
  tenantId?: string;
}
type Output = z.infer<typeof traceHeaderSchema>; // ../contract/src/trace-view.contract.ts:154

// traces.changeName
// Input: inline, ../contract/src/traces.trpc.ts:489
interface Input {
  projectId: string;
  traceId: string;
  newName: string;
}
// Output: tracesChangedNameSchema, ../contract/src/trace.responses.ts:195
interface Output {
  traceId: string;
  newName: string;
}

// traces.changeMetadata
// Input: inline, ../contract/src/traces.trpc.ts:499
interface Input {
  projectId: string;
  traceId: string;
  metadata: Record<string, string | number | boolean | string[] | Record<string, unknown>>;
}
type Output = z.infer<typeof traceMetadataResponseSchema>; // ../contract/src/trace-rest.schemas.ts:261

// traces.evals
// Input: inline, ../contract/src/traces.trpc.ts:509
interface Input {
  projectId: string;
  traceId: string;
  tenantId?: string;
}
type Output = z.infer<typeof tracesEvaluationRunsSchema>; // ../contract/src/trace.responses.ts:216

// traces.instantEvalResults
// Input: inline, ../contract/src/traces.trpc.ts:520
interface Input {
  projectId: string;
  traceId: string;
  occurredFrom: number;
  occurredUntil: number;
  tenantId?: string;
}
// Output: instantEvalTraceResultSchema.array() (inline, ../contract/src/traces.trpc.ts:528)

// traces.traceLogs
// Input: inline, ../contract/src/traces.trpc.ts:532
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
// Output: tracesTraceLogsSchema, ../contract/src/trace.responses.ts:265
type Output = {
  spanId: string;
  timeUnixMs: number;
  body: string;
  attributes: Record<string, string>;
  resourceAttributes: Record<string, string>;
  scopeName: string;
  scopeVersion: string | null;
  bodyRedacted?: boolean;
  bodyVisibleTo?: string | null;
}[];

// traces.spansPaginated
// Input: inline, ../contract/src/traces.trpc.ts:542
interface Input {
  projectId: string;
  traceId: string;
  limit?: number;
  offset?: number;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof tracesSpansPageSchema>; // ../contract/src/trace.responses.ts:203

// traces.spansDelta
// Input: inline, ../contract/src/traces.trpc.ts:554
interface Input {
  projectId: string;
  traceId: string;
  sinceStartTimeMs: number;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof tracesSpansDeltaSchema>; // ../contract/src/trace.responses.ts:208

// traces.spanTreePaginated
// Input: inline, ../contract/src/traces.trpc.ts:569
interface Input {
  projectId: string;
  traceId: string;
  limit?: number;
  cursor?: {
    startTimeMs: number;
    spanId: string;
    ownerProjectId?: string | null;
  };
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof spanTreePageSchema>; // ../contract/src/trace.ts:50

// traces.spanTreeDelta
// Input: inline, ../contract/src/traces.trpc.ts:578
interface Input {
  projectId: string;
  traceId: string;
  sinceUpdatedAtMs: number;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof tracesSpanTreeNodesSchema>; // ../contract/src/trace.responses.ts:224

// traces.spanTree
// Input: inline, ../contract/src/traces.trpc.ts:588
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof tracesSpanTreeNodesSchema>; // ../contract/src/trace.responses.ts:224

// traces.spanLangwatchSignals
// Input: inline, ../contract/src/traces.trpc.ts:603
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
// Output: tracesSpanLangwatchSignalsSchema, ../contract/src/trace.responses.ts:232
type Output = {
  spanId: string;
  signals: (
    "prompt" | "scenario" | "user" | "thread" | "evaluation" | "rag" | "metadata" | "genai"
  )[];
  ownerProjectId?: string | null;
}[];

// traces.spansFull
// Input: inline, ../contract/src/traces.trpc.ts:618
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof tracesSpanDetailsSchema>; // ../contract/src/trace.responses.ts:237

// traces.agentCallGraph
// Input: inline, ../contract/src/traces.trpc.ts:629
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof agentCallGraphSchema>; // ../contract/src/trace-read.contract.ts:332

// traces.spanDetail
// Input: inline, ../contract/src/traces.trpc.ts:639
interface Input {
  projectId: string;
  traceId: string;
  spanId: string;
  ownerProjectId?: string;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof spanDetailSchema>; // ../contract/src/trace-view.contract.ts:297

// traces.resourceInfo
// Input: inline, ../contract/src/traces.trpc.ts:657
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
type Output = z.infer<typeof traceResourceInfoSchema>; // ../contract/src/trace-view.contract.ts:358

// traces.traceEvents
// Input: inline, ../contract/src/traces.trpc.ts:671
interface Input {
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  tenantId?: string;
}
// Output: tracesTraceEventsSchema, ../contract/src/trace.responses.ts:260
type Output = {
  spanId: string;
  timestamp: number;
  name: string;
  attributes: Record<string, string>;
  ownerProjectId?: string;
}[];

// traces.braidPreview
// Input: braidPreviewInputSchema, ../contract/src/features/braid/trace-braid.schemas.ts:28
interface Input {
  projectId: string;
  readerProjectId: string;
  where?: string;
  fromMs: number;
  braidId?: string;
}
type Output = z.infer<typeof braidPreviewSchema>; // ../contract/src/features/braid/trace-braid.schemas.ts:159

// traces.braidAttributeKeys
// Input: braidAttributeKeysInputSchema, ../contract/src/features/braid/trace-braid.schemas.ts:64
interface Input {
  projectId: string;
}
// Output: braidAttributeKeysSchema, ../contract/src/features/braid/trace-braid.schemas.ts:74
interface Output {
  keys: {
    key: string;
    spanCount: number;
  }[];
}

// traces.braidActivity
// Input: braidActivityInputSchema, ../contract/src/features/braid/trace-braid.schemas.ts:85
interface Input {
  projectId: string;
  braidIds: string[];
}
// Output: braidActivitySchema, ../contract/src/features/braid/trace-braid.schemas.ts:93
interface Output {
  activity: {
    braidId: string;
    spanCount: number;
  }[];
}

// traces.braidTestTrace
// Input: braidTestTraceInputSchema, ../contract/src/features/braid/trace-braid.schemas.ts:101
interface Input {
  projectId: string;
  readerProjectId: string;
  where?: string;
  fromMs: number;
  braidId?: string;
  traceId: string;
}
type Output = z.infer<typeof braidTestTraceSchema>; // ../contract/src/features/braid/trace-braid.schemas.ts:122
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `trace_processing` (aggregate `trace`)

Declared at `src/eventing/trace-processing-projections.pipeline.ts:135`. Events: `spanReceivedEventSchema`, `spanRecordedEventSchema`, `topicAssignedEventSchema`, `logRecordReceivedEventSchema`, `logContributedEventSchema`, `metricDataPointCorrelatedEventSchema`, `originResolvedEventSchema`, `annotationAddedEventSchema`, `annotationRemovedEventSchema`, `annotationsBulkSyncedEventSchema`, `traceNameChangedEventSchema`, `evaluationOutcomeRecordedEventSchema`.

| Kind                           | Name                                                                                           | Handles                                                                 | Declared at                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| command                        | –                                                                                              | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:191` |
| command                        | –                                                                                              | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:197` |
| command                        | `assignTopic`                                                                                  | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:207` |
| command                        | `recordLogContribution`                                                                        | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:208` |
| command                        | `recordMetricCorrelation`                                                                      | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:211` |
| command                        | `resolveOrigin`                                                                                | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:214` |
| command                        | `addAnnotation`                                                                                | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:215` |
| command                        | `removeAnnotation`                                                                             | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:218` |
| command                        | `bulkSyncAnnotations`                                                                          | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:221` |
| command                        | `changeTraceName`                                                                              | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:224` |
| command                        | `recordEvaluationOutcome`                                                                      | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:225` |
| peer subscriber                | `evaluationCompletedOutcome`                                                                   | `lw.evaluation.completed` from [evaluation](../../evaluation/README.md) | `src/eventing/trace-processing-projections.pipeline.ts:232` |
| peer subscriber                | `evaluationReportedOutcome`                                                                    | `lw.evaluation.reported` from [evaluation](../../evaluation/README.md)  | `src/eventing/trace-processing-projections.pipeline.ts:253` |
| projection payload preparation | `≈ options.prepareEventForProjection`                                                          | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:155` |
| ClickHouse fold projection     | `≈ TraceSummaryFoldProjection.create({ store: options.summaryStore, traceCanonicalisation: o…` | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:156` |
| ClickHouse fold projection     | `≈ TraceAnalyticsFoldProjection.create({ store: options.derivedStore, traceCanonicalisation:…` | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:163` |
| ClickHouse map projection      | `≈ SpanStorageMapProjection.create({ store: options.spanStore, spanCostService: runtime.span…` | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:170` |
| ClickHouse map projection      | `≈ SpanAnalyticsMapProjection.create({ store: options.spanAnalyticsStore, spanCostService: r…` | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:177` |
| ClickHouse map projection      | `≈ TraceAnalyticsRollupMapProjection.create({ store: options.rollupStore, spanCostService: r…` | –                                                                       | `src/eventing/trace-processing-projections.pipeline.ts:184` |

### Pipeline `trace_project_milestones` (aggregate `trace_project_milestone`)

Declared at `src/eventing/trace-project-milestones.pipeline.ts:28`. Events: `firstTraceRecordedEventSchema`, `traceReceivedEventSchema`, `monthTraceIdsListedEventSchema`, `traceFailedEventSchema`, `projectTracedEventSchema`.

| Kind      | Name                  | Handles | Declared at                                            |
| --------- | --------------------- | ------- | ------------------------------------------------------ |
| command   | `recordFirstTrace`    | –       | `src/eventing/trace-project-milestones.pipeline.ts:39` |
| command   | `recordTraceReceived` | –       | `src/eventing/trace-project-milestones.pipeline.ts:40` |
| command   | `recordMonthTraceIds` | –       | `src/eventing/trace-project-milestones.pipeline.ts:41` |
| command   | `recordTraceFailed`   | –       | `src/eventing/trace-project-milestones.pipeline.ts:42` |
| command   | `recordProjectTraced` | –       | `src/eventing/trace-project-milestones.pipeline.ts:43` |
| retention | `≈ retention`         | –       | `src/eventing/trace-project-milestones.pipeline.ts:44` |

### Pipeline `trace_collector_evaluations` (aggregate `trace_collector_evaluation`)

Declared at `src/features/ingestion/eventing/trace-collector-evaluations.pipeline.ts:26`. Events: `collectorEvaluationReceivedEventSchema`.

| Kind             | Name                                   | Handles | Declared at                                                                  |
| ---------------- | -------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| command          | `recordCollectorEvaluation`            | –       | `src/features/ingestion/eventing/trace-collector-evaluations.pipeline.ts:31` |
| event store gate | `≈ erasedTraceEventGate(erasedWrites)` | –       | `src/features/ingestion/eventing/trace-collector-evaluations.pipeline.ts:32` |
| retention        | `≈ retention`                          | –       | `src/features/ingestion/eventing/trace-collector-evaluations.pipeline.ts:33` |

### Pipeline `trace_ingest_source_billing` (aggregate `global`)

Declared at `src/features/ingestion/eventing/trace-ingest-source-billing.pipeline.ts:31`.

| Kind            | Name                               | Handles                                                                                                        | Declared at                                                                  |
| --------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| peer subscriber | `traceIngestSourceBillingRecorded` | `lw.obs.coding_assistant_billing.recorded` from [governance](../../../enterprise/modules/governance/README.md) | `src/features/ingestion/eventing/trace-ingest-source-billing.pipeline.ts:38` |

### Pipeline `trace_removal` (aggregate `trace_removal`)

Declared at `src/features/removal/eventing/trace-removal.pipeline.ts:121`. Events: `traceArchivedEventSchema`, `traceRestoredEventSchema`.

| Kind                      | Name                                             | Handles | Declared at                                                   |
| ------------------------- | ------------------------------------------------ | ------- | ------------------------------------------------------------- |
| command                   | `recordTracesArchived`                           | –       | `src/features/removal/eventing/trace-removal.pipeline.ts:126` |
| command                   | `recordTracesRestored`                           | –       | `src/features/removal/eventing/trace-removal.pipeline.ts:127` |
| ClickHouse map projection | `≈ TraceRemovalsMapProjection.create({ store })` | –       | `src/features/removal/eventing/trace-removal.pipeline.ts:128` |
| retention                 | `≈ retention`                                    | –       | `src/features/removal/eventing/trace-removal.pipeline.ts:129` |

### Pipeline `trace_erasure` (aggregate `trace_erasure`)

Declared at `src/features/removal/eventing/trace-removal.pipeline.ts:172`. Events: `traceErasureRequestedEventSchema`, `traceErasureTracesMarkedEventSchema`, `traceErasureErasingStartedEventSchema`, `traceErasureTracesErasedEventSchema`, `traceErasureCompletedEventSchema`, `traceErasureFailedEventSchema`, `traceErasureRetriedEventSchema`, `traceErasureMarkingFinishedEventSchema`, `traceErasureMarkingFailedEventSchema`.

| Kind                      | Name                                                 | Handles                                                     | Declared at                                                   |
| ------------------------- | ---------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| command                   | `requestErasure`                                     | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:187` |
| command                   | `markTraces`                                         | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:188` |
| command                   | `recordErasingStarted`                               | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:189` |
| command                   | `recordTracesErased`                                 | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:190` |
| command                   | `completeErasure`                                    | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:191` |
| command                   | `recordErasureFailed`                                | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:192` |
| command                   | –                                                    | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:193` |
| command                   | `finishMarking`                                      | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:199` |
| command                   | `recordMarkingFailed`                                | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:200` |
| subscriber                | `markPersonsTraces`                                  | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:203` |
| subscriber                | `completeMarkedRequest`                              | ≈ `traceErasureMarkingFinishedEventSchema.shape.type.value` | `src/features/removal/eventing/trace-removal.pipeline.ts:227` |
| subscriber                | `eraseMarkedTraces`                                  | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:234` |
| subscriber                | `completeErasedRequest`                              | ≈ `traceErasureTracesErasedEventSchema.shape.type.value`    | `src/features/removal/eventing/trace-removal.pipeline.ts:248` |
| subscriber                | `notifyErasureCompleted`                             | ≈ `traceErasureCompletedEventSchema.shape.type.value`       | `src/features/removal/eventing/trace-removal.pipeline.ts:255` |
| subscriber                | `notifyErasureFailed`                                | ≈ `...FAILED_EVENT_TYPES`                                   | `src/features/removal/eventing/trace-removal.pipeline.ts:265` |
| subscriber                | `alertErasureFailed`                                 | ≈ `...FAILED_EVENT_TYPES`                                   | `src/features/removal/eventing/trace-removal.pipeline.ts:270` |
| subscriber                | `eraseMarkedTraceMedia`                              | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:274` |
| peer subscriber           | `≈ `record_${lane}_rows_erased``                     | ≈ `TRACE_ERASURE_OWNER_FACTS[owner].erased`                 | `src/features/removal/eventing/trace-removal.pipeline.ts:291` |
| peer subscriber           | `≈ `record_${lane}_rows_erase_failed``               | ≈ `TRACE_ERASURE_OWNER_FACTS[owner].failed`                 | `src/features/removal/eventing/trace-removal.pipeline.ts:296` |
| ClickHouse map projection | `≈ TraceErasureMarksMapProjection.create({ store })` | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:201` |
| Postgres projection       | `≈ traceErasureRequestProjection({ requests })`      | –                                                           | `src/features/removal/eventing/trace-removal.pipeline.ts:202` |

## Configuration

| Kind   | Leaf                             | Environment variable                         | Declared at                          |
| ------ | -------------------------------- | -------------------------------------------- | ------------------------------------ |
| config | `spanProcessingShards`           | `TRACE_SPAN_PROCESSING_SHARDS`               | `../contract/src/trace.config.ts:22` |
| config | `tokenizer.bpeDirectory`         | `TIKTOKENS_PATH`                             | `../contract/src/trace.config.ts:24` |
| config | `tokenizer.fetchTimeoutMs`       | `TIKTOKEN_FETCH_TIMEOUT_MS`                  | `../contract/src/trace.config.ts:25` |
| config | `tokenizer.disabled`             | `DISABLE_TOKENIZATION`                       | `../contract/src/trace.config.ts:29` |
| config | `disableCodingAgentSpanFilter`   | `LANGWATCH_DISABLE_CODING_AGENT_SPAN_FILTER` | `../contract/src/trace.config.ts:37` |
| config | `evaluationAnalyticsQuorumReads` | `TRACE_EVALUATION_ANALYTICS_QUORUM_READS`    | `../contract/src/trace.config.ts:45` |
| config | `otlpTracesMaxBodyBytes`         | `OTLP_TRACES_MAX_BODY_BYTES`                 | `../contract/src/trace.config.ts:53` |
| config | `traceImportEnabled`             | `LANGWATCH_TRACE_IMPORT_ENABLED`             | `../contract/src/trace.config.ts:58` |
| config | `isSaas`                         | `IS_SAAS`                                    | `../contract/src/trace.config.ts:65` |
| config | `foldCacheTtlSeconds`            | `LANGWATCH_FOLD_CACHE_TTL_SECONDS`           | `../contract/src/trace.config.ts:66` |
| config | `publicBaseUrl`                  | `BASE_HOST`                                  | `../contract/src/trace.config.ts:67` |
| config | `objectRetentionConfirmed`       | `OBJECT_RETENTION_CONFIRMED`                 | `../contract/src/trace.config.ts:69` |
| config | `legacySpoolRetentionConfirmed`  | `AZURE_BLOB_SPOOL_RETENTION_CONFIRMED`       | `../contract/src/trace.config.ts:70` |

<!-- readme:generated:end -->
