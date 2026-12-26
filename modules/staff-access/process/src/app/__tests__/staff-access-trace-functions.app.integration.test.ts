/**
 * The trace ops functions through the staff access module, over memory twins and an HTTP fake
 * of Tempo that evaluates the TraceQL it receives (support/fake-tempo.ts).
 * @see modules/staff-access/specs/staff-access-functions-traces.feature
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpStaffAccessChannels } from "../../channels/http/http.staff-access.channels.ts";
import { HttpTempoChannel } from "../../channels/http/http.tempo.channel.ts";
import { MemoryStaffAccessChannels } from "../../channels/memory/memory.staff-access.channels.ts";
import {
  belongsToTenant,
  type BrowserMark,
  tenantConditionOf,
} from "../../features/traces/rules/trace-tenancy.rules.ts";
import { StaffAccessTraceFunctionReadsService } from "../../features/traces/services/staff-access-trace-function-reads.service.ts";
import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { FakeTempo, type StoredSpan } from "./support/fake-tempo.ts";
import { selectorsOf } from "./support/fake-traceql.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const NOW_MS = Date.parse("2026-11-02T10:00:00Z");
const NOW = NOW_MS / 1000;
const HOUR = 3_600;
const SHARED = "0af7651916cd43dd8448eb211c80319c";
const PROJECTS = new Map([
  [
    ACME.id,
    [
      { id: "project_acme", slug: "acme" },
      { id: "project_acme_lab", slug: "acme-lab" },
    ],
  ],
  [GLOBEX.id, [{ id: "project_globex", slug: "acme-two" }]],
]);

let tempo: FakeTempo;
let nextSpan = 0;
beforeEach(async () => {
  nextSpan = 0;
  tempo = await FakeTempo.start();
});
afterEach(() => tempo.stop());

/** One stored span, in a trace of its own unless one is named. */
function stored(span: Partial<StoredSpan>): StoredSpan {
  nextSpan += 1;
  const id = nextSpan.toString(16).padStart(16, "0");
  const made = {
    traceId: id.padStart(32, "0"),
    spanId: id,
    name: "POST /api/collector",
    service: "langwatch-app",
    startMs: NOW_MS - 60_000 + nextSpan,
    ...span,
  };
  tempo.spans.push(made);
  return made;
}

const onPage = (path: string, span: Partial<StoredSpan> = {}) =>
  stored({
    name: "navigation /:project/traces",
    service: "langwatch-app-browser",
    attributes: { "url.path": path, "langwatch.navigation.type": "resolved" },
    ...span,
  });

/** Spans of ACME and Globex, and one that names neither. */
function twoOrganizations() {
  const acme = [
    stored({ attributes: { "organization.id": ACME.id, "tenant.id": "project_acme" } }),
    stored({ name: "clickhouse.query", attributes: { "langwatch.tenant_id": "project_acme_lab" } }),
    onPage("/acme/traces"),
  ];
  const others = [
    stored({ attributes: { "organization.id": GLOBEX.id, "tenant.id": "project_globex" } }),
    stored({ name: "clickhouse.query", attributes: { "langwatch.tenant_id": "project_globex" } }),
    onPage("/acme-two/traces"),
    onPage("/globex/acme/traces"),
    stored({ attributes: {} }),
    stored({ attributes: { "organization.id": ACME.id, "tenant.id": "project_globex" } }),
  ];
  return { acme, others };
}

const idsOf = (spans: readonly { spanId: string }[]) => spans.map((span) => span.spanId).toSorted();

type Page = Readonly<{
  items: {
    spanId: string;
    organizationId: string | null;
    projectId: string | null;
    source: string;
    isVerified: boolean;
  }[];
  total: number;
  truncated: boolean;
  nextCursor: string | null;
  coverage: { state: string; capped: boolean; retentionHours: number; unreadableSpans: number };
  series: { items: { labels: object; values: number[] }[]; total: number } | null;
  tags: { known: string[]; withheldCount: number } | null;
}>;

type Projects = ReadonlyMap<string, readonly { id: string; slug: string }[]>;

/** A module over the fake Tempo; worlds over the same repositories are processes of one app. */
function world({
  configured = true,
  projects = PROJECTS,
  repositories = MemoryStaffAccessRepositories.create(),
  timeoutMs = 10_000,
}: {
  configured?: boolean;
  projects?: Projects;
  repositories?: ReturnType<typeof MemoryStaffAccessRepositories.create>;
  timeoutMs?: number;
} = {}) {
  const channel = HttpTempoChannel.create({
    endpoint: `${tempo.endpoint}/`,
    timeoutMs,
    maxBytes: 200_000,
  });
  return staffAccessWorld({
    repositories,
    pageProjects: projects,
    ...(configured ? { tempo: { configured: true, channel } } : {}),
  });
}

type FunctionName = "org.traces" | "platform.traces";

const sessionOf = (w: ReturnType<typeof world>, name: FunctionName) =>
  redeemedSession({
    world: w,
    scopes: name === "org.traces" ? ["org:metadata"] : ["ops:read"],
    functions: [name],
  });

async function called({
  name,
  input = {},
  w = world(),
}: {
  name: FunctionName;
  input?: object;
  w?: ReturnType<typeof world>;
}): Promise<Page> {
  const session = await sessionOf(w, name);
  const answer = await w.app.callFunction({ session, name, input });
  return answer.output as Page;
}

const orgTraces = (input?: object) => called({ name: "org.traces", ...(input ? { input } : {}) });
const platformTraces = (input?: object) =>
  called({ name: "platform.traces", ...(input ? { input } : {}) });

/** The reads for ACME with one of the two tenancy guards replaced. */
function readsWith(tenancy: {
  conditionOf?: typeof tenantConditionOf;
  belongs?: typeof belongsToTenant;
  mark?: BrowserMark;
}) {
  const { mark, ...guards } = tenancy;
  const service = StaffAccessTraceFunctionReadsService.create({
    slots: { run: ({ read }) => read() },
    tempo: {
      configured: true,
      channel: HttpTempoChannel.create({ endpoint: tempo.endpoint }),
    },
    projects: createApiFixture<ProjectApi>({
      listIdsByOrganization: async ({ organizationId }) =>
        (PROJECTS.get(organizationId) ?? []).map((project) => project.id),
      listByOrganization: async ({ organizationId }) =>
        ({ data: PROJECTS.get(organizationId) ?? [] }) as never,
    }),
    organizations: createApiFixture<OrganizationApi>({}),
    browserMark: mark,
    tenancy: { conditionOf: tenantConditionOf, belongs: belongsToTenant, ...guards },
  });
  return (input: { q?: string; traceId?: string }) =>
    service.reads["org.traces"]({
      input,
      organizationId: ACME.id,
      at: Temporal.Instant.fromEpochMilliseconds(NOW_MS),
      call: { requestId: "staffreq_1", approverUserId: "user_olivia", eventId: "staffevent_1" },
    });
}

describe("org.traces", () => {
  /** @scenario "org.traces answers the organization's server and browser spans" */
  it("answers ACME's spans and nothing of Globex", async () => {
    const { acme } = twoOrganizations();

    const page = await orgTraces({ q: "{ duration > 1ms }" });

    expect(idsOf(page.items)).toEqual(idsOf(acme));
    expect(page.items.every((item) => item.organizationId === ACME.id)).toBe(true);
    expect(new Set(page.items.map((item) => item.projectId))).toEqual(
      new Set(["project_acme", "project_acme_lab", null]),
    );
    expect(JSON.stringify(page)).not.toMatch(/globex|acme-two|url\.path|"\/acme/i);
    expect(page.coverage).toMatchObject({ state: "covered", retentionHours: 72 });
  });

  it.each(["{} >> {}", "{} || { status = error }", "{} !~ {} | {} | count() > 0"])(
    "sends every selector of %j with ACME's condition",
    async (q) => {
      await orgTraces({ q });

      const sent = tempo.asked[0]?.searchParams.get("q") ?? "";
      expect(selectorsOf(sent).length).toBeGreaterThan(1);
      expect(
        selectorsOf(sent).every((selector) =>
          selector.includes('span.organization.id = "org_acme"'),
        ),
      ).toBe(true);
      expect(sent).not.toContain("globex");
    },
  );

  /** @scenario "org.traces with the rewriter switched off still answers no other organization's span" */
  it("drops Globex's spans when the query was sent without the condition", async () => {
    const { acme } = twoOrganizations();

    const page = await readsWith({ conditionOf: () => "true" })({ q: "{}" });

    expect(tempo.asked[0]?.searchParams.get("q")).not.toContain(ACME.id);
    expect(idsOf(page.items)).toEqual(idsOf(acme));
  });

  /** @scenario "org.traces with the result check switched off still reads no other organization's span" */
  it("reads only ACME's spans when the check keeps everything", async () => {
    const { acme, others } = twoOrganizations();
    // The last names two organizations, which only the check can see.
    const mixed = others.at(-1);

    const page = await readsWith({ belongs: () => true })({ q: "{}" });

    expect(idsOf(page.items)).toEqual(idsOf([...acme, ...(mixed ? [mixed] : [])]));
    expect(JSON.stringify(page)).not.toMatch(/globex/i);
  });

  it("answers Globex's spans with both guards off, so each test above can fail", async () => {
    const { acme, others } = twoOrganizations();

    const page = await readsWith({ conditionOf: () => "true", belongs: () => true })({ q: "{}" });

    expect(page.items).toHaveLength(acme.length + others.length);
  });

  /** @scenario "org.traces answers only the organization's spans of a trace it names" */
  it("answers ACME's spans of a trace Globex shares", async () => {
    const parent = stored({
      traceId: SHARED,
      name: "GET /api/trace/globex-plan",
      attributes: { "organization.id": GLOBEX.id },
    });
    const own = stored({
      traceId: SHARED,
      parentId: parent.spanId,
      attributes: { "tenant.id": "project_acme" },
    });
    stored({ traceId: SHARED, attributes: {} });
    onPage("/acme-two/traces", { traceId: SHARED });

    const page = await orgTraces({ traceId: SHARED.toUpperCase() });

    expect(idsOf(page.items)).toEqual([own.spanId]);
    expect(page).toMatchObject({ total: 1, items: [{ parentId: parent.spanId }] });
    expect(JSON.stringify(page)).not.toMatch(/globex/i);
  });

  /** @scenario "org.traces refuses metrics, tag names and other organizations' projects" */
  it("refuses a metrics query, tag names and Globex's project before asking Tempo", async () => {
    expect(await codeOf(orgTraces({ q: "{} | rate()" }))).toBe("staff_trace_query_refused");
    expect(await codeOf(orgTraces({ read: "tags" }))).toBe("staff_function_bad_input");
    expect(await codeOf(orgTraces({ projectId: "project_globex" }))).toBe(
      "staff_function_not_found",
    );
    expect(await codeOf(orgTraces({ q: '{ span.url.path = "/acme" }' }))).toBe(
      "staff_trace_query_refused",
    );
    expect(await codeOf(orgTraces({ q: "{}", traceId: SHARED }))).toBe("staff_function_bad_input");
    expect(tempo.asked).toEqual([]);
  });

  /** @scenario "org.traces narrows to one project of the organization" */
  it("answers one project's spans", async () => {
    twoOrganizations();
    const onLabPage = onPage("/acme-lab/traces");

    const page = await orgTraces({ projectId: "project_acme_lab" });

    expect(idsOf(page.items)).toEqual(idsOf([{ spanId: "0000000000000002" }, onLabPage]));
  });

  /** @scenario "org.traces refuses an organization too large for one query" */
  it("asks for a project id when the organization holds too many projects", async () => {
    const many = Array.from({ length: 101 }, (_, at) => ({ id: `project_${at}`, slug: `s${at}` }));
    const w = staffAccessWorld({
      repositories: MemoryStaffAccessRepositories.create(),
      pageProjects: new Map([[ACME.id, many]]),
      tempo: {
        configured: true,
        channel: HttpTempoChannel.create({ endpoint: tempo.endpoint }),
      },
    });

    await expect(called({ name: "org.traces", w })).rejects.toMatchObject({
      code: "staff_trace_query_refused",
      meta: { reason: expect.stringContaining("projectId") },
    });
    await called({ name: "org.traces", w, input: { projectId: "project_7" } });
    expect(tempo.asked).toHaveLength(1);
  });

  it("refuses a query that grows too long with the organization's projects", async () => {
    const many = Array.from({ length: 100 }, (_, at) => ({
      id: `project_000000${at}000000000000000000000`,
      slug: `a-long-enough-project-slug-${at}`,
    }));
    const w = staffAccessWorld({
      repositories: MemoryStaffAccessRepositories.create(),
      pageProjects: new Map([[ACME.id, many]]),
      tempo: {
        configured: true,
        channel: HttpTempoChannel.create({ endpoint: tempo.endpoint }),
      },
    });
    const q = Array.from({ length: 8 }, () => "{}").join(" && ");

    expect(await codeOf(called({ name: "org.traces", w, input: { q } }))).toBe(
      "staff_trace_query_refused",
    );
    expect(tempo.asked).toEqual([]);
  });
});

describe("platform.traces", () => {
  /** @scenario "platform.traces answers spans of any organization" */
  it("answers spans of every organization and records the query", async () => {
    const { acme, others } = twoOrganizations();
    const w = world();
    const repositories = w.repositories;
    const session = await redeemedSession({
      world: w,
      scopes: ["ops:read"],
      functions: ["platform.traces"],
    });

    const answer = await w.app.callFunction({
      session,
      name: "platform.traces",
      input: { q: "{ duration > 1ms /* olivia@acme.test */ }", limit: 50 },
    });

    const page = answer.output as Page;
    expect(idsOf(page.items)).toEqual(idsOf([...acme, ...others]));
    expect(page.items.map((item) => item.organizationId)).toContain(GLOBEX.id);
    const trail = await repositories.events.findByRequest({ requestId: session.requestId });
    expect(trail.find((row) => row.functionName === "platform.traces")).toMatchObject({
      functionInput: JSON.stringify({ limit: 50, q: "{ (duration > 1ms) }" }),
      organizationId: null,
      status: 200,
      rowCount: 9,
    });
  });

  /** @scenario "platform.traces answers a metrics query as series" */
  it("answers a metrics query's series", async () => {
    tempo.series = [
      {
        labels: [{ key: "resource.service.name", value: { stringValue: "langwatch-app" } }],
        samples: [{ timestampMs: String(NOW_MS), value: 4.5 }, { timestampMs: String(NOW_MS) }],
        exemplars: [{ labels: [{ key: "trace:id", value: { stringValue: "globex" } }] }],
      },
    ];

    const page = await platformTraces({
      read: "metrics",
      q: "{ status = error } | rate() by (resource.service.name)",
      step: 60,
    });

    expect(page.series?.items).toEqual([
      {
        labels: { "resource.service.name": "langwatch-app" },
        times: ["2026-11-02T10:00:00.000Z", "2026-11-02T10:00:00.000Z"],
        values: [4.5, 0],
      },
    ]);
    const asked = tempo.asked[0];
    expect(asked?.pathname).toBe("/api/metrics/query_range");
    expect(Object.fromEntries(asked?.searchParams ?? [])).toEqual({
      q: "{ (status = error) } | rate() by(resource.service.name)",
      start: String(NOW - HOUR),
      end: String(NOW),
      step: "60s",
    });
  });

  it("refuses a metrics read without a metric, with too many points or of one trace", async () => {
    const metrics = (input: object) => codeOf(platformTraces({ read: "metrics", ...input }));

    expect(await metrics({ q: "{}" })).toBe("staff_trace_query_refused");
    expect(await metrics({})).toBe("staff_trace_query_refused");
    expect(await metrics({ q: "{} | rate()", step: 1 })).toBe("staff_function_bad_input");
    expect(await metrics({ q: "{} | rate()", traceId: SHARED })).toBe("staff_function_bad_input");
    expect(await codeOf(platformTraces({ q: "{} | rate()" }))).toBe("staff_trace_query_refused");
    expect(tempo.asked).toEqual([]);
  });

  it("cuts the series it answers and says so", async () => {
    tempo.series = Array.from({ length: 201 }, () => ({ labels: [], samples: [] }));

    const page = await platformTraces({ read: "metrics", q: "{} | rate()" });

    expect(page.series).toMatchObject({ total: 201, truncated: true });
    expect(page.series?.items).toHaveLength(200);
    expect(page.coverage.capped).toBe(true);
  });

  /** @scenario "platform.traces answers the allowlisted tag names Tempo holds" */
  it("answers known tag names and counts the withheld", async () => {
    tempo.tags = [
      { name: "span", tags: ["http.route", "olivia@acme.test", "url.path"] },
      { name: "resource", tags: ["service.name"] },
      { name: "intrinsic", tags: ["duration", "statusMessage"] },
    ];

    const page = await platformTraces({ read: "tags" });

    expect(page.tags).toEqual({
      known: ["duration", "resource.service.name", "span.http.route"],
      withheldCount: 3,
    });
    expect(page.items).toEqual([]);
  });

  /** @scenario "platform.traces is not reachable from an organization session" */
  it("is refused to an organization request", async () => {
    const w = world();
    const agent = await w.enrol();

    expect(
      await codeOf(
        w.app.createRequest({
          session: agent.session,
          body: requestBody({ scopes: ["org:metadata"], functions: ["platform.traces"] }),
        }),
      ),
    ).toBe("staff_function_scope_mismatch");
  });
});

describe("what a caller or customer wrote", () => {
  const TEXTS = [
    "olivia@acme.test",
    "Summarise the merger contract",
    "sk-lw-Zx81kQpW",
    '{"invoice":"ACME-2291"}',
  ];

  /** @scenario "Emails, prompts, tokens and workflow inputs never come out of a trace" */
  it.each(TEXTS)("never comes out: %j", async (text) => {
    const everywhere = {
      ...Object.fromEntries(
        [
          "http.route",
          "http.status_code",
          "error.type",
          "langwatch.error.code",
          "langwatch.navigation.type",
          "langwatch.boot.outcome",
          "exception.message",
          "langwatch.input",
          "gen_ai.prompt",
          "user.email",
          "project.id",
        ].map((key) => [key, text]),
      ),
      "url.path": `/acme/${text}`,
    };
    const events = [
      {
        name: text,
        attributes: { "exception.type": text, "exception.message": text },
      },
    ];
    const hostile = { traceId: SHARED, statusMessage: text, status: "error" as const, events };
    stored({ ...hostile, name: text, attributes: everywhere });
    stored({ ...hostile, name: `GET /api/trace/${text}`, attributes: everywhere });
    const onPageOnly = Object.fromEntries(
      Object.entries(everywhere).filter(([key]) => key !== "project.id"),
    );
    onPage(`/acme/${text}`, { ...hostile, name: text, attributes: onPageOnly });
    stored({ ...hostile, name: text, service: text, attributes: everywhere });
    tempo.series = [
      {
        labels: [
          { key: "name", value: { stringValue: text } },
          { key: text, value: { stringValue: text } },
        ],
        samples: [],
      },
    ];
    tempo.tags = [{ name: "span", tags: [text] }];

    const answers = [
      await platformTraces({ q: "{}", spss: 10 }),
      await platformTraces({ traceId: SHARED }),
      await platformTraces({ read: "metrics", q: "{} | rate() by (name)" }),
      await platformTraces({ read: "tags" }),
      await orgTraces({ q: "{}", spss: 10 }),
      await orgTraces({ traceId: SHARED }),
    ];

    const written = JSON.stringify(answers);
    expect(answers[0]?.items).toHaveLength(4);
    expect(answers[1]?.items).toHaveLength(4);
    expect(answers[4]?.items).toHaveLength(1);
    expect(written).not.toContain(text);
    expect(written).not.toContain(JSON.stringify(text).slice(1, -1));
  });
});

describe("the limits of a trace read", () => {
  /** @scenario "A window past the retention says so instead of reading as no traces" */
  it("says a window is older than the retention", async () => {
    const expired = await platformTraces({ start: NOW - 80 * HOUR, end: NOW - 73 * HOUR });
    expect(expired).toMatchObject({ items: [], coverage: { state: "expired" } });
    for (const read of ["metrics", "tags"]) {
      const q = read === "metrics" ? "{} | rate()" : "{}";
      const window = { start: NOW - 79 * HOUR, end: NOW - 73 * HOUR };
      const answer = await platformTraces({ read, q, ...window });
      expect(answer.coverage.state).toBe("expired");
    }
    const bounded = { start: NOW - 80 * HOUR, end: NOW - 73 * HOUR, traceId: SHARED };
    expect((await orgTraces(bounded)).coverage.state).toBe("expired");
    expect(tempo.asked).toEqual([]);

    const partly = await platformTraces({ start: NOW - 80 * HOUR, end: NOW - 60 * HOUR });
    expect(partly.coverage.state).toBe("partly_expired");
    expect(await platformTraces({ traceId: SHARED })).toMatchObject({
      items: [],
      total: 0,
      coverage: { state: "unknown" },
    });
    expect((await orgTraces({ traceId: SHARED })).coverage.state).toBe("unknown");
  });

  /** @scenario "A window over 24 hours is refused" */
  it("refuses a window over 24 hours or that ends before it starts", async () => {
    const window = (start: number, end: number) => codeOf(platformTraces({ start, end }));

    expect(await window(NOW - 25 * HOUR, NOW)).toBe("staff_function_bad_input");
    expect(await window(NOW, NOW - HOUR)).toBe("staff_function_bad_input");
    expect(tempo.asked).toEqual([]);
  });

  it("answers only the spans of the window asked", async () => {
    const inside = stored({});
    stored({ startMs: NOW_MS - 5 * 3_600_000 });
    const window = { start: NOW - HOUR, end: NOW };

    expect(idsOf((await platformTraces({ q: "{}", ...window })).items)).toEqual([inside.spanId]);
  });

  it("answers a trace that starts at the end of the window, and none after it", async () => {
    const atEnd = stored({ startMs: NOW_MS });
    stored({ startMs: NOW_MS + 1_000 });

    const page = await platformTraces({ q: "{}", start: NOW - HOUR, end: NOW });

    expect(idsOf(page.items)).toEqual([atEnd.spanId]);
  });

  it("answers every span of a trace that runs into the window", async () => {
    const before = stored({ startMs: NOW_MS - HOUR * 1000 - 1_000 });
    const after = stored({ traceId: before.traceId, startMs: NOW_MS - HOUR * 1000 + 1_000 });
    const window = { start: NOW - HOUR, end: NOW };

    const page = await platformTraces({ q: "{}", ...window });

    expect(idsOf(page.items)).toEqual(idsOf([before, after]));
  });

  /** @scenario "A trace read pages over its spans" */
  it("pages over a trace's spans", async () => {
    const w = world();
    for (let at = 0; at < 450; at += 1) stored({ traceId: SHARED });
    const seen: string[] = [];
    let cursor: string | null = null;

    do {
      const page: Page = await called({
        name: "platform.traces",
        w,
        input: { traceId: SHARED, ...(cursor ? { cursor } : {}) },
      });
      seen.push(...page.items.map((item) => item.spanId));
      cursor = page.nextCursor;
    } while (cursor);

    expect(new Set(seen).size).toBe(450);
    expect(seen).toHaveLength(450);
  });

  it("says when Tempo reached the traces or spans asked for", async () => {
    for (let at = 0; at < 3; at += 1) stored({ traceId: SHARED });

    expect((await platformTraces({ spss: 2 })).coverage.capped).toBe(true);
    expect((await platformTraces({ spss: 3, limit: 1 })).coverage.capped).toBe(true);
    expect((await platformTraces({ spss: 3, limit: 2 })).coverage.capped).toBe(false);
  });

  it("answers at most a thousand spans of one trace and says so", async () => {
    const w = staffAccessWorld({
      repositories: MemoryStaffAccessRepositories.create(),
      tempo: {
        configured: true,
        channel: HttpTempoChannel.create({ endpoint: tempo.endpoint }),
      },
    });
    for (let at = 0; at < 1_001; at += 1) stored({ traceId: SHARED });

    const page = await called({ name: "platform.traces", w, input: { traceId: SHARED } });

    expect(page).toMatchObject({ total: 1_000, coverage: { capped: true } });
  });

  /** @scenario "A deployment without a trace store says traces are not configured" */
  it("is refused where no trace store is named", async () => {
    const w = world({ configured: false });

    for (const name of ["org.traces", "platform.traces"] as const) {
      expect(await codeOf(called({ name, w }))).toBe("staff_traces_not_configured");
    }
    const config = {
      publicBaseUrl: undefined,
      prometheusQueryEndpoint: undefined,
      tempoQueryEndpoint: undefined,
      logReaderEndpoint: undefined,
      logReaderTokenFile: undefined,
    };
    expect(HttpStaffAccessChannels.create({ config }).tempo.configured).toBe(false);
    expect(MemoryStaffAccessChannels.create().tempo.configured).toBe(false);
    expect(
      HttpStaffAccessChannels.create({
        config: { ...config, tempoQueryEndpoint: tempo.endpoint },
      }).tempo.configured,
    ).toBe(true);
  });

  /** @scenario "A trace store that fails is reported without its own words" */
  it.each([
    ["failed", 500],
    ["refused", 400],
  ])("reports %s and nothing Tempo wrote", async (reason, status) => {
    tempo.answering = (response) => response.writeHead(status).end("olivia@acme.test");

    const error = await platformTraces().catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ code: "staff_trace_store_unavailable", meta: { reason } });
    expect(JSON.stringify(error) + String(error)).not.toContain("olivia");
  });

  it("follows no redirect", async () => {
    let reached = 0;
    const elsewhere = createServer((_request, response) => {
      reached += 1;
      response.end("{}");
    });
    await new Promise<void>((listening) => elsewhere.listen(0, "127.0.0.1", listening));
    const location = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/`;
    tempo.answering = (response) => response.writeHead(302, { location }).end();

    try {
      await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "redirected" } });
      expect(reached).toBe(0);
    } finally {
      await new Promise((stopped) => elsewhere.close(stopped));
    }
  });

  it.each(["[1, 2", "[]", '"olivia@acme.test"', '{"traces":"olivia@acme.test"}'])(
    "reports an answer it cannot read: %j",
    async (body) => {
      tempo.answering = (response) => response.end(body);

      await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "unreadable" } });
    },
  );

  it("stops reading an answer past the byte cap", async () => {
    tempo.answering = (response) => response.end(`{"traces":"${"x".repeat(300_000)}"}`);

    expect(await codeOf(platformTraces())).toBe("staff_trace_too_large");
  });

  it("stops waiting at the timeout, before and during the answer", async () => {
    const w = world({ timeoutMs: 400 });
    const read = () => called({ name: "platform.traces", w });
    tempo.answering = () => undefined;
    await expect(read()).rejects.toMatchObject({ meta: { reason: "timeout" } });
    await vi.waitFor(() => expect(tempo.dropped).toBe(1));

    tempo.answering = (response) => void response.writeHead(200).write('{"traces":');
    await expect(read()).rejects.toMatchObject({ meta: { reason: "timeout" } });
    await vi.waitFor(() => expect(tempo.dropped).toBe(2));
  });

  it("reports a trace store that cannot be reached", async () => {
    const channel = HttpTempoChannel.create({ endpoint: "http://127.0.0.1:1" });

    await expect(channel.findTrace({ traceId: SHARED })).rejects.toMatchObject({
      meta: { reason: "unreachable" },
    });
  });
});

describe("a trace an organization names", () => {
  const globex = { traceId: SHARED, attributes: { "organization.id": GLOBEX.id } };
  const own = { traceId: SHARED, attributes: { "organization.id": ACME.id } };
  const absent = () => orgTraces({ traceId: "f".repeat(32) });
  const isById = (url: URL) => url.pathname.startsWith("/api/v2/traces/");

  /** @scenario "A trace without a span of the organization answers as one that does not exist" */
  it.each([
    ["whole", () => void stored(globex)],
    ["cut short", () => void (stored(globex), (tempo.isPartial = true))],
    ["too large", () => Array.from({ length: 1_500 }, () => stored(globex))],
    ["unreadable", () => void stored({ ...globex, over: { startTimeUnixNano: "NaN" } })],
    ["of many spans", () => Array.from({ length: 150 }, () => stored(globex))],
  ])("answers Globex's trace, %s, as none", async (_, seed) => {
    const none = await absent();
    seed();

    expect(await orgTraces({ traceId: SHARED })).toEqual(none);
    expect(none).toMatchObject({ items: [], coverage: { state: "unknown", capped: false } });
    expect(tempo.asked.filter(isById)).toEqual([]);
  });

  it.each([
    ["the search fails", "/api/search", 500],
    ["the search is refused", "/api/search", 400],
    ["the search is too large", "/api/search", 422],
    ["the trace fails", "/api/v2/traces/", 500],
    ["the trace is too large", "/api/v2/traces/", 422],
  ])("answers the same when %s", async (_, path, status) => {
    const none = await absent();
    const found = { spanID: "a", startTimeUnixNano: "1", attributes: [] as object[] };
    const value = (text: string) => ({ value: { stringValue: text } });
    found.attributes.push(
      { key: "organization.id", ...value(ACME.id) },
      { key: "service.name", ...value("langwatch-app") },
    );
    tempo.answering = (response, url) => {
      if (url.pathname.startsWith(path)) return void response.writeHead(status).end();
      response.end(JSON.stringify({ traces: [{ traceID: "1", spanSets: [{ spans: [found] }] }] }));
    };

    expect(await orgTraces({ traceId: SHARED })).toEqual(none);
  });

  it("is read by its id once a span of its own was found", async () => {
    const span = stored(own);
    stored(globex);

    const page = await orgTraces({ traceId: SHARED });

    expect(idsOf(page.items)).toEqual([span.spanId]);
    expect(tempo.asked.map(isById)).toEqual([false, true]);
    expect(tempo.asked[0]?.searchParams.get("q")).toContain(`trace:id = "${SHARED}"`);
    expect(tempo.asked[0]?.searchParams.get("limit")).toBe("1");
  });

  it("is not read by its id when the search's only span is not its own", async () => {
    stored(globex);

    await readsWith({ conditionOf: () => "true" })({ traceId: SHARED });

    expect(tempo.asked.map(isById)).toEqual([false]);
  });

  /** @scenario "A cap is said only for the organization's own traces" */
  it("says it was cut short only when it holds a span of its own", async () => {
    stored(own);
    tempo.isPartial = true;

    expect((await orgTraces({ traceId: SHARED })).coverage.capped).toBe(true);
  });
});

describe("what a search says it left out", () => {
  const globex = { traceId: SHARED, attributes: { "organization.id": GLOBEX.id } };

  it("says nothing of a Globex trace Tempo cut", async () => {
    const withoutCondition = readsWith({ conditionOf: () => "true" });
    for (let at = 0; at < 5; at += 1) stored(globex);

    expect((await withoutCondition({ q: "{}" })).coverage.capped).toBe(false);
    for (let at = 0; at < 5; at += 1) {
      stored({ traceId: "a".repeat(32), attributes: { "organization.id": ACME.id } });
    }
    expect((await withoutCondition({ q: "{}" })).coverage.capped).toBe(true);
  });

  /** @scenario "A span that cannot be read is left out and counted" */
  it.each([
    ["a start that is not a number", { startTimeUnixNano: "NaN" }],
    ["no start", { startTimeUnixNano: undefined }],
    ["an id that is not one", { spanID: "acme secret", spanId: "acme secret" }],
  ])("answers the others beside a span with %s", async (_, over) => {
    const attributes = { "organization.id": ACME.id };
    const fine = stored({ traceId: SHARED, attributes });
    stored({ traceId: SHARED, attributes, over });

    for (const input of [{ q: "{}", spss: 10 }, { traceId: SHARED }]) {
      const page = await orgTraces(input);
      expect(idsOf(page.items)).toEqual([fine.spanId]);
      expect(page.coverage).toMatchObject({ capped: true, unreadableSpans: 1 });
      expect(JSON.stringify(page)).not.toContain("secret");
    }
  });

  it.each([
    ["no end", { endTimeUnixNano: undefined, durationNanos: undefined }],
    ["an end that is not a number", { endTimeUnixNano: "Infinity", durationNanos: -1 }],
    ["a status of another shape", { status: "olivia@acme.test" }],
    ["a name that is not text", { name: 5 }],
  ])("answers a span with %s, with that field empty", async (_, over) => {
    const span = stored({ traceId: SHARED, attributes: { "organization.id": ACME.id }, over });

    for (const input of [{ q: "{}" }, { traceId: SHARED }]) {
      const page = await orgTraces(input);
      expect(idsOf(page.items)).toEqual([span.spanId]);
      expect(page.coverage).toMatchObject({ capped: false, unreadableSpans: 0 });
    }
  });

  it("answers a span with an attribute that is not a number", async () => {
    const odd = { key: "http.response.status_code", value: { doubleValue: "NaN" } };
    const id = { key: "organization.id", value: { stringValue: ACME.id } };
    const service = { key: "service.name", value: { stringValue: "langwatch-app" } };
    stored({
      attributes: { "organization.id": ACME.id },
      over: { attributes: [odd, id, service] },
    });

    const page = await orgTraces({ q: "{}" });

    expect(page.items).toMatchObject([{ httpStatus: null, organizationId: ACME.id }]);
  });

  it("counts no unreadable span of Globex", async () => {
    stored({ attributes: { "organization.id": ACME.id } });
    stored({ ...globex, over: { startTimeUnixNano: "NaN" } });

    const page = await readsWith({ conditionOf: () => "true" })({ q: "{}" });

    expect(page.coverage).toMatchObject({ capped: false, unreadableSpans: 0 });
  });

  /** @scenario "A metric sample that is not a number is missing" */
  it("leaves out samples that are not numbers", async () => {
    const timestampMs = String(NOW_MS);
    tempo.series = [
      {
        labels: [],
        samples: [
          { timestampMs, value: "NaN" },
          { timestampMs, value: "Infinity" },
          { timestampMs: "soon", value: 1 },
          { timestampMs: null, value: 1 },
          { timestampMs: true, value: 1 },
          { timestampMs: "0x10", value: 1 },
          { timestampMs: -1, value: 1 },
          { timestampMs: "8640000000000001", value: 1 },
          { timestampMs, value: 2 },
        ],
      },
    ];

    const page = await platformTraces({ read: "metrics", q: "{} | rate()" });

    expect(page.series?.items).toMatchObject([{ values: [2] }]);
  });
});

describe("a span's tenant ids", () => {
  const bare = () => readsWith({ conditionOf: () => "true" });
  const own = { "organization.id": ACME.id };

  /** @scenario "A tenant id that is not exactly one text belongs to no organization" */
  it.each([
    ["a list", { attributes: { ...own, "tenant.id": ["project_acme", "project_globex"] } }],
    ["a number", { attributes: { ...own, "tenant.id": 5 } }],
    ["Globex's on its resource", { attributes: own, resource: { "organization.id": GLOBEX.id } }],
    [
      "its own again on its resource",
      { attributes: own, resource: { "organization.id": ACME.id } },
    ],
    [
      "Globex's project on its resource",
      { attributes: own, resource: { "langwatch.project.id": "project_globex" } },
    ],
  ])("are not %s", async (_, span) => {
    stored({ traceId: SHARED, ...span });
    const fine = stored({ traceId: SHARED, attributes: own });

    for (const input of [{ q: "{}" }, { traceId: SHARED }]) {
      expect(idsOf((await bare()(input)).items)).toEqual([fine.spanId]);
    }
  });

  it("are not a list of one where Tempo says it is a list, which a search does not", async () => {
    const listed = stored({
      traceId: SHARED,
      attributes: { ...own, "tenant.id": ["project_acme"] },
    });
    const fine = stored({ traceId: SHARED, attributes: own });

    expect(idsOf((await bare()({ q: "{}" })).items)).toEqual(idsOf([listed, fine]));
    expect(idsOf((await bare()({ traceId: SHARED })).items)).toEqual([fine.spanId]);
  });

  /** @scenario "Two spans under one id are told apart by whose they are" */
  it.each([true, false])("decide before two spans of one id are, Globex's first: %s", async (f) => {
    const id = { traceId: SHARED, spanId: "00000000000000aa" };
    const globex = { ...id, attributes: { "organization.id": GLOBEX.id } };
    if (f) stored(globex);
    stored({ ...id, attributes: own });
    if (!f) stored(globex);

    for (const input of [{ q: "{}" }, { traceId: SHARED }]) {
      const page = await bare()(input);
      expect(page.items).toMatchObject([{ spanId: id.spanId, organizationId: ACME.id }]);
      expect(page.total).toBe(1);
    }
  });

  it("answer one span that came back twice once", async () => {
    const id = { traceId: SHARED, spanId: "00000000000000aa", attributes: own };
    stored(id);
    stored(id);

    expect((await orgTraces({ traceId: SHARED })).total).toBe(1);
  });

  /** @scenario "A span is a browser's when any of its attributes says so" */
  it("are not read from a span the deployment marked as a page's", async () => {
    const mark = { key: "langwatch.receiver", value: "rum" };
    const marked = { ...own, "langwatch.receiver": "rum" };
    stored({ traceId: SHARED, attributes: marked });
    const onOwnPage = stored({
      traceId: SHARED,
      attributes: { ...marked, "url.path": "/acme/traces" },
    });

    for (const input of [{ q: "{}" }, { traceId: SHARED }]) {
      const page = await readsWith({ mark, conditionOf: () => "true" })(input);
      expect(page.items).toMatchObject([
        { spanId: onOwnPage.spanId, source: "browser", isVerified: false },
      ]);
    }
  });

  /** @scenario "A browser span is answered as not verified" */
  it("say whether a server wrote them", async () => {
    twoOrganizations();

    const page = await orgTraces({ q: "{}" });

    expect(
      page.items.map(({ source, isVerified }) => `${source} ${isVerified}`).toSorted(),
    ).toEqual(["browser false", "server true", "server true"]);
  });

  /** @scenario "A project whose slug is a page of its own names no page path" */
  it.each(["settings", "Settings", "auth", ""])("are not a page %j every org has", async (slug) => {
    const projects = new Map([[ACME.id, [{ id: "project_acme", slug }]]]);
    onPage(`/${slug}/members`);
    onPage("/");

    const page = await called({ name: "org.traces", w: world({ projects }) });

    expect(page.items).toEqual([]);
    expect(tempo.asked[0]?.searchParams.get("q")).not.toContain("url.path =~");
  });
});

describe("the ids a query names", () => {
  /** @scenario "A query names only ids it may read" */
  it.each(['{ .tenant.id = "project_globex" }', '{} >> { .organization.id != "org_globex" }'])(
    "are refused to ACME in %s",
    async (q) => {
      expect(await codeOf(orgTraces({ q }))).toBe("staff_trace_query_refused");
      expect(tempo.asked).toEqual([]);
    },
  );

  it("are ACME's own, or any that exist for the platform", async () => {
    twoOrganizations();

    expect((await orgTraces({ q: '{ .tenant.id = "project_acme" }' })).items).toHaveLength(1);
    const platform = await platformTraces({ q: '{ .tenant.id = "project_globex" }' });
    expect(platform.items.length).toBeGreaterThan(0);
    const missing = { q: '{ .organization.id = "org_acmesecretplan" }' };
    expect(await codeOf(platformTraces(missing))).toBe("staff_trace_query_refused");
    const metrics = { read: "metrics", q: `${missing.q} | rate()` };
    expect(await codeOf(platformTraces(metrics))).toBe("staff_trace_query_refused");
  });

  it("come out of metric labels only when they exist", async () => {
    const key = "span.organization.id";
    tempo.series = ["org_globex", "org_acmesecretplan"].map((stringValue) => ({
      labels: [{ key, value: { stringValue } }],
      samples: [],
    }));

    const page = await platformTraces({ read: "metrics", q: `{} | rate() by (${key})` });

    expect(page.series?.items.map(({ labels }) => labels)).toEqual([
      { [key]: "org_globex" },
      { [key]: null },
    ]);
  });
});

describe("the trail of a trace read", () => {
  async function trailOf(input: unknown) {
    const w = world();
    const session = await sessionOf(w, "platform.traces");
    const code = await codeOf(w.app.callFunction({ session, name: "platform.traces", input }));
    const trail = await w.repositories.events.findByRequest({ requestId: session.requestId });
    return { code, row: trail.find((row) => row.functionName === "platform.traces") };
  }

  /** @scenario "The trail keeps the query as it was read" */
  it("keeps no query that could not be read", async () => {
    const { code, row } = await trailOf({ q: "{ olivia@acme.test", limit: 5 });

    expect(code).toBe("staff_trace_query_refused");
    expect(row).toMatchObject({ functionInput: JSON.stringify({ limit: 5, q: null }) });
  });

  /** @scenario "A call its schema refuses still leaves a trail row" */
  it.each([{ limit: "olivia@acme.test" }, { start: 99_999_999_999 }, "olivia@acme.test"])(
    "keeps a row without the input of %j",
    async (input) => {
      const { code, row } = await trailOf(input);

      expect(code).toBe("staff_function_bad_input");
      expect(row).toMatchObject({ functionInput: null, status: 422, errorCode: code });
    },
  );
});

describe("protecting the trace store", () => {
  /** Holds every answer until it is let go. */
  function held() {
    const waiting: (() => void)[] = [];
    tempo.answering = (response) => waiting.push(() => response.end('{"traces":[]}'));
    return {
      waits: (count: number) => vi.waitFor(() => expect(waiting).toHaveLength(count), 5_000),
      letGo: () => waiting.splice(0).forEach((answer) => answer()),
    };
  }
  const name = "platform.traces" as const;

  /** @scenario "One trace query runs at a time for a session, in any process" */
  it("refuses a session's second query, from another process too", async () => {
    const repositories = MemoryStaffAccessRepositories.create();
    const [one, two] = [world({ repositories }), world({ repositories })];
    const session = await sessionOf(one, name);
    const { waits, letGo } = held();
    const first = one.app.callFunction({ session, name, input: {} });
    await waits(1);

    await expect(two.app.callFunction({ session, name, input: {} })).rejects.toMatchObject({
      code: "staff_trace_busy",
      meta: { limit: "session" },
    });

    letGo();
    await first;
    tempo.answering = undefined;
    await two.app.callFunction({ session, name, input: {} });
  });

  /** @scenario "Two trace queries run at a time in a process" */
  it("refuses a process's third query, and takes one after a failure", async () => {
    const w = world();
    const sessions: Awaited<ReturnType<typeof sessionOf>>[] = [];
    for (let at = 0; at < 3; at += 1) sessions.push(await sessionOf(w, name));
    const call = (at: number) =>
      w.app.callFunction({ session: sessions[at] as (typeof sessions)[0], name, input: {} });
    const { waits, letGo } = held();
    const running = [call(0), call(1)];
    await waits(2);

    await expect(call(2)).rejects.toMatchObject({
      code: "staff_trace_busy",
      meta: { limit: "process" },
    });

    letGo();
    await Promise.all(running);
    for (let at = 0; at < 3; at += 1) {
      tempo.answering = (response) => response.writeHead(500).end();
      expect(await codeOf(call(0))).toBe("staff_trace_store_unavailable");
    }
    tempo.answering = undefined;
    await call(2);
  });

  /** @scenario "A trace query stops when its caller goes away" */
  it("drops the query when the caller goes away", async () => {
    const w = world();
    const session = await sessionOf(w, name);
    const { waits } = held();
    const caller = new AbortController();
    const call = w.app.callFunction({ session, name, input: {}, signal: caller.signal });
    const failed = call.catch((error: unknown) => error);
    await waits(1);

    caller.abort();

    expect(await failed).toMatchObject({ meta: { reason: "cancelled" } });
    await vi.waitFor(() => expect(tempo.dropped).toBe(1));
  });

  /** @scenario "A trace over the byte cap is refused by name" */
  it("refuses a trace over the byte cap", async () => {
    for (let at = 0; at < 1_500; at += 1) stored({ traceId: SHARED });

    expect(await codeOf(platformTraces({ traceId: SHARED }))).toBe("staff_trace_too_large");
    tempo.answering = (response) => response.writeHead(422).end("olivia@acme.test");
    expect(await codeOf(platformTraces({ traceId: SHARED }))).toBe("staff_trace_too_large");
  });

  /** @scenario "A metrics read is bounded by window and step" */
  it("bounds a metrics window and its step", async () => {
    const metrics = (input: object) =>
      platformTraces({ read: "metrics", q: "{} | rate()", ...input });

    expect(await codeOf(metrics({ start: NOW - 7 * HOUR, end: NOW }))).toBe(
      "staff_function_bad_input",
    );
    expect(await codeOf(metrics({ step: 59 }))).toBe("staff_function_bad_input");
    expect(tempo.asked).toEqual([]);
    await metrics({ start: NOW - 6 * HOUR, end: NOW });
    expect(tempo.asked[0]?.searchParams.get("step")).toBe("360s");
  });

  /** @scenario "Metrics Tempo cut short say so" */
  it("says when Tempo or the answer cut a metric short", async () => {
    const metrics = async () =>
      (await platformTraces({ read: "metrics", q: "{} | rate()" })).coverage.capped;

    expect(await metrics()).toBe(false);
    tempo.isPartial = true;
    expect(await metrics()).toBe(true);
    tempo.isPartial = false;
    const samples = Array.from({ length: 400 }, (_, at) => ({ timestampMs: at, value: 1 }));
    tempo.series = [{ labels: [], samples }];
    expect(await metrics()).toBe(true);
  });

  /** @scenario "A query too long to send is refused" */
  it("refuses a query whose address would be too long", async () => {
    const clause = 'span.error.type != "TypeError"';
    const q = `{ ${Array.from({ length: 115 }, () => clause).join(" && ")} }`;

    expect(q.length).toBeLessThan(4_000);
    expect(await codeOf(platformTraces({ q }))).toBe("staff_trace_query_refused");
    expect(tempo.asked).toEqual([]);
  });

  /** @scenario "An address Tempo does not serve is an error, not an empty answer" */
  it("takes only a trace by id as absent on a 404", async () => {
    tempo.answering = (response) => response.writeHead(404).end();

    for (const input of [{}, { read: "tags" }, { read: "metrics", q: "{} | rate()" }]) {
      await expect(platformTraces(input)).rejects.toMatchObject({ meta: { reason: "refused" } });
    }
    expect((await platformTraces({ traceId: SHARED })).coverage.state).toBe("unknown");
  });
});
