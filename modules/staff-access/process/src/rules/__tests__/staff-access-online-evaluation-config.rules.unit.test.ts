/** @see modules/staff-access/specs/staff-access-functions-online-evaluations.feature */
import { findModelById } from "@langwatch/model-provider-contract";
import { MONITOR_MATCH_PLAN_VERSION, type MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { otherKeyOf } from "../staff-access-function.rules.ts";
import {
  engineReadOf,
  maskedModel,
  matchedByOf,
  wordOrDigest,
} from "../staff-access-online-evaluation-config.rules.ts";

const CATALOGUE_MODEL = "openai/gpt-6-luna";

type MatchFields = Pick<
  MonitorWithEvaluator,
  "level" | "query" | "matchPlan" | "checkType" | "endRule"
>;
const PLAN = {
  mode: "streaming",
  version: MONITOR_MATCH_PLAN_VERSION,
} as MonitorWithEvaluator["matchPlan"];
const STALE_PLAN = { mode: "streaming", version: 1 } as MonitorWithEvaluator["matchPlan"];
const CONVERSATION_PLAN = {
  mode: "conversation_end",
  version: MONITOR_MATCH_PLAN_VERSION,
} as MonitorWithEvaluator["matchPlan"];
const conversationQuery: MatchFields = {
  level: "thread",
  query: "SELECT ConversationId FROM conversations",
  matchPlan: CONVERSATION_PLAN,
  checkType: "langevals/llm_boolean",
  endRule: null,
};
const traceQuery: MatchFields = {
  level: "trace",
  query: "SELECT TraceId FROM traces",
  matchPlan: PLAN,
  checkType: "langevals/llm_boolean",
  endRule: null,
};

describe("maskedModel", () => {
  describe("given a judge set to a catalogue model and another to a custom deployment", () => {
    /** @scenario "A model outside the catalogue answers as a digest beside its provider" */
    it("answers the catalogue model as written and the deployment as a digest", () => {
      expect(findModelById(CATALOGUE_MODEL)).toHaveLength(1);

      expect(maskedModel(CATALOGUE_MODEL)).toEqual({ model: CATALOGUE_MODEL, provider: "openai" });
      expect(maskedModel("azure/acme-secret-deployment")).toEqual({
        model: otherKeyOf("azure/acme-secret-deployment"),
        provider: "azure",
      });
    });

    it("answers no provider for a prefix the registry does not name", () => {
      expect(maskedModel("acme-internal/judge").provider).toBeNull();
    });

    it("never takes an inherited object member for a catalogue model or a provider", () => {
      expect(maskedModel("constructor")).toEqual({
        model: otherKeyOf("constructor"),
        provider: null,
      });
      expect(maskedModel("toString/judge")).toEqual({
        model: otherKeyOf("toString/judge"),
        provider: null,
      });
    });
  });
});

describe("wordOrDigest", () => {
  it("answers a listed word as written and anything else as a digest", () => {
    const words = new Set(["thread_id"]);

    expect(wordOrDigest({ value: "thread_id", words })).toBe("thread_id");
    expect(wordOrDigest({ value: "acme_customer_tier", words })).toBe(
      otherKeyOf("acme_customer_tier"),
    );
  });
});

describe("matchedByOf", () => {
  /** @scenario "What decides a match follows the editor flag as read now" */
  it("matches by query under the flag, else by preconditions or nothing", () => {
    const decide = (monitor: MatchFields, editorFlagOn: boolean) =>
      matchedByOf({ monitor, engine: null, editorFlagOn });

    expect(decide(traceQuery, true)).toBe("query");
    expect(decide(traceQuery, false)).toBe("preconditions");
    expect(decide({ ...traceQuery, query: null }, true)).toBe("preconditions");
    expect(decide({ ...traceQuery, matchPlan: null }, true)).toBe("preconditions");
    expect(decide({ ...traceQuery, matchPlan: STALE_PLAN }, true)).toBe("nothing");
    expect(decide(conversationQuery, true)).toBe("query");
    expect(decide(conversationQuery, false)).toBe("preconditions");
    expect(decide({ ...conversationQuery, matchPlan: null }, true)).toBe("nothing");
    expect(decide({ ...conversationQuery, query: "SELECT TraceId FROM traces" }, true)).toBe(
      "nothing",
    );
    expect(decide({ ...traceQuery, level: "batch" }, true)).toBe("query");
    expect(decide({ ...traceQuery, level: "batch" }, false)).toBe("nothing");
    expect(decide({ ...traceQuery, level: "batch", query: null }, true)).toBe("nothing");
    expect(decide({ ...traceQuery, checkType: "langwatch/query" }, false)).toBe("nothing");
    expect(decide({ ...traceQuery, checkType: "langwatch/query" }, true)).toBe("query");
    const staleQuery = { ...traceQuery, checkType: "langwatch/query", matchPlan: null };
    expect(decide(staleQuery, true)).toBe("nothing");
  });
});

describe("engineReadOf", () => {
  it("reads a built-in type set on the monitor when it has no evaluator", () => {
    const monitor: MonitorWithEvaluator = {
      id: "monitor_1",
      projectId: "project_1",
      experimentId: null,
      evaluatorId: null,
      checkType: "langevals/llm_boolean",
      name: "Polite",
      slug: "polite",
      executionMode: "ON_MESSAGE",
      enabled: true,
      preconditions: [],
      parameters: { model: CATALOGUE_MODEL, prompt: "Is it polite?" },
      mappings: null,
      sample: 1,
      level: "trace",
      threadIdleTimeout: null,
      createdAt: new Date("2026-10-01T00:00:00Z"),
      updatedAt: new Date("2026-10-01T00:00:00Z"),
      evaluator: null,
    };

    expect(engineReadOf(monitor).engine?.kind).toBe("llm_judge");
  });
});
