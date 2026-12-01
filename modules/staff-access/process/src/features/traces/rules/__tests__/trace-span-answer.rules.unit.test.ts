/** @see modules/staff-access/specs/staff-access-functions-traces.feature */
import { describe, expect, it } from "vitest";

import type { TempoSpan } from "../../../../channels/tempo.channel.ts";
import { seriesAnswerOf, spanAnswerOf, tagsAnswerOf } from "../trace-span-answer.rules.ts";
import { asKnownErrorType, asKnownRoute, asKnownSpanName } from "../trace-vocabulary.rules.ts";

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
  tenancy: { values: new Map<string, readonly string[]>(), notText: new Set<string>() },
  exceptionTypes: [] as string[],
  isReadable: true,
};
const KNOWN = {
  organizationIds: new Set(["org_acme"]),
  projectIds: new Set(["project_acme"]),
};
/** The answer to a span, as the service asks for it. */
const answerOf = (over: Partial<TempoSpan>) =>
  spanAnswerOf({ span: { ...span, ...over }, known: KNOWN });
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
    "clickhouse.query",
    "trpc.traces.getById",
    "TraceService.findById",
    "{event-sourcing/jobs}/queue",
    "process spendSettlement evolve",
    "POST /api/collector",
  ])("answers %j, which a server of ours writes, as it is", (value) => {
    expect(asKnownSpanName({ value, source: "server" })).toBe(value);
  });

  it.each(["boot", "browser.error", "HTTP GET", "navigation /:project/traces"])(
    "answers %j, which a page of ours writes, as it is",
    (value) => {
      expect(asKnownSpanName({ value, source: "browser" })).toBe(value);
    },
  );

  /** @scenario "A span name that is not a route pattern or a known operation is withheld" */
  it.each([
    ...CALLER_TEXTS,
    "boot olivia@acme.test",
    "trpc.acmeplan.secret",
    "process acmeplan evolve",
    "process acmeplan dispatch secret",
    "AcmePlanService.secret",
    "{acme-secret}/queue",
    "GET olivia@acme.test",
    "GET /api/acme-secret",
    "boot\n",
  ])("withholds %j from either source", (value) => {
    expect(asKnownSpanName({ value })).toBeUndefined();
  });

  it.each([
    ["GET /api/dataset/acme-secret", "GET /api/dataset/:slugOrId"],
    ["POST /api/dataset/acme%20plan/records", "POST /api/dataset/:slugOrId/records"],
    ["GET /acme-secret/messages", "GET /:project/messages"],
  ])("answers the template %j stands for", (value, answered) => {
    const name = asKnownSpanName({ value, source: "server" });

    expect(name).toBe(answered);
    expect(asKnownSpanName({ value: answered, source: "server" })).toBe(answered);
  });

  it.each([
    "navigation /acme-secret/traces",
    "trpc.traces.getById",
    "clickhouse.query",
    "POST /api/collector",
  ])("withholds %j from a page, which writes only its own names and patterns", (value) => {
    expect(asKnownSpanName({ value, source: "browser" })).toBeUndefined();
  });

  it("answers a page's route only as one of the app's own patterns", () => {
    expect(asKnownRoute({ value: "/:project/traces", source: "browser" })).toBe("/:project/traces");
    expect(asKnownRoute({ value: "/acme-secret/traces", source: "browser" })).toBeUndefined();
    expect(asKnownRoute({ value: "/api/collector", source: "browser" })).toBeUndefined();
    expect(asKnownRoute({ value: "traces" })).toBeUndefined();
    expect(asKnownRoute({ value: `/api${"/a".repeat(2_000)}` })).toBeUndefined();
  });

  it("answers an error class of ours from a server and not from a page", () => {
    expect(asKnownErrorType({ value: "StaffFunctionBadInputError" })).toBe(
      "StaffFunctionBadInputError",
    );
    expect(
      asKnownErrorType({ value: "StaffFunctionBadInputError", source: "browser" }),
    ).toBeUndefined();
    expect(asKnownErrorType({ value: "staff_function_bad_input", source: "browser" })).toBe(
      "staff_function_bad_input",
    );
    expect(asKnownErrorType({ value: "AcmeSecretPlanError" })).toBeUndefined();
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

    expect(answerOf({ name: "clickhouse.query", attributes })).toEqual({
      traceId: span.traceId,
      spanId: span.spanId,
      parentId: null,
      service: "langwatch-app",
      source: "server",
      isVerified: true,
      route: "/:project/traces",
      spanName: "clickhouse.query",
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

    expect(answerOf({ service: "langwatch-app-browser", attributes })).toMatchObject({
      source: "browser",
      isVerified: false,
      navigationType: "resolved",
      bootOutcome: "stalled",
      projectId: null,
      organizationId: null,
    });
  });

  it("answers an exception's class where no error code was written", () => {
    expect(answerOf({ exceptionTypes: ["TypeError"] }).errorType).toBe("TypeError");
  });

  it("answers no id of an organization or project that does not exist", () => {
    const attributes = new Map([
      ["organization.id", ["org_acmesecretplan"]],
      ["project.id", ["project_acmesecretplan"]],
    ]);

    expect(answerOf({ attributes })).toMatchObject({ projectId: null, organizationId: null });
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
    const answered = answerOf({
      name: text,
      service: text,
      status: text,
      exceptionTypes: [text],
      attributes: new Map(keys.map((key) => [key, [text]])),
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
        ["span.project.id", "project_acmesecretplan"],
        ["span.organization.id", "org_acme"],
        ["p", "0.95"],
        ["__bucket", "acme"],
        ["__name__", "rate"],
      ]),
      points: [
        { atMs: 1_793_000_000_000, value: 1.5 },
        { atMs: 1_793_000_060_000, value: 2 },
      ],
    };

    expect(seriesAnswerOf({ series, known: KNOWN, maxPoints: 1 })).toEqual({
      labels: {
        "resource.service.name": "langwatch-app",
        "span.organization.id": "org_acme",
        "span.project.id": null,
        name: null,
        p: "0.95",
        __bucket: null,
      },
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
