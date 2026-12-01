/** @see modules/staff-access/specs/staff-access-functions-traces.feature */
import { describe, expect, it } from "vitest";

import { seriesAnswerOf, spanAnswerOf, tagsAnswerOf } from "../trace-span-answer.rules.ts";
import { asKnownRoute, asKnownSpanName } from "../trace-span-name.rules.ts";

const span = {
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  parentId: null,
  name: "boot",
  service: "langwatch-app",
  status: "error",
  startNanos: 1_793_000_000_000_000_000n,
  durationNanos: 1_500_000n,
  attributes: new Map<string, readonly string[]>(),
  exceptionTypes: [],
};
const CALLER_TEXTS = [
  "olivia@acme.test",
  "Summarise the contract for ACME",
  "sk-lw-Zx81kQ",
  "sk_live_abc123",
  "sk-lw-Zx81kQpW_2kd8s",
  ["sk", "live", "a1b2c3d4e5f6g"].join("_"),
  '{"customer":"acme"}',
  "acme secret plan",
  "../../etc/passwd",
  "ACME",
  "select * from users",
];

describe("answering a span name", () => {
  it.each([
    "boot",
    "browser.error",
    "clickhouse.query",
    "HTTP GET",
    "trpc.traces.getById",
    "TraceService.findById",
    "EventSourcingService.storeEvents",
    "{event-sourcing/jobs}/queue",
    "process scenarioRun evolve",
    "navigation /:project/traces/:traceId",
    "POST /api/collector",
    "[POST] /api/otel/v1/traces",
  ])("answers %j as it is", (name) => {
    expect(asKnownSpanName(name)).toBe(name);
  });

  /** @scenario "A span name that is not a route pattern or a known operation is withheld" */
  it.each([
    ...CALLER_TEXTS,
    "boot olivia@acme.test",
    "trpc.olivia@acme.test",
    "trpc.hello world",
    "Service.x y",
    "process olivia@acme.test evolve",
    "{acme@x}/queue",
    "GET olivia@acme.test",
    "boot\n",
  ])("withholds %j", (name) => {
    expect(asKnownSpanName(name)).toBeUndefined();
  });

  it.each([
    ["navigation /acme-secret/traces", "navigation /*/traces"],
    ["GET /api/trace/olivia@acme.test", "GET /api/trace/*"],
    ["GET /api/prompts/acme%20plan/versions/7", "GET /api/prompts/*/versions/*"],
    ["navigation /:acmesecret/traces", "navigation /*/traces"],
  ])("answers %j with the caller's segments as *", (name, answered) => {
    expect(asKnownSpanName(name)).toBe(answered);
  });

  it("withholds a route of too many segments or without a leading slash", () => {
    expect(asKnownRoute("/a".repeat(13))).toBeUndefined();
    expect(asKnownRoute("traces")).toBeUndefined();
  });
});

describe("answering a span", () => {
  it("answers each field its span holds", () => {
    const attributes = new Map(
      Object.entries({
        "http.route": ["/:project/traces"],
        "http.response.status_code": ["500"],
        "langwatch.error.code": ["staff_function_bad_input"],
        "tenant.id": ["project_acme"],
        "organization.id": ["org_acme"],
      }),
    );

    expect(spanAnswerOf({ span: { ...span, attributes } })).toEqual({
      traceId: span.traceId,
      spanId: span.spanId,
      parentId: null,
      service: "langwatch-app",
      source: "server",
      route: "/:project/traces",
      spanName: "boot",
      startedAt: "2026-10-26T07:33:20.000Z",
      durationMs: 1.5,
      status: "error",
      errorType: "staff_function_bad_input",
      httpStatus: 500,
      navigationType: null,
      bootOutcome: null,
      projectId: "project_acme",
      organizationId: "org_acme",
    });
  });

  it("answers a browser span's navigation and boot, and no id it wrote itself", () => {
    const attributes = new Map(
      Object.entries({
        "langwatch.navigation.type": ["resolved"],
        "langwatch.boot.outcome": ["stalled"],
        "organization.id": ["org_acme"],
        "tenant.id": ["project_acme"],
      }),
    );

    expect(
      spanAnswerOf({ span: { ...span, service: "langwatch-app-browser", attributes } }),
    ).toMatchObject({
      source: "browser",
      navigationType: "resolved",
      bootOutcome: "stalled",
      projectId: null,
      organizationId: null,
    });
  });

  it("answers an exception's class where no error code was written", () => {
    expect(spanAnswerOf({ span: { ...span, exceptionTypes: ["TypeError"] } }).errorType).toBe(
      "TypeError",
    );
  });

  /** @scenario "A stored value that does not have its field's shape is withheld" */
  it.each(CALLER_TEXTS)("answers nothing of %j, whichever field it is stored in", (text) => {
    const keys = [
      "http.route",
      "http.status_code",
      "http.response.status_code",
      "error.type",
      "langwatch.error.code",
      "langwatch.navigation.type",
      "langwatch.boot.outcome",
      "url.path",
      "exception.message",
      "langwatch.input",
      "organization.id",
      "project.id",
    ];
    const answered = spanAnswerOf({
      span: {
        ...span,
        name: text,
        service: text,
        status: text,
        exceptionTypes: [text],
        attributes: new Map(keys.map((key) => [key, [text]])),
      },
    });

    expect(JSON.stringify(answered)).not.toContain(JSON.stringify(text).slice(1, -1));
    expect(answered).toMatchObject({ service: null, errorType: null, httpStatus: null });
  });
});

describe("answering metrics and tags", () => {
  it("answers known labels, each value in its field's shape", () => {
    const series = {
      labels: new Map([
        ["resource.service.name", "langwatch-app"],
        ["name", "olivia@acme.test"],
        ["span.url.path", "/acme"],
        ["p", "0.95"],
        ["__bucket", "acme"],
        ["__name__", "rate"],
      ]),
      points: [
        { atMs: 1_793_000_000_000, value: 1.5 },
        { atMs: 1_793_000_060_000, value: 2 },
      ],
    };

    expect(seriesAnswerOf({ series, maxPoints: 1 })).toEqual({
      labels: { "resource.service.name": "langwatch-app", name: null, p: "0.95", __bucket: null },
      times: ["2026-10-26T07:33:20.000Z"],
      values: [1.5],
    });
  });

  it("answers known tag names and counts the rest", () => {
    const tags = [
      { scope: "span", tag: "http.route" },
      { scope: "intrinsic", tag: "duration" },
      { scope: "span", tag: "olivia@acme.test" },
      { scope: "span", tag: "url.path" },
    ];

    expect(tagsAnswerOf(tags)).toEqual({
      known: ["duration", "span.http.route"],
      withheldCount: 2,
    });
  });
});
