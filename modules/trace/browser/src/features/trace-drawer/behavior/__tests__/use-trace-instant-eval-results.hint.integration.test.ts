// @vitest-environment jsdom
/**
 * The drawer's Instant Evals read: asked only with release_instant_eval_results on, over the
 * trace's own time window and for the member the drawer is on.
 * @see modules/trace/specs/trace-instant-eval-results.feature
 */
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import {
  FixtureTraceHost,
  type RecordedCall,
  traceTestProviders,
} from "../../../../__tests__/trace-test-providers.tsx";
import { useTraceInstantEvalResults } from "../use-trace-instant-eval-results.ts";

const TRACE = { traceId: "t1", timestamp: 1_714_476_000_000, durationMs: 4_000 };
const RESULTS_READ = "traces.instantEvalResults";
const FLAG_READ = "featureFlag.isEnabled";

// An aggregate's drawer, open on trace t1 of its member-a.
const DRAWER_ADDRESS =
  "/agg/traces?drawer.open=traceV2Details&drawer.traceId=t1&drawer.tenantId=member-a";

function renderResults({
  isReleased,
  trace = TRACE,
}: {
  isReleased: boolean;
  trace?: typeof TRACE;
}) {
  const calls: RecordedCall[] = [];
  const Providers = traceTestProviders({
    host: new FixtureTraceHost({
      project: { id: "agg", slug: "agg", name: "Aggregate" },
      organization: { id: "org-1" },
    }),
    answers: { [FLAG_READ]: { enabled: isReleased }, [RESULTS_READ]: [] },
    calls,
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      MemoryRouter,
      { initialEntries: [DRAWER_ADDRESS] },
      createElement(Providers, null, children),
    );
  const { result } = renderHook(() => useTraceInstantEvalResults({ trace }), { wrapper });
  return { calls, result };
}

function callTo({ calls, path }: { calls: RecordedCall[]; path: string }) {
  return calls.find((call) => call.path === path);
}

/** Long enough for an answered read to land and any read it enables to be sent. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe("useTraceInstantEvalResults", () => {
  describe("given release_instant_eval_results off", () => {
    /** @scenario "The Instant Evals section reads only with release_instant_eval_results on" */
    it("never runs the read and hides the section", async () => {
      const { calls, result } = renderResults({ isReleased: false });

      await waitFor(() => expect(callTo({ calls, path: FLAG_READ })).toBeDefined());
      await settle();

      expect(callTo({ calls, path: RESULTS_READ })).toBeUndefined();
      expect(result.current.isShown).toBe(false);
    });
  });

  describe("given release_instant_eval_results on", () => {
    /** @scenario "The Instant Evals read keys on the trace's window and its member" */
    it("asks the flag for the member and reads over the trace's own window", async () => {
      const { calls, result } = renderResults({ isReleased: true });

      await waitFor(() => expect(callTo({ calls, path: RESULTS_READ })).toBeDefined());

      expect(callTo({ calls, path: FLAG_READ })?.input).toEqual({
        flag: FrontendFlags.release_instant_eval_results.name,
        projectId: "member-a",
        organizationId: "org-1",
      });
      expect(callTo({ calls, path: RESULTS_READ })?.input).toEqual({
        projectId: "agg",
        traceId: "t1",
        occurredFrom: TRACE.timestamp,
        occurredUntil: TRACE.timestamp + TRACE.durationMs,
        tenantId: "member-a",
      });
      expect(result.current.isShown).toBe(true);
    });

    /** @scenario "The Instant Evals read keys on the trace's window and its member" */
    it("waits while the header still belongs to the previous trace", async () => {
      const { calls, result } = renderResults({
        isReleased: true,
        trace: { ...TRACE, traceId: "t0" },
      });

      await waitFor(() => expect(result.current.isShown).toBe(true));
      await settle();

      expect(callTo({ calls, path: RESULTS_READ })).toBeUndefined();
    });
  });
});
