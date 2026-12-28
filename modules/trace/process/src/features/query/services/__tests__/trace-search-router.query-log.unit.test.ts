/**
 * What the process writes when a model never wrote a query that parses, through the real logger.
 * @see specs/observability/ai-error-content.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type * as Observability from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof Observability>();
  const factory = actual.createLoggerFactory({ environment: "test", level: "info" });
  return { ...actual, createLogger: (name: string) => factory.createLogger(name) };
});

import { TraceAiQueryService } from "../trace-ai-query.service.ts";
import { TraceSearchRouterService } from "../trace-search-router.service.ts";
import { deps, input } from "./trace-search-router.harness.ts";

const MARKER = "zq7marka";

/** The router over the real composer, whose model only writes queries that do not parse. */
function routerAnswering(query: string): TraceSearchRouterService {
  const filter = { kind: "filter", route: "filter", query, reason: "It asks for it." };
  const answers = [filter, { ...filter, kind: "apply_query" }];
  const models: Pick<ModelProviderApi, "generateText" | "generateStructured"> = {
    generateText: async () => ({ text: query }),
    generateStructured: async ({ schema }) => answers.find((answer) => schema.validate(answer)),
  };
  const facets: Pick<TraceApi, "readFacetValues"> = {
    readFacetValues: async () => {
      throw new Error("facets down");
    },
  };
  const composer = TraceAiQueryService.create({ models, facets });
  return TraceSearchRouterService.create(
    deps({
      buildFilter: (asked) => composer.generateTraceAction(asked),
      buildQuestion: (asked) => composer.generateInstantEvalQuestion(asked),
      routeWithModel: (asked) => composer.generateSearchRoute(asked),
    }),
  );
}

describe("given a model whose query never parses", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "A query a model wrote is logged by its size and where it broke" */
  it.each([
    ["a filter", { classified: "filter" as const }, "Filter route could not be built"],
    [
      "a question",
      { classified: "instant_eval" as const, isInstantEvalAvailable: true },
      "Instant Eval question could not be written",
    ],
    ["a route", {}, "Model could not route the search"],
  ])("falls back from %s without its query in the log", async (_name, asked, message) => {
    for (const query of [`${MARKER} foo)`, `${MARKER}:`]) {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      await routerAnswering(query).route(input({ text: `find ${MARKER}`, ...asked }));
      const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      stdout.mockRestore();

      expect(written).toContain(message);
      expect(written).toContain('"code":"ai_query_provider_error"');
      expect(written).not.toContain(MARKER);
    }
  });
});
