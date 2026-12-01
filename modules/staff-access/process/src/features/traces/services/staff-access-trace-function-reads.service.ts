import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_TRACE_LIMITS,
  StaffFunctionBadInputError,
  StaffFunctionNotFoundError,
  StaffTraceQueryRefusedError,
  StaffTracesNotConfiguredError,
  type STAFF_ACCESS_TRACE_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type { TempoTarget } from "../../../channels/staff-access.channels.ts";
import type { TempoChannel, TempoSpans } from "../../../channels/tempo.channel.ts";
import {
  isoOfMs,
  pageOf,
  type StaffAccessFunctionCall,
  type StaffAccessFunctionRuns,
} from "../../../rules/staff-access-function.rules.ts";
import { TRACE_SELECTED_FIELDS } from "../rules/trace-field.rules.ts";
import { seriesAnswerOf, spanAnswerOf, tagsAnswerOf } from "../rules/trace-span-answer.rules.ts";
import {
  belongsToTenant,
  tenantConditionOf,
  type TraceTenant,
  type TraceTenantReach,
} from "../rules/trace-tenancy.rules.ts";
import { traceQlOf } from "../rules/traceql-query.rules.ts";
import type { StaffAccessTraceSlotsService } from "./staff-access-trace-slots.service.ts";
import { TraceQlParserService } from "./traceql-parser.service.ts";

const LIMITS = STAFF_ACCESS_TRACE_LIMITS;
/** The most projects one query names. */
export const MAX_QUERY_PROJECTS = 100;
/** Below Tempo's own limit on a query's size. */
const MAX_SENT_QUERY_LENGTH = 100_000;
const PAGE_SIZE = 200;
const DEFAULT_POINTS = 60;
/** Both ends of a window are answered, and one more where it does not start on a step. */
const MAX_POINTS = LIMITS.maxMetricsWindowSeconds / LIMITS.minStepSeconds + 2;
const EVERY_SPAN = "{ }";

type OrgInput = StaffAccessFunctionInput<"org.traces">;
type PlatformInput = StaffAccessFunctionInput<"platform.traces">;
type SearchInput = OrgInput | PlatformInput;
type SpanPage = StaffAccessFunctionOutput<"org.traces">;
type Coverage = SpanPage["coverage"];
type Tenant = TraceTenant & TraceTenantReach;
type Window = Readonly<{ startSeconds: number; endSeconds: number }>;

type TraceReadsDeps = Readonly<{
  tempo: TempoTarget;
  slots: Pick<StaffAccessTraceSlotsService, "run">;
  projects: Pick<ProjectApi, "listIdsByOrganization" | "listByOrganization">;
  /** The two guards of an organization's read; each must hold alone, so a test replaces one. */
  tenancy?: Readonly<{
    conditionOf: typeof tenantConditionOf;
    belongs: typeof belongsToTenant;
  }>;
}>;

/** The trace ops functions' reads of the deployment's own Tempo (ADR-202). */
export class StaffAccessTraceFunctionReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_TRACE_FUNCTIONS>;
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
    const series = await this.metrics({ input, window, tempo, isExpired: isExpired(coverage) });
    return { ...empty, coverage: { ...coverage, capped: series.truncated }, series, tags: null };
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
    const seconds = window.endSeconds - window.startSeconds;
    const stepSeconds = input.step ?? Math.max(LIMITS.minStepSeconds, Math.ceil(seconds / DEFAULT_POINTS));
    const found = expired
      ? []
      : await tempo.queryMetrics({ ...window, q: traceQlOf({ query }), stepSeconds });
    const items = found
      .slice(0, LIMITS.maxSeries)
      .map((series) => seriesAnswerOf({ series, maxPoints: MAX_POINTS }));
    return {
      items,
      total: found.length,
      truncated: found.length > items.length,
      nextCursor: null,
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
    tenant?: Tenant;
  }): Promise<SpanPage> {
    const found =
      input.traceId === undefined
        ? await this.search({ input, at, tempo, tenant })
        : await this.trace({ input, traceId: input.traceId, at, tempo });
    const own = found.spans.filter(
      (span) => tenant === undefined || this.tenancy.belongs({ span, tenant }),
    );
    const rows = own.slice(0, LIMITS.maxSpans);
    const page = pageOf({
      rows,
      keyOf: (span) =>
        `${span.startNanos.toString().padStart(20, "0")}/${span.traceId}/${span.spanId}`,
      name,
      limit: PAGE_SIZE,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    });
    const isMissing = input.traceId !== undefined && own.length === 0;
    return {
      ...page,
      items: page.items.map((span) => spanAnswerOf({ span, tenant })),
      coverage: {
        ...found.coverage,
        ...(isMissing && found.coverage.state === "covered" ? { state: "unknown" } : {}),
        capped: found.isCapped || own.length > rows.length,
      },
    };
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
    tenant?: Tenant | undefined;
  }): Promise<TempoSpans & { coverage: Coverage }> {
    const query = TraceQlParserService.create({ query: input.q ?? EVERY_SPAN }).parse();
    if (query.isMetrics) {
      throw new StaffTraceQueryRefusedError({ reason: "a metrics query is not a span search" });
    }
    const q = traceQlOf({
      query,
      ...(tenant ? { condition: this.tenancy.conditionOf(tenant) } : {}),
      stage: `select(${TRACE_SELECTED_FIELDS.join(", ")})`,
    });
    if (q.length > MAX_SENT_QUERY_LENGTH) {
      throw new StaffTraceQueryRefusedError({
        reason: "it is too long once the organization's projects are added, so pass a projectId",
      });
    }
    const window = windowOf({ input, at });
    const coverage = coverageOf({ window, at });
    if (isExpired(coverage)) return { spans: [], isCapped: false, coverage };
    const found = await tempo.search({
      ...window,
      q,
      limit: input.limit ?? LIMITS.defaultTraces,
      spansPerTrace: input.spss ?? LIMITS.defaultSpansPerTrace,
    });
    return { ...found, coverage };
  }

  private async trace({
    input,
    traceId,
    at,
    tempo,
  }: {
    input: SearchInput;
    traceId: string;
    at: Instant;
    tempo: TempoChannel;
  }): Promise<TempoSpans & { coverage: Coverage }> {
    if (input.q !== undefined) {
      throw new StaffFunctionBadInputError({ issues: ["q: not read together with a traceId"] });
    }
    const isBounded = input.start !== undefined || input.end !== undefined;
    const window = isBounded ? windowOf({ input, at }) : undefined;
    const coverage = coverageOf({ window, at });
    if (isExpired(coverage)) return { spans: [], isCapped: false, coverage };
    const found = await tempo.findTrace({ traceId: traceId.toLowerCase(), ...window });
    return { ...found, coverage };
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

  /** The approved organization's ids and page slugs, or one project's when one is asked for. */
  private async tenantOf({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId?: string | undefined;
  }): Promise<Tenant> {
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
      projectSlugs: live.data.map((project) => project.slug),
      isWholeOrganization: projectId === undefined,
    };
  }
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
    throw new StaffFunctionBadInputError({ issues: [`the window spans at most ${maxSeconds / 3600} hours`] });
  }
  return { startSeconds, endSeconds };
}

function coverageOf({ window, at }: { window?: Window | undefined; at: Instant }): Coverage {
  const kept = { retentionHours: LIMITS.retentionHours, capped: false };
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
