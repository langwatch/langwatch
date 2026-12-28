/**
 * @vitest-environment node
 * The custom metadata the run matches against equals what a stored trace's metadata shows.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import { customMetadataOfTraceMetadata, customTraceMetadataOf } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { mapAttributesToMetadata } from "../trace-legacy-summary-mapping.rules.ts";

const FOLDED: Record<string, Record<string, string>> = {
  "metadata keys": { "metadata.plan": "pro", "metadata.region": "eu" },
  "a bare resource attribute": { plan: "pro", "deployment.zone": "a" },
  "reserved fields beside custom ones": {
    "gen_ai.conversation.id": "thread-1",
    "langwatch.user_id": "user-1",
    "langwatch.customer_id": "customer-1",
    "langwatch.labels": '["beta"]',
    "langwatch.prompt_ids": '["prompt-1"]',
    "langwatch.origin": "application",
    "langwatch.reserved.log_record_count": "3",
    "sdk.name": "langwatch",
    "telemetry.sdk.language": "python",
    "langgraph.thread_id": "graph-1",
    "metadata.models": '["gpt-5"]',
    "metadata.thread_id": "thread-2",
    "metadata.sdk_version": "1.0.0",
    "metadata.plan": "pro",
  },
  "one key in two spellings": { "metadata.plan": "pro", plan: "free" },
  "the bare spelling folded first": { plan: "free", "metadata.plan": "pro" },
  "keys named like object properties": { "metadata.constructor": "pro", custom: "yes" },
  "run ids the fold lifts from spans": { "scenario.run_id": "run-1", "evaluation.run_id": "run-2" },
  "metadata keys with internal prefixes": {
    "metadata.sdk.version": "1.0.0",
    "metadata.langwatch.team": "core",
    "metadata.plan": "pro",
  },
};

describe("custom trace metadata", () => {
  describe.each(Object.entries(FOLDED))("given a trace that folded %s", (_, attributes) => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("shows in the stored metadata every custom key the run matches", () => {
      const stored = mapAttributesToMetadata(attributes, "topic-1", "subtopic-1");

      expect(customMetadataOfTraceMetadata(stored)).toMatchObject(
        customTraceMetadataOf(attributes),
      );
    });
  });

  describe("given metadata keys sent with internal prefixes", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("keeps them in the run and in the stored metadata", () => {
      const attributes = FOLDED["metadata keys with internal prefixes"] ?? {};
      const expected = { "sdk.version": "1.0.0", "langwatch.team": "core", plan: "pro" };
      const stored = mapAttributesToMetadata(attributes, "topic-1", "subtopic-1");

      expect(customTraceMetadataOf(attributes)).toEqual(expected);
      expect(customMetadataOfTraceMetadata(stored)).toEqual(expected);
    });
  });

  describe("given a stored trace with log records", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("leaves the mapper's log count echo out of the stored custom metadata", () => {
      const stored = mapAttributesToMetadata(
        { "langwatch.reserved.log_record_count": "3", "metadata.plan": "pro" },
        null,
        null,
      );

      expect(customMetadataOfTraceMetadata(stored)).toEqual({ plan: "pro" });
    });
  });

  describe("given a stored trace in the old custom wrapper shape", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("reads the wrapper's keys, and a flat custom string as a key", () => {
      expect(customMetadataOfTraceMetadata({ custom: { env: "staging" }, plan: "pro" })).toEqual({
        env: "staging",
        plan: "pro",
      });
      expect(customMetadataOfTraceMetadata({ custom: "yes" })).toEqual({ custom: "yes" });
    });
  });

  describe("given OTel resource attributes and a legacy REST metadata key", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("keeps the OTel keys out and reads the REST key by its own name", () => {
      expect(
        customTraceMetadataOf({
          "service.name": "api",
          "http.method": "GET",
          "langwatch.metadata.region": "eu",
          region: "us",
        }),
      ).toEqual({ region: "eu" });
    });
  });

  describe("given one key sent as metadata and as a bare attribute", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("keeps the value sent as metadata, whichever folded first", () => {
      expect(customTraceMetadataOf({ plan: "free", "metadata.plan": "pro" })).toEqual({
        plan: "pro",
      });
    });
  });

  describe("given reserved fields beside one custom key", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("keeps only the custom keys", () => {
      expect(customTraceMetadataOf(FOLDED["reserved fields beside custom ones"] ?? {})).toEqual({
        models: '["gpt-5"]',
        plan: "pro",
      });
    });
  });
});
