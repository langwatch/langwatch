import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_TRACE_LIMITS,
  StaffFunctionBadInputError,
  StaffFunctionNotFoundError,
  StaffTraceStoreUnavailableError,
  StaffTraceTooLargeError,
  StaffTraceQueryRefusedError,
  StaffTracesNotConfiguredError,
  type STAFF_ACCESS_TRACE_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type { TempoTarget } from "../../../channels/staff-access.channels.ts";
import type { TempoChannel, TempoSpan, TempoSpans } from "../../../channels/tempo.channel.ts";
import {
  isoOfMs,
  pageOf,
  type StaffAccessFunctionCall,
  type StaffAccessCalledFunctionRuns,
} from "../../../rules/staff-access-function.rules.ts";
import { TRACE_SELECTED_FIELDS } from "../rules/trace-field.rules.ts";
import {
  idsOfSeries,
  idsOfSpan,
  type KnownTraceIds,
  seriesAnswerOf,
  spanAnswerOf,
  tagsAnswerOf,
} from "../rules/trace-span-answer.rules.ts";
import {
  belongsToTenant,
  tenantConditionOf,
  type BrowserMark,
  type TraceTenant,
} from "../rules/trace-tenancy.rules.ts";
import { TOP_LEVEL_UI_SEGMENTS } from "../rules/trace-vocabulary.rules.ts";
import { traceQlOf, type TraceQlQuery } from "../rules/traceql-query.rules.ts";
import type { StaffAccessTraceSlotsService } from "./staff-access-trace-slots.service.ts";
import { TraceQlParserService } from "./traceql-parser.service.ts";

const LIMITS = STAFF_ACCESS_TRACE_LIMITS;
/** The most projects one query names. */
export const MAX_QUERY_PROJECTS = 100;
/** The address beside the query: its path and the other parameters. */
const SENT_BESIDE_QUERY = 200;
const MAX_TRAIL_QUERY_LENGTH = 4_000;
const PAGE_SIZE = 200;
const DEFAULT_POINTS = 60;
/** Both ends of a window are answered, and one more where it does not start on a step. */
const MAX_POINTS = LIMITS.maxMetricsWindowSeconds / LIMITS.minStepSeconds + 2;
const EVERY_SPAN = "{ }";
const UNKNOWN_ID = "it names an organization or project this read does not answer";
const NO_SPANS: TempoSpans = { spans: [], cappedTraceIds: new Set() };

type OrgInput = StaffAccessFunctionInput<"org.traces">;
type PlatformInput = StaffAccessFunctionInput<"platform.traces">;
type SearchInput = OrgInput | PlatformInput;
type SpanPage = StaffAccessFunctionOutput<"org.traces">;
type Coverage = SpanPage["coverage"];
type Covered = Readonly<{ coverage: Coverage }>;
type Window = Readonly<{ startSeconds: number; endSeconds: number }>;

type TraceReadsDeps = Readonly<{
  tempo: TempoTarget;
  slots: Pick<StaffAccessTraceSlotsService, "run">;
  projects: Pick<ProjectApi, "listIdsByOrganization" | "listByOrganization" | "listNamesByIds">;
  organizations: Pick<OrganizationApi, "findForOperators">;
  /** What a deployment's collector writes on the spans of its browser receiver, where it does. */
  browserMark?: BrowserMark | undefined;
  /** The two guards of an organization's read; each must hold alone, so a test replaces one. */
  tenancy?: Readonly<{
    conditionOf: typeof tenantConditionOf;
    belongs: typeof belongsToTenant;
  }>;
}>;

/** The trace ops functions' reads of the deployment's own Tempo (ADR-202). */
export class StaffAccessTraceFunctionReadsService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_TRACE_FUNCTIONS>;
  private readonly tenancy: NonNullable<TraceReadsDeps["tenancy"]>;

  private constructor(private readonly deps: TraceReadsDeps) {
    this.tenancy = deps.tenancy ?? { conditionOf: tenantConditionOf, belongs: belongsToTenant };
    this.reads = {
      "org.traces": (call) => this.organizationTraces(call),
      "platform.traces": (call) => this.platformTraces(call),
    };
  }

  static create(deps: TraceReadsDeps): StaffAccessTraceFunctionReadsService {
    return new StaffAccessTraceFunctionReadsService(deps);
  }

  /**
   * @throws {StaffFunctionNotFoundError} for a project of another organization
   * @throws {StaffTraceQueryRefusedError} for a query the reader does not take
   */
  private async organizationTraces({
    input,
    organizationId,
    at,
    call,
  }: {
    input: OrgInput;
    organizationId: string;
    at: Instant;
    call: StaffAccessFunctionCall;
  }): Promise<SpanPage> {
    const tempo = this.tempo(call);
    const tenant = await this.tenantOf({ organizationId, projectId: input.projectId });
    return this.spans({ name: "org.traces", input, at, tempo, tenant });
  }

  private async platformTraces({
    input,
    at,
    call,
  }: {
    input: PlatformInput;
    at: Instant;
    call: StaffAccessFunctionCall;
  }): Promise<StaffAccessFunctionOutput<"platform.traces">> {
    const tempo = this.tempo(call);
    const read = input.read ?? "spans";
    if (read === "spans") {
      const page = await this.spans({ name: "platform.traces", input, at, tempo });
      return { ...page, series: null, tags: null };
    }
    if (input.traceId !== undefined) {
      throw new StaffFunctionBadInputError({ issues: ["traceId: only read as spans"] });
    }
    const window = windowOf({
      input,
      at,
      maxSeconds: read === "metrics" ? LIMITS.maxMetricsWindowSeconds : LIMITS.maxWindowSeconds,
    });
    const coverage = coverageOf({ window, at });
    const empty = { items: [], total: 0, truncated: false, nextCursor: null };
    if (read === "tags") {
      const tags = coverage.state === "expired" ? [] : await tempo.findTags(window);
      return { ...empty, coverage, series: null, tags: tagsAnswerOf(tags) };
    }
    const { page, isCapped } = await this.metrics({
      input,
      window,
      tempo,
      isExpired: isExpired(coverage),
    });
    return { ...empty, coverage: { ...coverage, capped: isCapped }, series: page, tags: null };
  }

  private async metrics({
    input,
    window,
    tempo,
    isExpired: expired,
  }: {
    input: PlatformInput;
    window: Window;
    tempo: TempoChannel;
    isExpired: boolean;
  }) {
    const query = TraceQlParserService.create({ query: input.q ?? "" }).parse();
    if (!query.isMetrics) {
      throw new StaffTraceQueryRefusedError({ reason: "a metrics read ends with a metric" });
    }
    await this.assertIdsExist(query);
    const seconds = window.endSeconds - window.startSeconds;
    const stepSeconds =
      input.step ?? Math.max(LIMITS.minStepSeconds, Math.ceil(seconds / DEFAULT_POINTS));
    const found = expired
      ? { series: [], isPartial: false }
      : await tempo.queryMetrics({ ...window, q: sentOf(traceQlOf({ query })), stepSeconds });
    const series = found.series.slice(0, LIMITS.maxSeries);
    const known = await this.knownIds(series.flatMap(idsOfSeries));
    const isCut = series.some(({ points }) => points.length > MAX_POINTS);
    return {
      isCapped: found.isPartial || isCut || found.series.length > series.length,
      page: {
        items: series.map((one) => seriesAnswerOf({ series: one, known, maxPoints: MAX_POINTS })),
        total: found.series.length,
        truncated: found.series.length > series.length,
        nextCursor: null,
      },
    };
  }

  private async spans({
    name,
    input,
    at,
    tempo,
    tenant,
  }: {
    name: "org.traces" | "platform.traces";
    input: SearchInput;
    at: Instant;
    tempo: TempoChannel;
    tenant?: TraceTenant;
  }): Promise<SpanPage> {
    const found =
      input.traceId === undefined
        ? await this.search({ input, at, tempo, tenant })
        : await this.trace({ input, traceId: input.traceId, at, tempo, tenant });
    const own = found.spans.filter((span) => this.isAnswered({ span, tenant }));
    // Only after the check above: a span that is not the tenant's never hides one that is.
    const readable = [
      ...new Map(
        own
          .filter((span) => span.isReadable)
          .toReversed()
          .map((span) => [`${span.traceId}/${span.spanId}`, span] as const),
      ).values(),
    ];
    const rows = readable.slice(0, LIMITS.maxSpans);
    const page = pageOf({
      rows,
      keyOf: (span) =>
        `${span.startNanos.toString().padStart(20, "0")}/${span.traceId}/${span.spanId}`,
      name,
      limit: PAGE_SIZE,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    });
    const known = tenant
      ? knownOf(tenant)
      : await this.knownIds(page.items.flatMap((span) => idsOfSpan(span)));
    const isMissing = input.traceId !== undefined && own.length === 0;
    const unreadableSpans = own.filter((span) => !span.isReadable).length;
    const limit = input.traceId === undefined ? (input.limit ?? LIMITS.defaultTraces) : Infinity;
    const traceIds = new Set(own.map((span) => span.traceId));
    return {
      ...page,
      items: page.items.map((span) =>
        spanAnswerOf({
          span,
          known,
          organizationId: tenant?.organizationId,
          mark: this.deps.browserMark,
        }),
      ),
      coverage: {
        ...found.coverage,
        ...(isMissing && found.coverage.state === "covered" ? { state: "unknown" } : {}),
        unreadableSpans,
        capped:
          unreadableSpans > 0 ||
          traceIds.size >= limit ||
          readable.length > rows.length ||
          [...traceIds].some((traceId) => found.cappedTraceIds.has(traceId)),
      },
    };
  }

  private isAnswered({
    span,
    tenant,
  }: {
    span: TempoSpan;
    tenant?: TraceTenant | undefined;
  }): boolean {
    return (
      tenant === undefined || this.tenancy.belongs({ span, tenant, mark: this.deps.browserMark })
    );
  }

  private async search({
    input,
    at,
    tempo,
    tenant,
  }: {
    input: SearchInput;
    at: Instant;
    tempo: TempoChannel;
    tenant?: TraceTenant | undefined;
  }): Promise<TempoSpans & Covered> {
    const query = TraceQlParserService.create({ query: input.q ?? EVERY_SPAN }).parse();
    if (query.isMetrics) {
      throw new StaffTraceQueryRefusedError({ reason: "a metrics query is not a span search" });
    }
    if (tenant) assertOwnIds({ query, tenant });
    else await this.assertIdsExist(query);
    const q = this.searchOf({ query, tenant });
    const window = windowOf({ input, at });
    const coverage = coverageOf({ window, at });
    if (isExpired(coverage)) return { ...NO_SPANS, coverage };
    const found = await tempo.search({
      ...window,
      q,
      limit: input.limit ?? LIMITS.defaultTraces,
      spansPerTrace: input.spss ?? LIMITS.defaultSpansPerTrace,
    });
    return { ...found, coverage };
  }

  /** The query as sent: the tenant's condition on every selector, and the fields read back. */
  private searchOf({
    query,
    tenant,
  }: {
    query: TraceQlQuery;
    tenant?: TraceTenant | undefined;
  }): string {
    const mark = this.deps.browserMark;
    const selected = [...TRACE_SELECTED_FIELDS, ...(mark ? [`.${mark.key}`] : [])];
    return sentOf(
      traceQlOf({
        query,
        ...(tenant ? { condition: this.tenancy.conditionOf(tenant) } : {}),
        stage: `select(${selected.join(", ")})`,
      }),
    );
  }

  private async trace({
    input,
    traceId,
    at,
    tempo,
    tenant,
  }: {
    input: SearchInput;
    traceId: string;
    at: Instant;
    tempo: TempoChannel;
    tenant?: TraceTenant | undefined;
  }): Promise<TempoSpans & Covered> {
    if (input.q !== undefined) {
      throw new StaffFunctionBadInputError({ issues: ["q: not read together with a traceId"] });
    }
    const isBounded = input.start !== undefined || input.end !== undefined;
    const window = isBounded ? windowOf({ input, at }) : undefined;
    const coverage = coverageOf({ window, at });
    if (isExpired(coverage)) return { ...NO_SPANS, coverage };
    const read = { traceId: traceId.toLowerCase(), window, tempo };
    const found = tenant
      ? await this.ownTrace({ ...read, at, tenant })
      : await tempo.findTrace({ traceId: read.traceId, ...window });
    return { ...found, coverage };
  }

  /**
   * A trace an organization names, read by its id only once a search found a span of its own in
   * it. Anything else, a failing store included, answers as a trace that holds nothing.
   */
  private async ownTrace({
    traceId,
    window,
    tempo,
    at,
    tenant,
  }: {
    traceId: string;
    window: Window | undefined;
    tempo: TempoChannel;
    at: Instant;
    tenant: TraceTenant;
  }): Promise<TempoSpans> {
    const query = TraceQlParserService.create({ query: `{ trace:id = "${traceId}" }` }).parse();
    const q = this.searchOf({ query, tenant });
    try {
      const found = await tempo.search({
        ...(window ?? retentionOf(at)),
        q,
        limit: 1,
        spansPerTrace: LIMITS.maxSpansPerTrace,
      });
      const isOwn = found.spans.some((span) => this.isAnswered({ span, tenant }));
      return isOwn ? await tempo.findTrace({ traceId, ...window }) : NO_SPANS;
    } catch (error) {
      if (isStoreFailure(error)) return NO_SPANS;
      throw error;
    }
  }

  /** @throws {StaffTraceQueryRefusedError} for an id of no organization or project */
  private async assertIdsExist({ ids }: TraceQlQuery): Promise<void> {
    const known = await this.knownIds(ids);
    const exists = (id: string) => known.organizationIds.has(id) || known.projectIds.has(id);
    if (!ids.every(exists)) {
      throw new StaffTraceQueryRefusedError({ reason: UNKNOWN_ID });
    }
  }

  private async knownIds(ids: readonly string[]): Promise<KnownTraceIds> {
    const named = [...new Set(ids)];
    if (named.length === 0) return { organizationIds: new Set(), projectIds: new Set() };
    const [organizations, projects] = await Promise.all([
      this.deps.organizations.findForOperators({ organizationIds: named }),
      this.deps.projects.listNamesByIds({ projectIds: named }),
    ]);
    return {
      organizationIds: new Set(organizations.map((organization) => organization.id)),
      projectIds: new Set(projects.map((project) => project.id)),
    };
  }

  /** The store for one call: each read holds a slot and stops when the caller goes away. */
  private tempo(call: StaffAccessFunctionCall): TempoChannel {
    if (!this.deps.tempo.configured) throw new StaffTracesNotConfiguredError();
    const { channel } = this.deps.tempo;
    const { signal } = call;
    const held = <Answer>(read: () => Promise<Answer>) => this.deps.slots.run({ call, read });
    return {
      search: (input) => held(() => channel.search({ ...input, signal })),
      findTrace: (input) => held(() => channel.findTrace({ ...input, signal })),
      queryMetrics: (input) => held(() => channel.queryMetrics({ ...input, signal })),
      findTags: (input) => held(() => channel.findTags({ ...input, signal })),
    };
  }

  /** A call's input as its trail row keeps it: the query in its canonical form, or none. */
  trailInputOf(input: unknown): unknown {
    if (typeof input !== "object" || input === null || !("q" in input)) return input;
    const { q, ...rest } = input;
    return { ...rest, q: typeof q === "string" ? (pickCanonical(q) ?? null) : null };
  }

  /** The approved organization's ids and page slugs, or one project's when one is asked for. */
  private async tenantOf({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId?: string | undefined;
  }): Promise<TraceTenant> {
    const own = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (projectId !== undefined && !own.includes(projectId)) throw new StaffFunctionNotFoundError();
    const projectIds = projectId === undefined ? own : [projectId];
    if (projectIds.length > MAX_QUERY_PROJECTS) {
      throw new StaffTraceQueryRefusedError({
        reason: `the organization holds more than ${MAX_QUERY_PROJECTS} projects, so pass a projectId`,
      });
    }
    const live = await this.deps.projects.listByOrganization({
      organizationId,
      page: 1,
      limit: MAX_QUERY_PROJECTS,
      projectIds: [...projectIds],
      includeGovernance: true,
    });
    return {
      organizationId,
      projectIds,
      projectSlugs: live.data.map((project) => project.slug).filter(isPageSlug),
      isWholeOrganization: projectId === undefined,
    };
  }
}

/** A project whose slug is a page outside every project has no page path of its own. */
const isPageSlug = (slug: string): boolean =>
  slug !== "" && !TOP_LEVEL_UI_SEGMENTS.has(slug.toLowerCase());

const knownOf = (tenant: TraceTenant): KnownTraceIds => ({
  organizationIds: new Set([tenant.organizationId]),
  projectIds: new Set(tenant.projectIds),
});

/** @throws {StaffTraceQueryRefusedError} for an id that is not the tenant's */
function assertOwnIds({ query, tenant }: { query: TraceQlQuery; tenant: TraceTenant }): void {
  const own = new Set([tenant.organizationId, ...tenant.projectIds]);
  if (!query.ids.every((id) => own.has(id))) {
    throw new StaffTraceQueryRefusedError({ reason: UNKNOWN_ID });
  }
}

/** @throws {StaffTraceQueryRefusedError} for a query too long to send as an address */
function sentOf(q: string): string {
  const length = new URLSearchParams({ q }).toString().length + SENT_BESIDE_QUERY;
  if (length <= LIMITS.maxSentLength) return q;
  throw new StaffTraceQueryRefusedError({
    reason: "it is too long to send, so write fewer selectors or pass a projectId",
  });
}

function pickCanonical(q: string): string | undefined {
  try {
    const query = TraceQlParserService.create({ query: q }).parse();
    return traceQlOf({ query }).slice(0, MAX_TRAIL_QUERY_LENGTH);
  } catch {
    return undefined;
  }
}

const isStoreFailure = (error: unknown): boolean =>
  error instanceof StaffTraceStoreUnavailableError || error instanceof StaffTraceTooLargeError;

function retentionOf(at: Instant): Window {
  const endSeconds = Math.ceil(at.epochMilliseconds / 1000);
  return { startSeconds: endSeconds - LIMITS.retentionHours * 60 * 60, endSeconds };
}

/** @throws {StaffFunctionBadInputError} when it ends before it starts or spans over the limit */
function windowOf({
  input,
  at,
  maxSeconds = LIMITS.maxWindowSeconds,
}: {
  input: SearchInput;
  at: Instant;
  maxSeconds?: number;
}): Window {
  const endSeconds = input.end ?? Math.ceil(at.epochMilliseconds / 1000);
  const startSeconds = input.start ?? endSeconds - LIMITS.defaultWindowSeconds;
  if (endSeconds <= startSeconds) {
    throw new StaffFunctionBadInputError({ issues: ["end must be after start"] });
  }
  if (endSeconds - startSeconds > maxSeconds) {
    throw new StaffFunctionBadInputError({
      issues: [`the window spans at most ${maxSeconds / 3600} hours`],
    });
  }
  return { startSeconds, endSeconds };
}

function coverageOf({ window, at }: { window?: Window | undefined; at: Instant }): Coverage {
  const kept = { retentionHours: LIMITS.retentionHours, capped: false, unreadableSpans: 0 };
  if (!window) return { from: null, until: null, state: "covered", ...kept };
  const oldest = at.epochMilliseconds / 1000 - LIMITS.retentionHours * 60 * 60;
  const started = window.startSeconds < oldest ? "partly_expired" : "covered";
  return {
    from: isoOfMs(window.startSeconds * 1000),
    until: isoOfMs(window.endSeconds * 1000),
    state: window.endSeconds <= oldest ? "expired" : started,
    ...kept,
  };
}

const isExpired = (coverage: Coverage): boolean => coverage.state === "expired";
