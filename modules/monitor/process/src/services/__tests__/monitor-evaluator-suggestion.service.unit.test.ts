/**
 * Suggested evaluators: what is read, what the model is asked, what is kept, and how it fails.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLProtections,
  LangWatchQLQueryResult,
} from "@langwatch/analytics-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryEvaluatorSuggestionCacheRepository } from "../../repositories/memory/memory.evaluator-suggestion-cache.repository.ts";
import { MonitorEvaluatorSuggestionService } from "../monitor-evaluator-suggestion.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const PROJECT = { projectId: "project-1" };
const SUGGESTIONS = ["Promised a refund", "Asked twice for the order", "User frustration"];

/** What a project with no privacy rule answers. */
const OPEN: LangWatchQLProtections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  catalogue: { permissions: [] },
};

function resultOf(rows: Record<string, unknown>[]): LangWatchQLQueryResult {
  return {
    columns: [],
    rows,
    statistics: { elapsedMs: 1, rowsRead: rows.length, bytesRead: 0, rowsReturned: rows.length },
    diagnostics: [],
    followsTimeWindow: false,
    followsGranularity: false,
  };
}

function serviceWith({
  traceIds = ["trace-1", "trace-2"],
  texts = [{ input: "Where is my order?", output: "On its way." }],
  answer = async () => ({ suggestions: SUGGESTIONS }),
  enabled = true,
  protections = OPEN,
}: {
  traceIds?: string[];
  texts?: Record<string, unknown>[];
  answer?: () => Promise<unknown>;
  enabled?: boolean;
  protections?: LangWatchQLProtections;
} = {}) {
  const policy = { protections };
  const clock = { nowMs: 0 };
  const statements: string[] = [];
  const generateStructured = vi.fn<ModelProviderApi["generateStructured"]>(answer);
  const service = MonitorEvaluatorSuggestionService.create({
    cache: MemoryEvaluatorSuggestionCacheRepository.create({ nowMs: () => clock.nowMs }),
    analytics: createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async () =>
        ({}) as Awaited<ReturnType<AnalyticsApi["resolveApiKeyRunCaller"]>>,
      resolveProjectProtections: async () => policy.protections,
      executeLangWatchQL: async ({ sql }) => {
        statements.push(sql);
        return resultOf(
          sql.startsWith("SELECT TraceId") ? traceIds.map((TraceId) => ({ TraceId })) : texts,
        );
      },
    }),
    models: createApiFixture<ModelProviderApi>({ generateStructured }),
    isEnabled: async () => enabled,
  });
  return { service, clock, policy, statements, generateStructured };
}

describe("MonitorEvaluatorSuggestionService.findSuggestions()", () => {
  /** @scenario "Suggestions are written once a day for a project" */
  it("asks the fast model once a day, with the start of the latest application traces", async () => {
    const { service, clock, statements, generateStructured } = serviceWith();

    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({ suggestions: SUGGESTIONS });
    clock.nowMs = DAY_MS - 1;
    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({ suggestions: SUGGESTIONS });

    expect(generateStructured).toHaveBeenCalledTimes(1);
    const [asked] = generateStructured.mock.calls[0]!;
    expect(asked).toMatchObject({
      projectId: "project-1",
      featureKey: "monitor.suggest_evaluators",
    });
    expect(asked.prompt).toContain("Where is my order?");
    expect(statements).toHaveLength(2);
    for (const sql of statements) expect(sql).toContain("langwatch.origin");
    expect(statements[1]).toContain("TraceId IN ('trace-1', 'trace-2')");

    clock.nowMs = DAY_MS;
    await service.findSuggestions(PROJECT);
    expect(generateStructured).toHaveBeenCalledTimes(2);
  });

  it("reads ten traces, spread over the latest, whatever their ids hold", async () => {
    const traceIds = Array.from({ length: 50 }, (_, index) => `it's-${index}`);
    const { service, statements } = serviceWith({ traceIds });

    await service.findSuggestions(PROJECT);

    const read = [...(statements[1]?.matchAll(/'it\\'s-(\d+)'/g) ?? [])].map(([, id]) => id);
    expect(read).toEqual(["0", "5", "10", "15", "20", "25", "30", "35", "40", "45"]);
  });

  it("offers three short lines, each once", async () => {
    const { service } = serviceWith({
      answer: async () => ({
        suggestions: [
          "  User   frustration. ",
          "user frustration",
          "x".repeat(81),
          "B1 x",
          "C2 x",
          "D3 x",
        ],
      }),
    });

    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({
      suggestions: ["User frustration", "B1 x", "C2 x"],
    });
  });

  /** @scenario "A project with no trace calls no model for suggestions" */
  it.each([
    { sent: "no trace", options: { traceIds: [] } },
    { sent: "traces with no text", options: { texts: [{ input: "", output: null }] } },
  ])("answers none and calls no model for a project that sent $sent", async ({ options }) => {
    const { service, statements, generateStructured } = serviceWith(options);

    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({ suggestions: [] });
    const readOnce = statements.length;
    await service.findSuggestions(PROJECT);

    expect(generateStructured).not.toHaveBeenCalled();
    expect(statements).toHaveLength(readOnce * 2);
  });

  /** @scenario "A project that hides a text from anyone gets no suggestions" */
  it.each([
    { hidden: "the input", rule: { canSeeCapturedInput: false } },
    { hidden: "the output", rule: { canSeeCapturedOutput: false } },
    { hidden: "an attribute", rule: { hiddenAttributes: ["customer.*"] } },
    { hidden: "tool calls", rule: { contentCategories: { tools: { canSee: false } } } },
    {
      hidden: "everything, as its rules cannot be read,",
      rule: { canSeeCapturedInput: false, canSeeCapturedOutput: false, hiddenAttributes: ["*"] },
    },
  ])("reads nothing for a project that hides $hidden from anyone", async ({ rule }) => {
    const { service, statements, generateStructured } = serviceWith({
      protections: { ...OPEN, ...rule },
    });

    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({ suggestions: [] });

    expect(statements).toEqual([]);
    expect(generateStructured).not.toHaveBeenCalled();
  });

  /** @scenario "A privacy rule switched on hides the suggestions kept before it" */
  it.each([
    { hidden: "input", rule: { canSeeCapturedInput: false } },
    { hidden: "output", rule: { canSeeCapturedOutput: false } },
    { hidden: "tool calls", rule: { contentCategories: { tools: { canSee: false } } } },
  ])("stops showing the kept suggestions once a rule hides the $hidden", async ({ rule }) => {
    const { service, policy } = serviceWith();
    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({ suggestions: SUGGESTIONS });

    policy.protections = { ...OPEN, ...rule };

    await expect(service.findSuggestions(PROJECT)).resolves.toEqual({ suggestions: [] });
  });

  /** @scenario "Suggestions that could not be made are asked for again" */
  it.each([
    { failure: "a timeout", answer: () => Promise.reject(new DOMException("", "TimeoutError")) },
    { failure: "an answer without suggestions", answer: async () => ({ ideas: [] }) },
  ])("refuses $failure as an AI call failure and keeps nothing", async ({ answer }) => {
    const { service, generateStructured } = serviceWith({ answer });

    for (let asked = 1; asked <= 2; asked += 1) {
      await expect(service.findSuggestions(PROJECT)).rejects.toMatchObject({
        code: "ai_call_failed",
        meta: { featureDisplayName: "Evaluator suggestions" },
      });
      expect(generateStructured).toHaveBeenCalledTimes(asked);
    }
  });

  /** @scenario "Suggestions are refused without the online evaluations editor" */
  it("refuses with the editor flag off, before any trace is read", async () => {
    const { service, statements } = serviceWith({ enabled: false });

    await expect(service.findSuggestions(PROJECT)).rejects.toMatchObject({
      code: "monitor_templates_not_enabled",
    });
    expect(statements).toEqual([]);
  });
});
