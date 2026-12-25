import {
  type Authorization,
  narrowAuthorization,
  ownProjectIdReadBy,
} from "@langwatch/authorization";
import { createLogger } from "@langwatch/observability";
import {
  traceSummaryReadSchema,
  traceWithholdingOf,
  type DerivedTraceEvent,
  type Protections,
  type Span,
  type SpanDetail,
  type SpanDetailsRead,
  type SpanLangwatchSignals,
  type SpanTreeDeltaInput,
  type SpanTreeInput,
  type SpanTreeNode,
  type SpanTreePage,
  type TraceApi,
  type TraceDrawerReadInput,
  type TraceHeader,
  type TraceResourceInfoDto,
  type AgentCallGraph,
} from "@langwatch/trace-contract";

import { MAX_DERIVATION_SPANS } from "../../../repositories/span-storage.repository.ts";
import { buildAgentCallGraph, visibleResourcesOf } from "../../../rules/agent-call-graph.rules.ts";
import { hiddenCategoryAudience } from "../../../rules/trace-attribute-redaction.rules.ts";
import {
  deriveTraceDropPrivacy,
  mapLegacySpanSummaryToTreeNode,
  mapSpanDetailsByOwner,
  mapSpansToDetailDtos,
  mapTraceSummaryToHeader,
  redactTraceHeader,
  type TraceReadMapperMembers,
} from "../../../rules/trace-read-mappers.rules.ts";
import { spanReadTruncationOf } from "../../../rules/trace-span-read-limits.rules.ts";
import { gateHeaderCost, resourceInfoOf } from "../../../rules/trace-view-gates.rules.ts";
import { readsBraidedSpans, verifiedMarksOf } from "../../braid/rules/braided-span-owner.rules.ts";
import { braidedTraceSummaryOf } from "../../braid/rules/braided-trace-totals.rules.ts";
import type { TraceBraidDetailService } from "./trace-braid-detail.service.ts";
import type { TraceBraidedTotalsService } from "./trace-braided-totals.service.ts";
import { TraceOwnerProtectionsService } from "./trace-owner-protections.service.ts";

/** The trace reads a drawer view is assembled from: the module's own, under the route's proof. */
type TraceDrawerReads = Pick<
  TraceApi,
  | "authorizationForTrace"
  | "assertTraceNotWithheld"
  | "resolveViewerProtections"
  | "readTraceSummary"
  | "readSpansPage"
  | "readSpansSince"
  | "readSpanTreePage"
  | "readSpanTreeDelta"
  | "readSpanSummaries"
  | "readSpans"
  | "readSpansWithTotal"
  | "enrichSpansFromCodingAgentLogs"
  | "readSpanResources"
  | "readSpansWithResources"
  | "readTraceEvents"
  | "readLangwatchSignals"
>;

type StoredSpans = Awaited<ReturnType<TraceDrawerReads["readSpans"]>>;
type StoredResources = Awaited<ReturnType<TraceDrawerReads["readSpanResources"]>>;

type TraceDrawerReadDependencies = Readonly<{
  reads: TraceDrawerReads;
  braids: TraceBraidDetailService;
  totals: TraceBraidedTotalsService;
  mappers: TraceReadMapperMembers;
}>;

/** The proof narrowed to the trace's member and the reader's protections there. */
type OpenedTrace = Readonly<{ authorization: Authorization; protections: Protections }>;

/**
 * The drawer's views of a trace (ADR-201 §5): each braided item is protected by its owner's
 * protections and the reader's by theirs. Every span read audits before it returns an owner's
 * span (§8), so a view that cannot be audited fails rather than show it.
 */
export class TraceDrawerReadService {
  readonly #owners: TraceOwnerProtectionsService;
  readonly #logger = createLogger("langwatch:traces:drawer-read");

  private constructor(private readonly deps: TraceDrawerReadDependencies) {
    this.#owners = TraceOwnerProtectionsService.create(deps);
  }

  static create(deps: TraceDrawerReadDependencies): TraceDrawerReadService {
    return new TraceDrawerReadService(deps);
  }

  async header(input: TraceDrawerReadInput & { full?: boolean | undefined }): Promise<TraceHeader> {
    const { reads, mappers } = this.deps;
    const protections = await reads.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
      authorization: input.authorization,
    });
    const summary = traceSummaryReadSchema.parse(
      await reads.readTraceSummary({
        authorization: input.authorization,
        traceId: input.traceId,
        tenantId: input.tenantId,
        occurredAtMs: input.occurredAtMs,
        visibilityCutoffMs: protections.visibilityCutoffMs,
        withholding: traceWithholdingOf(protections),
        full: input.full,
      }),
    );
    const rawHeader = mapTraceSummaryToHeader(summary);
    // Privacy follows the member the trace was found in (ADR-177 decision 9).
    const authorization = narrowAuthorization({
      authorization: input.authorization,
      projectId: summary.tenantId,
    });
    const memberProtections = await reads.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
      authorization,
    });
    const header = gateHeaderCost({
      header: redactTraceHeader({
        header: rawHeader,
        shownSteps: await this.#stepsShownBeside({
          header: rawHeader,
          authorization,
          protections: memberProtections,
        }),
        protections: memberProtections,
        contentPrivacy: mappers.contentPrivacy,
      }),
      protections: memberProtections,
    });
    return {
      ...header,
      privacy: await deriveTraceDropPrivacy(rawHeader, summary.tenantId, mappers.contentPrivacy),
      projectId: summary.tenantId,
      ...(await this.#braidedTotals({
        ...input,
        tenantId: summary.tenantId,
        header,
        canSeeCosts: memberProtections.canSeeCosts === true,
      })),
    };
  }

  /**
   * The trace's own spans as this viewer reads them, to check the header's text against. Read only
   * for a viewer who cannot see tool calls; none when the read fails or may be cut short. A coding
   * agent's text is joined from its log records before the protections run, as the step list does.
   */
  async #stepsShownBeside({
    header,
    authorization,
    protections,
  }: OpenedTrace & { header: TraceHeader }): Promise<SpanDetail[]> {
    const { reads, mappers } = this.deps;
    const mayShowText =
      (protections.canSeeCapturedInput === true && header.input != null) ||
      (protections.canSeeCapturedOutput === true && header.output != null);
    if (!mayShowText || !hiddenCategoryAudience({ protections, category: "tools" }).hidden) {
      return [];
    }
    try {
      const spans = await reads.readSpans({
        authorization,
        traceId: header.traceId,
        occurredAtMs: header.timestamp,
        visibilityCutoffMs: protections.visibilityCutoffMs,
        limit: MAX_DERIVATION_SPANS,
      });
      if (spans.length >= MAX_DERIVATION_SPANS) return [];
      const joinedSpans = await reads.enrichSpansFromCodingAgentLogs({
        projectId: ownProjectIdReadBy(authorization),
        traceId: header.traceId,
        spans: spans.filter((span) => !span.ownerProjectId),
        occurredAtMs: header.timestamp,
      });

      return mapSpansToDetailDtos({ spans: joinedSpans, protections, ports: mappers });
    } catch (error) {
      this.#logger.warn(
        { error, traceId: header.traceId },
        "span read failed; the trace's input and output stay hidden",
      );

      return [];
    }
  }

  async spansPage(
    input: TraceDrawerReadInput & { limit: number; offset: number },
  ): Promise<{ spans: Span[]; total: number }> {
    const { authorization, protections } = await this.#open(input);
    const page = await this.deps.reads.readSpansPage({
      authorization,
      traceId: input.traceId,
      visibilityCutoffMs: protections.visibilityCutoffMs,
      limit: input.limit,
      offset: input.offset,
      occurredAtMs: input.occurredAtMs,
      reads: "spans",
    });
    return {
      ...page,
      spans: await this.#owners.protectSpans({ ...input, spans: page.spans, reader: protections }),
    };
  }

  async spansSince(input: TraceDrawerReadInput & { sinceStartTimeMs: number }): Promise<Span[]> {
    const { authorization, protections } = await this.#open(input);
    const spans = await this.deps.reads.readSpansSince({
      authorization,
      traceId: input.traceId,
      sinceStartTimeMs: input.sinceStartTimeMs,
      visibilityCutoffMs: protections.visibilityCutoffMs,
      occurredAtMs: input.occurredAtMs,
      reads: "spans",
    });
    return this.#owners.protectSpans({ ...input, spans, reader: protections });
  }

  async spanTreePage(
    input: TraceDrawerReadInput & Omit<SpanTreeInput, "canSeeCosts">,
  ): Promise<SpanTreePage> {
    const { authorization: _route, viewerUserId, ...tree } = input;
    const { authorization, protections } = await this.#open(input);
    // Priced in full here, then each span's cost is gated by its owner (ADR-201 §5).
    const page = await this.deps.reads.readSpanTreePage({
      ...tree,
      authorization,
      canSeeCosts: true,
    });
    return {
      ...page,
      nodes: await this.#owners.gateTreeCost({
        viewerUserId,
        nodes: page.nodes,
        reader: protections,
      }),
    };
  }

  async spanTreeDelta(
    input: TraceDrawerReadInput & Omit<SpanTreeDeltaInput, "canSeeCosts">,
  ): Promise<SpanTreeNode[]> {
    const { authorization: _route, viewerUserId, ...tree } = input;
    const { authorization, protections } = await this.#open(input);
    const nodes = await this.deps.reads.readSpanTreeDelta({
      ...tree,
      authorization,
      canSeeCosts: true,
    });
    return this.#owners.gateTreeCost({ viewerUserId, nodes, reader: protections });
  }

  async spanTree(input: TraceDrawerReadInput): Promise<SpanTreeNode[]> {
    const { authorization, protections } = await this.#open(input);
    const rows = await this.deps.reads.readSpanSummaries({
      authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      reads: "spans",
    });
    return this.#owners.gateTreeCost({
      viewerUserId: input.viewerUserId,
      nodes: rows.map(mapLegacySpanSummaryToTreeNode),
      reader: protections,
    });
  }

  async spansFull(input: TraceDrawerReadInput): Promise<SpanDetail[]> {
    return this.#protectedSpans({ input, joinsCodingAgentLogs: true });
  }

  /** {@link spansFull} and, when the read's ceiling cut the list, how many spans the trace holds. */
  async spansFullWithTotal(input: TraceDrawerReadInput): Promise<SpanDetailsRead> {
    const opened = await this.#open(input);
    const { spans: storedSpans, total } = await this.deps.reads.readSpansWithTotal({
      authorization: opened.authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      visibilityCutoffMs: opened.protections.visibilityCutoffMs,
      reads: "spans",
    });
    const spans = await this.#protectedSpanDetails({
      input,
      opened,
      storedSpans,
      joinsCodingAgentLogs: true,
    });
    return { spans, truncation: spanReadTruncationOf({ shown: storedSpans.length, total }) };
  }

  /** Protected span details; the coding-agent log join only adds message bodies. */
  async #protectedSpans({
    input,
    joinsCodingAgentLogs,
  }: {
    input: TraceDrawerReadInput;
    joinsCodingAgentLogs: boolean;
  }): Promise<SpanDetail[]> {
    const opened = await this.#open(input);
    const storedSpans = await this.deps.reads.readSpans({
      authorization: opened.authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      visibilityCutoffMs: opened.protections.visibilityCutoffMs,
      reads: "spans",
    });
    return this.#protectedSpanDetails({ input, opened, storedSpans, joinsCodingAgentLogs });
  }

  async #protectedSpanDetails({
    input,
    opened: { authorization, protections },
    storedSpans,
    joinsCodingAgentLogs,
  }: {
    input: TraceDrawerReadInput;
    opened: OpenedTrace;
    storedSpans: StoredSpans;
    joinsCodingAgentLogs: boolean;
  }): Promise<SpanDetail[]> {
    const { reads, braids, mappers } = this.deps;
    // Coding-agent message content lives in the trace's OTLP log records; joined on BEFORE
    // protections run, so it goes through the same redaction pass.
    const spans = joinsCodingAgentLogs
      ? await reads.enrichSpansFromCodingAgentLogs({
          projectId: input.projectId,
          traceId: input.traceId,
          spans: storedSpans,
          ...(input.occurredAtMs !== undefined ? { occurredAtMs: input.occurredAtMs } : {}),
        })
      : storedSpans;
    const [owners, spanBraids] = await Promise.all([
      this.#owners.ownerProtections({
        viewerUserId: input.viewerUserId,
        ownerProjectIds: spans.map((span) => span.ownerProjectId),
      }),
      braids.describeSpans({
        readerProjectId: ownProjectIdReadBy(authorization),
        viewerUserId: input.viewerUserId,
        spans: spans.map((span) => ({
          ownerProjectId: span.ownerProjectId,
          startedAtMs: span.timestamps.started_at,
          verifiedMarks: verifiedMarksOf({ params: span.params }),
        })),
      }),
    ]);
    return mapSpanDetailsByOwner({
      spans,
      protections,
      owners,
      braids: spanBraids,
      ports: mappers,
    });
  }

  /** The agent call graph over the viewer's protected spans and their resources. */
  async agentCallGraph(input: TraceDrawerReadInput): Promise<AgentCallGraph> {
    const opened = await this.#open(input);
    const read = await this.deps.reads.readSpansWithResources({
      authorization: opened.authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      visibilityCutoffMs: opened.protections.visibilityCutoffMs,
      reads: "spans",
    });
    const [spans, resources] = await Promise.all([
      this.#protectedSpanDetails({
        input,
        opened,
        storedSpans: read.spans,
        joinsCodingAgentLogs: false,
      }),
      this.#resourceInfo({ input, protections: opened.protections, rows: read.resources }),
    ]);
    const kindOf = new Map(read.spans.map((stored) => [stored.span_id, stored.kind ?? null]));
    const withKinds = spans.map((span) => ({ ...span, kind: kindOf.get(span.spanId) ?? null }));
    return buildAgentCallGraph({
      spans: withKinds,
      resources: visibleResourcesOf({ resources, spans }),
    });
  }

  async resources(input: TraceDrawerReadInput): Promise<TraceResourceInfoDto> {
    const { authorization, protections } = await this.#open(input);
    const rows = await this.deps.reads.readSpanResources({
      authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      reads: "spans",
    });
    return this.#resourceInfo({ input, protections, rows });
  }

  async #resourceInfo({
    input,
    protections,
    rows,
  }: {
    input: TraceDrawerReadInput;
    protections: Protections;
    rows: StoredResources;
  }): Promise<TraceResourceInfoDto> {
    const ownerProtections = await this.#owners.ownerProtections({
      viewerUserId: input.viewerUserId,
      ownerProjectIds: rows.map((row) => row.ownerProjectId),
    });
    return resourceInfoOf({ rows, protections, ownerProtections });
  }

  async traceEvents(input: TraceDrawerReadInput): Promise<DerivedTraceEvent[]> {
    const { authorization, protections } = await this.#open(input);
    const events = await this.deps.reads.readTraceEvents({
      authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      reads: "spans",
    });
    return this.#owners.protectEvents({
      viewerUserId: input.viewerUserId,
      events,
      reader: protections,
    });
  }

  /**
   * Each span's LangWatch signal buckets, opened as the span tree is: the trace's member, its
   * withholding asked first. Buckets name attribute prefixes, never content, so no owner redacts.
   */
  async langwatchSignals(input: TraceDrawerReadInput): Promise<SpanLangwatchSignals[]> {
    const { authorization } = await this.#open(input);
    const rows = await this.deps.reads.readLangwatchSignals({
      authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      reads: "spans",
    });
    return rows.map((row) => ({
      spanId: row.spanId,
      signals: row.signals,
      ...(row.ownerProjectId === undefined ? {} : { ownerProjectId: row.ownerProjectId }),
    }));
  }

  async #open(input: TraceDrawerReadInput): Promise<OpenedTrace> {
    const authorization = await this.deps.reads.authorizationForTrace({
      authorization: input.authorization,
      traceId: input.traceId,
      tenantId: input.tenantId,
    });
    const protections = await this.deps.reads.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
      authorization,
    });
    await this.deps.reads.assertTraceNotWithheld({
      authorization,
      traceId: input.traceId,
      ...(input.occurredAtMs === undefined ? {} : { occurredAtMs: input.occurredAtMs }),
      protections,
    });
    return { authorization, protections };
  }

  /**
   * The header's `braided`: whole-trace totals with the braided spans the reader sees, and their
   * owners. A trace without them, or a proof without braids, adds nothing and sends no statement;
   * each owner's cost counts only where its own protections show this viewer cost.
   */
  async #braidedTotals(
    input: TraceDrawerReadInput & { tenantId: string; header: TraceHeader; canSeeCosts: boolean },
  ): Promise<Pick<TraceHeader, "braided">> {
    if (!readsBraidedSpans(input.authorization)) return {};
    const totals = await this.deps.totals.ownerTotals({
      authorization: await this.deps.reads.authorizationForTrace(input),
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs ?? input.header.timestamp,
    });
    if (totals.length === 0) return {};
    const ownerProjectIds = totals.map((owner) => owner.ownerProjectId);
    const [owners, ownerProtections] = await Promise.all([
      this.deps.braids.describeOwners({ ownerProjectIds, viewerUserId: input.viewerUserId }),
      this.#owners.ownerProtections({ viewerUserId: input.viewerUserId, ownerProjectIds }),
    ]);
    return {
      braided: braidedTraceSummaryOf({
        header: input.header,
        owners,
        totals,
        canSeeCosts: input.canSeeCosts,
        costVisibleOwners: new Set(
          ownerProjectIds.filter((id) => ownerProtections.get(id)?.canSeeCosts === true),
        ),
      }),
    };
  }
}
