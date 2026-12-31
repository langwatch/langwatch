/**
 * The fields a legacy trace names in its own words, under a rule on the attribute behind them.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Protections, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applyTraceProtections } from "../../features/read/rules/trace-read-redaction.rules.ts";

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const trace: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {
    user_id: "user-1",
    thread_id: "thread-1",
    labels: ["beta"],
    plan: "gold",
    profile: '{"age":42,"city":"Utrecht"}',
  },
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [
    {
      trace_id: "trace-1",
      span_id: "span-1",
      type: "llm",
      name: "answer",
      model: "model-1",
      vendor: "acme-ai",
      timestamps: { started_at: 1, finished_at: 2 },
    },
  ],
  events: [
    {
      event_id: "event-1",
      event_type: "feedback",
      project_id: "project-1",
      trace_id: "trace-1",
      metrics: { score: 4, vote: 1 },
      event_details: { comment: "late", team: "north" },
      timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    },
  ],
};

const readHiding = (first: Trace | string = trace, ...rest: string[]) => {
  const [read, patterns] = typeof first === "string" ? [trace, [first, ...rest]] : [first, rest];
  const protections: Protections = {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    canSeeCosts: true,
    hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
  };
  return applyTraceProtections(read, protections);
};

describe("given a trace read over REST or exported", () => {
  /** @scenario "A trace's metadata hides a restricted attribute under its short name" */
  it("hides each metadata field by the attribute behind it, and keeps the others", () => {
    expect(readHiding("langwatch.user_id", "langwatch.labels", "metadata.plan").metadata).toEqual({
      ...trace.metadata,
      user_id: PLACEHOLDER,
      labels: [PLACEHOLDER],
      plan: PLACEHOLDER,
    });
    expect(readHiding("gen_ai.conversation.id").metadata).toMatchObject({
      thread_id: PLACEHOLDER,
      user_id: "user-1",
    });
  });

  /** @scenario "A trace's metadata hides a restricted attribute under its short name" */
  it("hides a key nested in JSON text, and keeps its neighbours", () => {
    const { profile } = readHiding("metadata.profile.age").metadata;

    expect(profile).toBe(JSON.stringify({ age: PLACEHOLDER, city: "Utrecht" }));
  });

  /** @scenario "A trace's metadata hides a restricted attribute under its short name" */
  it("keeps the nested key a rule on another attribute only shares its last name with", () => {
    expect(readHiding("metadata.age").metadata).toEqual(trace.metadata);
    expect(readHiding("metadata").metadata).toMatchObject({ profile: PLACEHOLDER });
  });

  /** @scenario "A span and an event leave out what is copied from a restricted attribute" */
  it("leaves out a span's model and type", () => {
    expect(readHiding("metadata.model").spans?.[0]).toMatchObject({ model: null, type: "llm" });
    expect(readHiding("langwatch.span.type").spans?.[0]).toMatchObject({
      model: "model-1",
      type: "span",
    });
  });

  /** @scenario "A span and an event leave out what is copied from a restricted attribute" */
  it("leaves out a span's vendor, and the documents it retrieved", () => {
    const rag = {
      trace_id: "trace-1",
      span_id: "span-2",
      type: "rag" as const,
      contexts: [{ document_id: "doc-1", chunk_id: "chunk-1", content: "band A" }],
      timestamps: { started_at: 1, finished_at: 2 },
    };
    const read = (pattern: string) =>
      readHiding({ ...trace, spans: [...(trace.spans ?? []), rag] }, pattern).spans;

    expect(read("gen_ai.system")?.[0]).toMatchObject({ vendor: null, model: "model-1" });
    expect(read("langwatch.rag.contexts")?.[1]).toMatchObject({ contexts: [] });
    expect(read("acme.*")).toMatchObject([{ vendor: "acme-ai" }, { contexts: rag.contexts }]);
  });

  /** @scenario "A span and an event leave out what is copied from a restricted attribute" */
  it("leaves out an event's restricted numbers and hides its details", () => {
    const event = readHiding("event.metrics.score", "event.details.comment").events?.[0];

    expect(event).toMatchObject({
      event_type: "feedback",
      event_details: { comment: PLACEHOLDER, team: "north" },
    });
    expect(event?.metrics).toEqual({ vote: 1 });
  });

  /** @scenario "A span and an event leave out what is copied from a restricted attribute" */
  it("reads as captured when nothing is restricted", () => {
    const read = readHiding();

    expect(read.metadata).toEqual(trace.metadata);
    expect(read.spans?.[0]).toMatchObject({ model: "model-1", type: "llm" });
    expect(read.events?.[0]).toEqual(trace.events?.[0]);
  });
});
