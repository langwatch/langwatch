/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import { describe, expect, it } from "vitest";

import { JUDGE_TRACE_ORIGIN, routeJudgeTraceRequest } from "../judge-trace-fetch.rules.ts";

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const LANGWATCH = "https://app.langwatch.test";

const route = (url: string) =>
  routeJudgeTraceRequest({ url, method: "GET", langwatchEndpoint: LANGWATCH });

describe("routeJudgeTraceRequest", () => {
  describe("given a URL on exactly the placeholder origin", () => {
    it.each([
      { name: "as written", url: `${JUDGE_TRACE_ORIGIN}/api/trace/${RUN_TRACE}` },
      { name: "in another case", url: `HTTP://Judge-Trace.INVALID/api/trace/${RUN_TRACE}` },
      {
        name: "with the scheme's default port",
        url: `http://judge-trace.invalid:80/api/trace/${RUN_TRACE}`,
      },
    ])("routes a trace read $name to the worker", ({ url }) => {
      expect(route(url)).toEqual({ kind: "trace", traceId: RUN_TRACE });
    });
  });

  describe("given a URL that only looks like the placeholder origin", () => {
    /** @scenario "Only the exact placeholder origin is rerouted" */
    it.each([
      { name: "another port", url: `http://judge-trace.invalid:8080/api/trace/${RUN_TRACE}` },
      { name: "another scheme", url: `https://judge-trace.invalid/api/trace/${RUN_TRACE}` },
      { name: "a longer host", url: `http://judge-trace.invalid.example/api/trace/${RUN_TRACE}` },
      {
        name: "credentials",
        url: `http://judge-trace.invalid@example.test/api/trace/${RUN_TRACE}`,
      },
      { name: "no URL at all", url: "judge-trace.invalid/api/trace" },
    ])("leaves a URL with $name untouched", ({ url }) => {
      expect(route(url)).toEqual({ kind: "untouched" });
    });
  });
});
