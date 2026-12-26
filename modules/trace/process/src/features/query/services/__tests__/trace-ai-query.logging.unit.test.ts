/**
 * What a model-written query that does not parse leaves in the log. The model writes it from the
 * person's sentence. Spec: specs/observability/ai-error-content.feature.
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => vi.fn());
vi.mock("@langwatch/observability", () => ({
  createLogger: () => ({ info: logged, warn: logged, error: logged, debug: logged }),
}));

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { TraceAiQueryService } from "../trace-ai-query.service.ts";

const MARKER = "zq7marka";
const INPUT = {
  projectId: "p1",
  authorization: ownProof({ projectId: "p1" }),
  protections: { canSeeCapturedInput: true, canSeeCapturedOutput: true },
  timeRange: { from: 1_000, to: 2_000 },
};

function serviceAnswering(query: string) {
  return TraceAiQueryService.create({
    models: {
      generateText: vi.fn<ModelProviderApi["generateText"]>(async () => ({ text: query })),
      generateStructured: vi.fn<ModelProviderApi["generateStructured"]>(async () => ({
        kind: "apply_query",
        route: "filter",
        query,
      })),
    },
    facets: { readFacetValues: vi.fn(async () => Promise.reject(new Error("facets down"))) },
  });
}

const CALLS = {
  generateTraceQueryFromPrompt: (service: TraceAiQueryService) =>
    service.generateTraceQueryFromPrompt({ ...INPUT, prompt: MARKER }),
  generateTraceAction: (service: TraceAiQueryService) =>
    service.generateTraceAction({ ...INPUT, prompt: MARKER }),
  generateSearchRoute: (service: TraceAiQueryService) =>
    service.generateSearchRoute({
      ...INPUT,
      text: MARKER,
      target: "traces",
      known: { evaluators: [], events: [] },
      isLangyAvailable: false,
      isInstantEvalAvailable: false,
    }),
};

beforeEach(() => logged.mockClear());

describe("given a model that writes a query that does not parse", () => {
  describe.each(Object.entries(CALLS))("when %s retries", (_name, call) => {
    /** @scenario "A query a model wrote is logged by its size and where it broke" */
    it("logs where the query broke and nothing of it", async () => {
      const outcome = await call(serviceAnswering(`${MARKER} foo)`)).catch(
        (error: unknown) => error,
      );

      expect(logged).toHaveBeenCalledTimes(3);
      expect(logged.mock.calls[0]?.[0]).toEqual({
        projectId: "p1",
        attempt: 1,
        problem: "syntax",
        position: expect.stringMatching(/^line 1 column \d+$/),
        queryLength: `${MARKER} foo)`.length,
      });
      expect(JSON.stringify(logged.mock.calls)).not.toContain(MARKER);
      // The person still reads the query that failed.
      expect(JSON.stringify(outcome)).toContain(MARKER);
    });
  });

  it.each([
    { query: `${MARKER}:`, expected: { problem: "unsupported", queryLength: 9 } },
    { query: "", expected: { problem: "empty", queryLength: 0 } },
  ])("names the problem of $expected.problem", async ({ query, expected }) => {
    await CALLS.generateTraceQueryFromPrompt(serviceAnswering(query));
    expect(logged.mock.calls[0]?.[0]).toEqual({ projectId: "p1", attempt: 1, ...expected });
  });
});
