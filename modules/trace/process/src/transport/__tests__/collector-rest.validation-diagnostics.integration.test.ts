/**
 * @vitest-environment node
 * Verifies rejection payloads distinguish schema bugs from sender errors.
 * Builds the router directly: proves what it answers, not whether mounted.
 */
import { canonicalErrorResponse, createRestRuntime } from "@langwatch/api/rest";
import { HandledError } from "@langwatch/handled-error";
import type * as observabilityModule from "@langwatch/observability";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CollectorIngestInput } from "../../features/ingestion/rules/trace-collector-body.rules.ts";

const logCalls: { level: string; fields: unknown; message: string }[] = [];

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  const record = (level: string) => (fields: unknown, message?: string) => {
    logCalls.push(
      typeof fields === "string"
        ? { level, fields: {}, message: fields }
        : { level, fields, message: message ?? "" },
    );
  };
  return {
    ...actual,
    // validationMeta stays real — it is the unit under test here.
    createLogger: () => ({
      debug: record("debug"),
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
    }),
  };
});

const { collectorRest } = await import("../collector.rest.ts");
const { TraceCollectorDispatchService } =
  await import("../../features/ingestion/services/trace-collector-dispatch.service.ts");

const project = { id: "project-123", teamId: "team-1", organizationId: "org-1" };

const NOW = Date.now();

/** Distinctive enough that finding it anywhere in a log is unambiguous. */
const CUSTOMER_SECRET = "sk-live-CUSTOMER-PROMPT-DO-NOT-LOG";

const reportedErrors: { message: string; context: unknown }[] = [];
let ingestedSpanCount = 0;
/** How the pipeline answers a span, in place of storing it. */
let ingestSpan: () => Promise<{ status: string; error?: string }>;

const runtime = createRestRuntime({
  authorization: restTestAuthorization(),
  identity: {
    authenticate: () => {
      throw new Error("The collector resolves its own credential.");
    },
  },
});

const collector = runtime.mount(collectorRest.router(), {
  app: () => ({
    collectorCredential: async () => ({
      project,
      markUsed: () => undefined,
      key: { kind: "api_key", apiKeyId: "key_collector", ownerUserId: null },
    }),
    collectorUsageLimit: async () => undefined,
    collectorIngest: (input: CollectorIngestInput) =>
      TraceCollectorDispatchService.create({
        ingestSpan: () => ingestSpan(),
        reportEvaluation: async () => undefined,
        deriveEvaluatorId: (name: string) => name,
      }).ingest(input),
    collectorReportError: (error: Error, context: unknown) => {
      reportedErrors.push({ message: error.message, context });
    },
  }),
  credential: "public",
  onError: (error, context) =>
    HandledError.isHandled(error)
      ? canonicalErrorResponse(error, context)
      : context.json({ error: String(error) }, 500),
});

function postCollector(body: unknown) {
  return collector.request("/api/collector", {
    method: "POST",
    headers: { "X-Auth-Token": "test-token", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * The rejection record, insisted upon. Returning it optionally let a missing
 * record surface as "cannot read .issues of undefined" from whichever
 * assertion happened to run first, which names neither the test nor the cause.
 */
function rejectionLog() {
  const log = logCalls.find((call) => call.message.startsWith("invalid "));
  if (!log) {
    throw new Error(
      `no rejection was logged; saw: ${logCalls.map((c) => c.message).join(", ") || "nothing"}`,
    );
  }
  return log as { level: string; fields: Record<string, any>; message: string };
}

/** Everything we handed the log sink and the error reporter, as one searchable string. */
function everythingLogged() {
  return JSON.stringify({ logCalls, reported: reportedErrors });
}

beforeEach(() => {
  logCalls.length = 0;
  reportedErrors.length = 0;
  ingestedSpanCount = 0;
  ingestSpan = async () => {
    ingestedSpanCount++;
    return { status: "collected" };
  };
});

describe("given a span that fails schema validation", () => {
  const badSpan = {
    type: "span",
    span_id: "span-1",
    trace_id: "trace-1",
    timestamps: { started_at: CUSTOMER_SECRET, finished_at: NOW },
  };

  describe("when a field has the wrong type", () => {
    it("answers 400", async () => {
      const response = await postCollector({ trace_id: "trace-1", spans: [badSpan] });

      expect(response.status).toBe(400);
    });

    /** @scenario A validation failure is a client error, not a server error */
    it("logs the rejection as a client error, not a server error", async () => {
      await postCollector({ trace_id: "trace-1", spans: [badSpan] });

      expect(rejectionLog().level).toBe("warn");
    });

    /** @scenario A rejected span reports the failing path and rule */
    it("names the failing path and the rule that rejected it", async () => {
      await postCollector({ trace_id: "trace-1", spans: [badSpan] });

      const issues = rejectionLog().fields.issues as { path: string; code: string }[];
      expect(issues.map((issue) => issue.path).join(" ")).toContain("timestamps.started_at");
      expect(issues.map((issue) => issue.code)).toContain("invalid_type");
      expect(rejectionLog().fields.issueCount).toBeGreaterThan(0);
    });

    /** @scenario Customer values never reach the log */
    it("keeps the offending value out of the log and out of the error reporter", async () => {
      await postCollector({ trace_id: "trace-1", spans: [badSpan] });

      expect(everythingLogged()).not.toContain(CUSTOMER_SECRET);
    });

    it("still tells the sender what was wrong", async () => {
      const response = await postCollector({ trace_id: "trace-1", spans: [badSpan] });

      expect(((await response.json()) as { error: string }).error).toMatch(/timestamps/);
    });
  });

  describe("when the span carries customer content in other fields", () => {
    it("does not log the rest of the span either", async () => {
      await postCollector({
        trace_id: "trace-1",
        spans: [
          {
            type: "span",
            span_id: "span-1",
            trace_id: "trace-1",
            input: { type: "text", value: CUSTOMER_SECRET },
            timestamps: { started_at: "not-a-number", finished_at: NOW },
          },
        ],
      });

      expect(everythingLogged()).not.toContain(CUSTOMER_SECRET);
    });
  });
});

describe("given a trace body that fails schema validation", () => {
  describe("when the body is submitted", () => {
    /** @scenario The request body is not logged */
    it("does not log the body", async () => {
      await postCollector({ trace_id: { nested: CUSTOMER_SECRET }, spans: [] });

      expect(everythingLogged()).not.toContain(CUSTOMER_SECRET);
    });

    it("logs the rejection at warning level, with structured issues", async () => {
      await postCollector({ trace_id: { nested: "bad" }, spans: [] });

      expect(rejectionLog().level).toBe("warn");
      expect(Array.isArray(rejectionLog().fields.issues)).toBe(true);
    });
  });
});

describe("given a spans field that is not an array", () => {
  describe("when the body is submitted", () => {
    it("reports the type without the value", async () => {
      await postCollector({ trace_id: "trace-1", spans: CUSTOMER_SECRET });

      const log = logCalls.find((call) => call.message.includes("expecting array"));
      expect((log?.fields as Record<string, unknown> | undefined)?.receivedType).toBe("string");
      expect(everythingLogged()).not.toContain(CUSTOMER_SECRET);
    });
  });
});

describe("given a span whose time cannot be stored", () => {
  const span = (spanId: string, timestamps: { started_at: number; finished_at: number }) => ({
    type: "span",
    span_id: spanId,
    trace_id: "trace-1",
    timestamps,
  });

  describe("when its start time is zero and a valid sibling arrives with it", () => {
    /** @scenario "A span whose start time cannot be stored is rejected at ingestion" */
    it("drops only that span, names the field, and still dispatches the sibling", async () => {
      const response = await postCollector({
        trace_id: "trace-1",
        spans: [
          span("span-1", { started_at: 0, finished_at: NOW }),
          span("span-2", { started_at: NOW, finished_at: NOW }),
        ],
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        partialSuccess: { rejectedSpans: number; errorMessage: string };
      };
      expect(body.partialSuccess.rejectedSpans).toBe(1);
      expect(body.partialSuccess.errorMessage).toContain("started_at");
      expect(ingestedSpanCount).toBe(1);
    });
  });

  describe("when its end time is zero", () => {
    /** @scenario "A span whose start time cannot be stored is rejected at ingestion" */
    it("drops it, since the end time is written to the same kind of column", async () => {
      const response = await postCollector({
        trace_id: "trace-1",
        spans: [span("span-1", { started_at: NOW, finished_at: 0 })],
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        partialSuccess: { rejectedSpans: number; errorMessage: string };
      };
      expect(body.partialSuccess.rejectedSpans).toBe(1);
      expect(body.partialSuccess.errorMessage).toContain("finished_at");
      expect(ingestedSpanCount).toBe(0);
    });
  });
});

describe("given spans the pipeline cannot store", () => {
  /** @scenario "Spans the collector could not store are logged by count and type" */
  it("logs how many failed and the types of the errors, never their sentences", async () => {
    const answers: (typeof ingestSpan)[] = [
      async () => ({ status: "failed", error: `refused ${CUSTOMER_SECRET}` }),
      async () => {
        throw new RangeError(`too long: ${CUSTOMER_SECRET}`);
      },
    ];
    ingestSpan = () => answers.shift()!();
    const timestamps = { started_at: NOW, finished_at: NOW };

    const response = await postCollector({
      trace_id: "trace-1",
      spans: ["span-1", "span-2"].map((span_id) => ({
        type: "span",
        span_id,
        trace_id: "trace-1",
        timestamps,
      })),
    });

    expect(response.status).toBe(500);
    const log = logCalls.find((call) => call.message.startsWith("Error dispatching collector"));
    expect(log?.fields).toMatchObject({
      failureCount: 2,
      errorTypes: ["SpanIngestionFailed", "RangeError"],
    });
    expect(everythingLogged()).not.toContain(CUSTOMER_SECRET);
  });
});

function postRaw(raw: string, contentType: string) {
  return collector.request("/api/collector", {
    method: "POST",
    headers: { "X-Auth-Token": "test-token", "Content-Type": contentType },
    body: raw,
  });
}

describe("given a body the framework refuses", () => {
  describe.each([
    {
      case: "sent as text/plain",
      raw: "{}",
      contentType: "text/plain",
      status: 400,
      code: "malformed_request",
    },
    {
      case: "that does not parse",
      raw: "{not json",
      contentType: "application/json",
      status: 400,
      code: "malformed_request",
    },
    {
      case: "that is a json array",
      raw: "[]",
      contentType: "application/json",
      status: 422,
      code: "validation_error",
    },
    {
      case: "that is json null",
      raw: "null",
      contentType: "application/json",
      status: 422,
      code: "validation_error",
    },
  ])("when the body is $case", ({ raw, contentType, status, code }) => {
    it("answers the framework's default refusal", async () => {
      const response = await postRaw(raw, contentType);

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ code });
    });
  });
});
