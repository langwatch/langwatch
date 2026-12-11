/**
 * The trace ops functions over a real Tempo and over the fake of it, asked the same things. Runs
 * where both addresses are named: Tempo's HTTP API and its OTLP receiver, on an empty store.
 * @see modules/staff-access/specs/staff-access-functions-traces.feature
 */
import { randomBytes } from "node:crypto";

import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, type Instant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { HttpTempoChannel } from "../../channels/http/http.tempo.channel.ts";
import type { TempoChannel, TempoSpan, TempoSpans } from "../../channels/tempo.channel.ts";
import { TRACE_SELECTED_FIELDS } from "../../features/traces/rules/trace-field.rules.ts";
import { traceQlOf } from "../../features/traces/rules/traceql-query.rules.ts";
import { StaffAccessTraceFunctionReadsService } from "../../features/traces/services/staff-access-trace-function-reads.service.ts";
import { TraceQlParserService } from "../../features/traces/services/traceql-parser.service.ts";
import { FakeTempo, otlpRequestsOf, type StoredSpan } from "./support/fake-tempo.ts";
import { ACME, GLOBEX } from "./support/staff-access-world.ts";

const { TEMPO_PARITY_QUERY_URL: queryUrl, TEMPO_PARITY_OTLP_URL: otlpUrl } = process.env;
const PROJECTS = [
  { id: "project_acme", slug: "acme" },
  { id: "project_acme_lab", slug: "acme-lab" },
];
const [MIXED, ODD, CHAIN] = [1, 2, 3].map(() => `00${randomBytes(15).toString("hex")}`) as [
  string,
  string,
  string,
];
const CHAIN_ROOT = "b7ad6b71692033a1";
const own = { "organization.id": ACME.id, "tenant.id": "project_acme" };

/** Two organizations, no organization, page paths, shared traces and odd tenant ids. */
function storedSpans(at: Instant): StoredSpan[] {
  let next = 0;
  const span = (over: Partial<StoredSpan>): StoredSpan => {
    next += 1;
    return {
      traceId: `00${randomBytes(15).toString("hex")}`,
      spanId: (0xb7ad6b71_0000n + BigInt(next)).toString(16).padEnd(16, "0"),
      name: "POST /api/collector",
      service: "langwatch-app",
      startMs: at.epochMilliseconds - 90_000 + next * 137,
      durationMs: next % 2 === 0 ? 7 : 30,
      ...over,
    };
  };
  const page = (path: string, over: Partial<StoredSpan> = {}) =>
    span({
      name: "navigation /:project/traces",
      service: "langwatch-app-browser",
      attributes: {
        "url.path": path,
        "http.route": "/:project/traces",
        "langwatch.navigation.type": "resolved",
      },
      ...over,
    });
  return [
    span({
      attributes: { ...own, "http.response.status_code": 500, "error.type": "TypeError" },
      status: "error",
    }),
    span({
      name: "clickhouse.query",
      attributes: { "langwatch.tenant_id": "project_acme_lab", "http.status_code": 200 },
      status: "ok",
    }),
    span({ name: "clickhouse.query", attributes: { "langwatch.project.id": "project_acme" } }),
    span({
      service: "langwatch-nlp",
      attributes: { "project.id": "project_acme" },
      durationMs: 1500,
    }),
    span({ attributes: { "organization.id": GLOBEX.id, "tenant.id": "project_globex" } }),
    span({
      service: "langwatch-nlp",
      attributes: { "organization.id": ACME.id, "tenant.id": "project_globex" },
    }),
    span({ attributes: {} }),
    ...["/acme", "/acme/traces", "/acme-two/traces", "/globex/acme/traces", "/acmeX", "/"].map(
      (path) => page(path),
    ),
    page("/acme/../globex"),
    page("/acme/traces", {
      attributes: { "url.path": "/acme/traces", "tenant.id": "project_globex" },
    }),
    span({ traceId: CHAIN, spanId: CHAIN_ROOT, attributes: own }),
    span({
      traceId: CHAIN,
      spanId: "b7ad6b71692033a2",
      parentId: CHAIN_ROOT,
      name: "clickhouse.query",
      attributes: own,
    }),
    span({
      traceId: CHAIN,
      spanId: "b7ad6b71692033a3",
      parentId: "b7ad6b71692033a2",
      name: "boot",
      attributes: own,
      status: "error",
    }),
    span({
      traceId: CHAIN,
      spanId: "b7ad6b71692033a4",
      parentId: CHAIN_ROOT,
      name: "clickhouse.query",
      attributes: own,
    }),
    span({
      traceId: MIXED,
      spanId: "b7ad6b71692033c1",
      attributes: { "organization.id": GLOBEX.id },
    }),
    span({
      traceId: MIXED,
      spanId: "b7ad6b71692033c2",
      parentId: "b7ad6b71692033c1",
      attributes: own,
    }),
    span({
      traceId: MIXED,
      spanId: "b7ad6b71692033c3",
      parentId: "b7ad6b71692033c2",
      attributes: {},
    }),
    span({ traceId: ODD, attributes: { ...own, "tenant.id": ["project_acme", "project_globex"] } }),
    span({ traceId: ODD, attributes: { "tenant.id": ["project_acme"] } }),
    span({ traceId: ODD, attributes: { "tenant.id": 5, "organization.id": ACME.id } }),
    span({ traceId: ODD, attributes: own, resource: { "organization.id": GLOBEX.id } }),
    span({ traceId: ODD, attributes: own, resource: { "telemetry.sdk.language": "nodejs" } }),
    span({ traceId: ODD, attributes: {}, resource: { "tenant.id": "project_acme" } }),
  ];
}

const SEARCHES = [
  "{}",
  "{ }",
  "{ true }",
  "{ status = error }",
  "{ status != ok }",
  '{ name = "clickhouse.query" }',
  '{ name != "clickhouse.query" }',
  "{ duration > 10ms }",
  "{ duration <= 7ms }",
  "{ duration = 1.5s }",
  "{ .http.response.status_code >= 500 }",
  "{ span.http.status_code = 200 }",
  "{ span.http.status_code != 200 }",
  '{ .error.type = "TypeError" }',
  '{ .error.type != "TypeError" }',
  "{ .error.type != nil }",
  '{ .service.name =~ "langwatch-.*" }',
  '{ .service.name !~ "langwatch-app|langwatch-nlp" }',
  '{ .service.name =~ "acme.*" }',
  '{ .service.name !~ "acme.*" }',
  '{ .tenant.id = "project_acme" }',
  '{ .tenant.id != "project_acme" }',
  '{ .organization.id = "org_acme" }',
  '{ .langwatch.navigation.type = "resolved" }',
  '{ span.http.route = "/:project/traces" }',
  `{ trace:id = "${CHAIN}" }`,
  `{ trace:id != "${CHAIN}" }`,
  `{ span:id = "${CHAIN_ROOT}" }`,
  `{ span:parentID = "${CHAIN_ROOT}" }`,
  '{ status = error || duration > 1s && name = "clickhouse.query" }',
  '{ status = error || (duration > 1s && name = "clickhouse.query") }',
  ...[
    ">>",
    "<<",
    ">",
    "<",
    "~",
    "!>>",
    "!<<",
    "!>",
    "!<",
    "!~",
    "&>>",
    "&<<",
    "&>",
    "&<",
    "&~",
  ].map((operator) => `{ name = "clickhouse.query" } ${operator} {}`),
  "{ status = error } << {} || { duration > 1s }",
  "{ status = error } && { duration > 10ms }",
  '{ status = error } || { duration > 10ms } && { name = "boot" }',
  '({ status = error } || { duration > 10ms }) && { name = "boot" }',
  '{} >> ({ status = error } || { name = "boot" })',
  "{} | count() > 1",
  "{} | count() = 1",
  "{} | avg(duration) > 10ms",
  "{} | max(duration) >= 1s",
  "{} | min(duration) < 8ms",
  "{} | sum(duration) > 40ms",
  "{} | sum(.http.response.status_code) > 400",
  "{} | by(resource.service.name)",
  "{} | by(name) | count() > 1",
  "{} | by(name) | coalesce()",
  "{} | by(span.http.response.status_code)",
  "{} | { status = error }",
  "{} | select(status)",
  "{ status = error } | select(name) | count() > 0",
];
const METRICS = [
  "{} | rate()",
  "{ false } | rate()",
  "{ status = error } | count_over_time()",
  "{} | rate() by (resource.service.name)",
  "{} | count_over_time() by (name, status)",
  "{} | count_over_time() by (span.organization.id)",
  "{} | count_over_time() by (span.tenant.id)",
  "{} | quantile_over_time(duration, 0.5, 0.95)",
  "{} | quantile_over_time(duration, 0.9) by (resource.service.name)",
  "{} | histogram_over_time(duration)",
  "{} | min_over_time(duration)",
  "{} | max_over_time(duration) by (name)",
  "{} | avg_over_time(duration)",
  "{} | sum_over_time(duration)",
  "{} | avg_over_time(span.http.response.status_code)",
  "{} | count_over_time() by (name) | topk(1)",
  "{} | count_over_time() by (name) | bottomk(1)",
];

/** A channel that keeps each answer, so the stores are compared before anything is left out. */
function recorded(channel: TempoChannel) {
  const answers: unknown[] = [];
  const keep = async <Answer>(read: Promise<Answer>): Promise<Answer> => {
    const answer = await read;
    answers.push(answer);
    return answer;
  };
  const recording: TempoChannel = {
    search: (input) => keep(channel.search(input)),
    findTrace: (input) => keep(channel.findTrace(input)),
    queryMetrics: (input) => keep(channel.queryMetrics(input)),
    findTags: (input) => channel.findTags(input),
  };
  return { recording, answers };
}

function storeOver(endpoint: string) {
  const { recording, answers } = recorded(HttpTempoChannel.create({ endpoint }));
  const service = StaffAccessTraceFunctionReadsService.create({
    slots: { run: ({ read }) => read() },
    tempo: { configured: true, channel: recording },
    projects: createApiFixture<ProjectApi>({
      listIdsByOrganization: async () => PROJECTS.map(({ id }) => id),
      listByOrganization: async () => ({ data: PROJECTS }) as never,
      listNamesByIds: async ({ projectIds }) => projectIds.map((id) => ({ id })) as never,
    }),
    organizations: createApiFixture<OrganizationApi>({
      findForOperators: async ({ organizationIds }) =>
        organizationIds.map((id) => ({ id })) as never,
    }),
  });
  return { service, answers };
}

const sorted = <Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[] =>
  items.toSorted((a, b) => keyOf(a).localeCompare(keyOf(b)));
const entriesOf = (map: ReadonlyMap<string, readonly string[]>) =>
  sorted([...map], ([key]) => key).map(([key, values]) => [key, values.toSorted()]);
const spanOf = (span: TempoSpan) => ({
  ...span,
  attributes: entriesOf(span.attributes),
  tenancy: {
    values: entriesOf(span.tenancy.values),
    notText: [...span.tenancy.notText].toSorted(),
  },
});
const spansOf = ({ spans, cappedTraceIds }: TempoSpans) => ({
  spans: sorted(spans.map(spanOf), (span) => `${span.traceId}${span.spanId}`),
  capped: [...cappedTraceIds].toSorted(),
});

describe.skipIf(!queryUrl || !otlpUrl)("a real Tempo and the fake of it", () => {
  const at = nowInstant();
  const spans = storedSpans(at);
  const window = { start: Math.floor(at.epochMilliseconds / 60_000) * 60 - 600, end: 0 };
  window.end = window.start + 900;
  const call = { requestId: "staffreq_1", approverUserId: "user_olivia", eventId: "staffevent_1" };
  const run = { organizationId: ACME.id, at, call };
  let fake: FakeTempo;
  let stores: ReturnType<typeof storeOver>[];

  beforeAll(async () => {
    fake = await FakeTempo.start();
    fake.spans.push(...spans);
    stores = [storeOver(queryUrl ?? ""), storeOver(fake.endpoint)];
    for (const body of otlpRequestsOf(spans)) {
      const sent = await fetch(`${otlpUrl}/v1/traces`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!sent.ok) throw new Error(`Tempo answered ${sent.status} to a span`);
    }
    await vi.waitFor(
      async () => {
        const found = await HttpTempoChannel.create({ endpoint: queryUrl ?? "" }).search({
          q: "{}",
          startSeconds: window.start,
          endSeconds: window.end,
          limit: 100,
          spansPerTrace: 100,
        });
        if (found.spans.length !== spans.length) throw new Error("the spans are not stored yet");
      },
      { timeout: 60_000, interval: 1_000 },
    );
  }, 90_000);
  afterAll(() => fake.stop());

  const search = { limit: 100, spss: 100, ...window };

  describe.each(["org.traces", "platform.traces"] as const)("given %s", (name) => {
    it.each(SEARCHES)("finds the same spans for %s", async (q) => {
      const pages = [];
      for (const { service, answers } of stores) {
        answers.length = 0;
        pages.push(await service.reads[name]({ ...run, input: { ...search, q } }));
      }
      const [real, faked] = stores.map(({ answers }) => spansOf(answers[0] as TempoSpans));

      expect(real).toEqual(faked);
      expect(pages[0]).toEqual(pages[1]);
    });

    it.each([CHAIN, MIXED, ODD, "f".repeat(32)])("reads the same trace %s", async (traceId) => {
      const pages = [];
      for (const { service, answers } of stores) {
        answers.length = 0;
        pages.push(await service.reads[name]({ ...run, input: { traceId } }));
      }
      const [real, faked] = stores.map(({ answers }) =>
        answers.map((answer) => spansOf(answer as TempoSpans)),
      );

      expect(real).toEqual(faked);
      expect(pages[0]).toEqual(pages[1]);
    });
  });

  it.each(METRICS)("answers the same series for %s", async (q) => {
    const pages = [];
    for (const { service } of stores) {
      const input = { read: "metrics" as const, q, step: 60, ...window };
      pages.push(await service.reads["platform.traces"]({ ...run, input }));
    }
    const [real, faked] = pages.map(({ series }) =>
      sorted(
        (series?.items ?? []).map(({ labels, times, values }) => ({
          labels,
          points: times.flatMap((time, index) =>
            // Tempo writes a zero for each step without a span, which the fake leaves out.
            values[index] ? [[time, Number(values[index].toPrecision(9))]] : [],
          ),
        })),
        (series) => JSON.stringify(series),
      ).filter(({ points }) => points.length > 0),
    );

    expect(real).toEqual(faked);
    expect(q.includes("false") || (real ?? []).length > 0).toBe(true);
  });

  it("reads a query of any length whole", async () => {
    const channel = HttpTempoChannel.create({ endpoint: queryUrl ?? "" });
    const query = TraceQlParserService.create({ query: "{ status != ok } || {}" }).parse();
    const stage = `select(${TRACE_SELECTED_FIELDS.join(", ")})`;
    const found = new Set<number>();
    for (let length = 1; length < 2_100; length += 9) {
      const condition = `span.tenant.id =~ "project_acme|${"x".repeat(length)}" && span.tenant.id != nil`;
      const answer = await channel.search({
        q: traceQlOf({ query, condition, stage }),
        startSeconds: window.start,
        endSeconds: window.end,
        limit: 100,
        spansPerTrace: 100,
      });
      found.add(answer.spans.filter(({ tenancy }) => tenancy.values.has("tenant.id")).length);
    }

    expect(found.size).toBe(1);
    expect([...found][0]).toBeGreaterThan(5);
  }, 60_000);

  it("answers the tag names it stored", async () => {
    const page = await stores[0]?.service.reads["platform.traces"]({
      ...run,
      input: { read: "tags", ...window },
    });

    expect(page?.tags?.known).toEqual(
      expect.arrayContaining(["resource.service.name", "span.http.route", "span.tenant.id"]),
    );
    expect(page?.tags?.withheldCount).toBeGreaterThan(0);
  });

  it("answers an organization only its own spans, whatever the query", async () => {
    const isOwn = (spanId: string) => {
      const span = spans.find((one) => one.spanId === spanId);
      return JSON.stringify(span).match(/globex/i) === null && span?.traceId !== undefined;
    };
    for (const q of SEARCHES) {
      const page = await stores[0]?.service.reads["org.traces"]({
        ...run,
        input: { ...search, q },
      });
      expect(page?.items.filter(({ spanId }) => !isOwn(spanId ?? ""))).toEqual([]);
    }
  });
});
