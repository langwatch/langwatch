/**
 * The trace ops functions through the staff access module, over memory twins and an HTTP fake
 * of Tempo that evaluates the TraceQL it receives (support/fake-tempo.ts).
 * @see modules/staff-access/specs/staff-access-functions-traces.feature
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpStaffAccessChannels } from "../../channels/http/http.staff-access.channels.ts";
import { HttpTempoChannel } from "../../channels/http/http.tempo.channel.ts";
import { MemoryStaffAccessChannels } from "../../channels/memory/memory.staff-access.channels.ts";
import {
  belongsToTenant,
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
  items: { spanId: string; organizationId: string | null; projectId: string | null }[];
  total: number;
  truncated: boolean;
  nextCursor: string | null;
  coverage: { state: string; capped: boolean; retentionHours: number };
  series: { items: { labels: object; values: number[] }[]; total: number } | null;
  tags: { known: string[]; withheldCount: number } | null;
}>;

function world({ configured = true }: { configured?: boolean } = {}) {
  return staffAccessWorld({
    repositories: MemoryStaffAccessRepositories.create(),
    pageProjects: PROJECTS,
    ...(configured
      ? {
          tempo: {
            configured: true,
            channel: HttpTempoChannel.create({
              endpoint: `${tempo.endpoint}/`,
              timeoutMs: 400,
              maxBytes: 200_000,
            }),
          },
        }
      : {}),
  });
}

async function called({
  name,
  input = {},
  w = world(),
}: {
  name: "org.traces" | "platform.traces";
  input?: object;
  w?: ReturnType<typeof world>;
}): Promise<Page> {
  const session = await redeemedSession({
    world: w,
    scopes: name === "org.traces" ? ["org:metadata"] : ["ops:read"],
    functions: [name],
  });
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
}) {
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
    tenancy: { conditionOf: tenantConditionOf, belongs: belongsToTenant, ...tenancy },
  });
  return (input: { q?: string; traceId?: string }) =>
    service.reads["org.traces"]({
      input,
      organizationId: ACME.id,
      at: Temporal.Instant.fromEpochMilliseconds(NOW_MS),
      call: { requestId: "staffreq_1", eventId: "staffevent_1" },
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
      input: { q: "{ duration > 1ms }", limit: 50 },
    });

    const page = answer.output as Page;
    expect(idsOf(page.items)).toEqual(idsOf([...acme, ...others]));
    expect(page.items.map((item) => item.organizationId)).toContain(GLOBEX.id);
    const trail = await repositories.events.findByRequest({ requestId: session.requestId });
    expect(trail.find((row) => row.functionName === "platform.traces")).toMatchObject({
      functionInput: JSON.stringify({ q: "{ duration > 1ms }", limit: 50 }),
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
    onPage(`/acme/${text}`, { ...hostile, name: text, attributes: everywhere });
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
      const window = { start: NOW - 80 * HOUR, end: NOW - 73 * HOUR };
      const answer = await platformTraces({ read, q, ...window });
      expect(answer.coverage.state).toBe("expired");
    }
    const bounded = { start: NOW - 80 * HOUR, end: NOW - 73 * HOUR, traceId: SHARED };
    expect((await orgTraces(bounded)).coverage.state).toBe("expired");
    expect(tempo.asked).toEqual([]);

    const partly = await platformTraces({ start: NOW - 80 * HOUR, end: NOW - 60 * HOUR });
    expect(partly.coverage.state).toBe("partly_expired");
    expect((await platformTraces({ traceId: SHARED })).coverage.state).toBe("unknown");
    expect((await orgTraces({ traceId: SHARED })).coverage.state).toBe("unknown");
  });

  it("answers the same for a trace of another organization as for none", async () => {
    stored({ traceId: SHARED, attributes: { "organization.id": GLOBEX.id } });

    expect(await orgTraces({ traceId: SHARED })).toEqual(
      await orgTraces({ traceId: "f".repeat(32) }),
    );
  });

  /** @scenario "A window over 24 hours is refused" */
  it("refuses a window over 24 hours or that ends before it starts", async () => {
    const window = (start: number, end: number) => codeOf(platformTraces({ start, end }));

    expect(await window(NOW - 25 * HOUR, NOW)).toBe("staff_function_bad_input");
    expect(await window(NOW, NOW - HOUR)).toBe("staff_function_bad_input");
    expect(tempo.asked).toEqual([]);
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
    const config = { publicBaseUrl: undefined, tempoQueryEndpoint: undefined };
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

    await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "redirected" } });
    expect(reached).toBe(0);
    await new Promise((stopped) => elsewhere.close(stopped));
  });

  it.each(["[1, 2", '{"traces":[{"traceID":5}]}', '{"traces":"olivia@acme.test"}'])(
    "reports an answer it cannot read: %j",
    async (body) => {
      tempo.answering = (response) => response.end(body);

      await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "unreadable" } });
    },
  );

  it("stops reading an answer past the byte cap", async () => {
    tempo.answering = (response) => response.end(`{"traces":"${"x".repeat(300_000)}"}`);

    await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "too_large" } });
  });

  it("stops waiting at the timeout, before and during the answer", async () => {
    tempo.answering = () => undefined;
    await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "timeout" } });

    tempo.answering = (response) => void response.writeHead(200).write('{"traces":');
    await expect(platformTraces()).rejects.toMatchObject({ meta: { reason: "timeout" } });
  });

  it("reports a trace store that cannot be reached", async () => {
    const channel = HttpTempoChannel.create({ endpoint: "http://127.0.0.1:1" });

    await expect(channel.findTrace({ traceId: SHARED })).rejects.toMatchObject({
      meta: { reason: "unreachable" },
    });
  });
});
