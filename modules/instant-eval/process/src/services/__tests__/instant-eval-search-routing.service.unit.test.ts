/**
 * Whether a project's judged queries and runs send the search route: the queries-only flag, and
 * the routed flags where the leaf says the questions route (ADR-190 decisions 13, 14 and 18).
 * @see specs/lwql/eval-functions.feature
 */
import {
  estimateInstantEvalRequestTokens,
  type InstantEvalJudgeApi,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import { InstantEvalSearchRoutingService } from "../instant-eval-search-routing.service.ts";

const SEARCH_FLAG = "release_instant_evals_search_router";
const ROUTED_FLAG = "release_instant_evals_routed";
const EVERY_CALL_FLAG = "release_instant_evals_routed_every_call";
const CLASSIFIER_ONLY_FLAG = "instant_evals_hosted_classifier_only";
const YES_NO: InstantEvalQuestion = { id: "q", kind: "boolean", instructions: "is it rude" };
const SCORE: InstantEvalQuestion = {
  id: "s",
  kind: "score",
  instructions: "how rude",
  range: { min: 1, max: 5 },
};

function routingWith({
  on = [],
  organizationId = "org-1" as string | null,
  isLeafRouted = true,
  isOnlyAnswer = false,
  isOwnModel = false,
  failing,
}: {
  on?: readonly string[];
  organizationId?: string | null;
  isLeafRouted?: boolean;
  /** The leaf holds no hosted classifier, so every call it can route is routed. */
  isOnlyAnswer?: boolean;
  isOwnModel?: boolean;
  /** The one read that throws. */
  failing?: "organization" | "own model";
}) {
  const isEnabled = vi.fn(async (key: string) => on.includes(key));
  const routedSearchCall = vi.fn<InstantEvalJudgeApi["routedSearchCall"]>(
    async ({ questions, coverage }) => {
      const isCovered =
        isOnlyAnswer ||
        coverage === "every_call" ||
        questions.every((question) => question.kind === "boolean");
      if (!isLeafRouted || !isCovered) return { outcome: "unrouted" };
      return {
        outcome: "routed",
        ceilingNanoUsd: 1_000,
        ...(isOnlyAnswer ? { isOnlyAnswer } : {}),
      };
    },
  );
  const routing = InstantEvalSearchRoutingService.create({
    flags: { isEnabled },
    projects: {
      findOrganizationId: async () => {
        if (failing === "organization") throw new Error("project store down");
        return organizationId ?? undefined;
      },
    },
    judges: { routedSearchCall },
    ownModels: {
      isOwnDecisionModel: async () => {
        if (failing === "own model") throw new Error("model settings down");
        return isOwnModel;
      },
    },
  });
  return { routing, isEnabled, routedSearchCall };
}

const ask = { projectId: "project-1", questions: [YES_NO] };

describe("InstantEvalSearchRoutingService", () => {
  /** @scenario "With the search router flag on a judged query is routed under its cost ceiling" */
  it("reads its own flag for the project within its organization", async () => {
    const { routing, isEnabled } = routingWith({ on: [SEARCH_FLAG] });

    expect(await routing.isQueryRouted(ask)).toBe(true);
    expect(isEnabled).toHaveBeenCalledWith(SEARCH_FLAG, {
      kind: "project",
      projectId: "project-1",
      organizationId: "org-1",
    });
  });

  /** @scenario "A run and an evaluator of the organization are priced unrouted" */
  it("routes no query or run of an organization kept on the hosted classifier", async () => {
    const { routing } = routingWith({
      on: [SEARCH_FLAG, ROUTED_FLAG, EVERY_CALL_FLAG, CLASSIFIER_ONLY_FLAG],
    });

    expect(await routing.isQueryRouted(ask)).toBe(false);
    expect(await routing.isRunRouted(ask)).toBe(false);
  });

  /** @scenario "With the search router flag off a judged query sends no route" */
  it("is off where both flags are off", async () => {
    const { routing } = routingWith({});

    expect(await routing.isQueryRouted(ask)).toBe(false);
  });

  /** @scenario "With the search router flag off a judged query sends no route" */
  it("is off for a project in no organization, without reading a flag", async () => {
    const { routing, isEnabled } = routingWith({ on: [SEARCH_FLAG], organizationId: null });

    expect(await routing.isQueryRouted(ask)).toBe(false);
    expect(await routing.isRunRouted(ask)).toBe(false);
    expect(isEnabled).not.toHaveBeenCalled();
  });

  /** @scenario "Either flag routes a judged query; the routed flag alone routes yes or no only" */
  it("routes a query on the old flag whatever its questions, as before", async () => {
    const { routing, routedSearchCall } = routingWith({ on: [SEARCH_FLAG] });

    expect(await routing.isQueryRouted({ ...ask, questions: [YES_NO, SCORE] })).toBe(true);
    expect(routedSearchCall).not.toHaveBeenCalled();
  });

  /** @scenario "Either flag routes a judged query; the routed flag alone routes yes or no only" */
  it("routes a query on the routed flag only where the leaf says its questions route", async () => {
    const { routing } = routingWith({ on: [ROUTED_FLAG] });

    expect(await routing.isQueryRouted(ask)).toBe(true);
    expect(await routing.isQueryRouted({ ...ask, questions: [SCORE] })).toBe(false);
    expect(await routing.isQueryRouted({ ...ask, questions: [YES_NO, SCORE] })).toBe(false);
  });

  /** @scenario "The every-call flag routes a judged query or a run whatever its questions" */
  it("routes a score query and a score run on the every-call flag alone", async () => {
    const { routing } = routingWith({ on: [EVERY_CALL_FLAG] });
    const score = { ...ask, questions: [YES_NO, SCORE] };

    expect(await routing.isQueryRouted(score)).toBe(true);
    expect(await routing.isRunRouted(score)).toBe(true);
  });

  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it("reads a query's bounds for every kind, and gives none where the leaf cannot say", async () => {
    const { routing, routedSearchCall } = routingWith({});
    const request = {
      projectId: "project-1",
      requests: [{ text: "hello", questions: [SCORE] }],
    };

    expect(await routing.getQueryBounds(request)).toEqual({
      outcome: "bounded",
      oneRequestNanoUsd: 1_000,
    });
    routedSearchCall.mockResolvedValueOnce({ outcome: "unrouted" });
    expect(await routing.getQueryBounds(request)).toEqual({ outcome: "unbounded" });
    routedSearchCall.mockRejectedValueOnce(new Error("leaf down"));
    expect(await routing.getQueryBounds(request)).toEqual({ outcome: "unbounded" });
  });

  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it("takes the dearest request, not the one with the longest text", async () => {
    const { routing, routedSearchCall } = routingWith({});
    routedSearchCall.mockImplementation(async ({ questions }) => ({
      outcome: "routed",
      ceilingNanoUsd: questions.length * 1_000,
    }));

    const bounds = await routing.getQueryBounds({
      projectId: "project-1",
      requests: [
        { text: "short", questions: Array.from({ length: 5 }, () => YES_NO) },
        { text: "long ".repeat(500), questions: [YES_NO] },
      ],
    });

    expect(bounds).toMatchObject({ outcome: "bounded", oneRequestNanoUsd: 5_000 });
  });

  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it("adds up what an LLM asked first reads, and the classifier's cut of the rest", async () => {
    const { routing, routedSearchCall } = routingWith({});
    routedSearchCall.mockImplementation(async ({ questions }) => ({
      outcome: "routed",
      ceilingNanoUsd: 1_000,
      ...(questions[0]?.kind === "score" ? { judgedTokens: 90_000 } : {}),
    }));

    const bounds = await routing.getQueryBounds({
      projectId: "project-1",
      requests: [
        { text: "long", questions: [SCORE] },
        { text: "short", questions: [YES_NO] },
      ],
    });

    expect(bounds).toMatchObject({
      judgedTokens:
        90_000 + estimateInstantEvalRequestTokens({ text: "short", questions: [YES_NO] }),
    });
  });

  /** @scenario "A judged query or run is routed where no hosted classifier can answer" */
  it("routes with every flag off where the leaf holds no hosted classifier", async () => {
    const { routing } = routingWith({ isOnlyAnswer: true });
    const own = routingWith({ isOnlyAnswer: true, isOwnModel: true });
    const score = { ...ask, questions: [SCORE] };

    expect(await routing.isQueryRouted(score)).toBe(true);
    expect(await routing.isRunRouted(score)).toBe(true);
    expect(await own.routing.isRunRouted(score)).toBe(false);
  });

  /** @scenario "A judged query or run is routed where no hosted classifier can answer" */
  it("routes it when no flag can be read either, so it is still priced and bounded", async () => {
    const { routing, isEnabled } = routingWith({ isOnlyAnswer: true });
    isEnabled.mockRejectedValue(new Error("flag store down"));

    expect(await routing.isQueryRouted(ask)).toBe(true);
    expect(await routing.isRunRouted(ask)).toBe(true);
  });

  /** @scenario "A failed read keeps a run bounded where no hosted classifier can answer" */
  it.each(["organization", "own model"] as const)(
    "keeps a run bounded when the %s cannot be read and no hosted classifier is there",
    async (failing) => {
      const { routing } = routingWith({ isOnlyAnswer: true, failing });
      const hosted = routingWith({ on: [ROUTED_FLAG], failing });

      expect(await routing.isRunRouted(ask)).toBe(true);
      expect(await routing.isQueryRouted(ask)).toBe(true);
      expect(await hosted.routing.isRunRouted(ask)).toBe(false);
    },
  );

  /** @scenario "A routed query or run needs a search table, or it keeps today's call" */
  it("leaves a query on the routed flag unrouted when the leaf says there is no search table", async () => {
    const { routing } = routingWith({ on: [ROUTED_FLAG], isLeafRouted: false });

    expect(await routing.isQueryRouted(ask)).toBe(false);
  });

  /** @scenario "Runs route with the routed flag, never with the queries-only flag" */
  it("routes a run on the routed flag alone", async () => {
    expect(await routingWith({ on: [ROUTED_FLAG] }).routing.isRunRouted(ask)).toBe(true);
    expect(await routingWith({ on: [SEARCH_FLAG] }).routing.isRunRouted(ask)).toBe(false);
    expect(await routingWith({}).routing.isRunRouted(ask)).toBe(false);
  });

  /** @scenario "A run is never routed on an own decision model or a non-yes/no column" */
  it("leaves a run unrouted on an own model, a non-yes/no column or no search table", async () => {
    expect(
      await routingWith({ on: [ROUTED_FLAG], isOwnModel: true }).routing.isRunRouted(ask),
    ).toBe(false);
    expect(
      await routingWith({ on: [ROUTED_FLAG] }).routing.isRunRouted({ ...ask, questions: [SCORE] }),
    ).toBe(false);
    expect(
      await routingWith({ on: [ROUTED_FLAG], isLeafRouted: false }).routing.isRunRouted(ask),
    ).toBe(false);
  });

  /** @scenario "A flag or leaf read that fails leaves the run unrouted" */
  it("reads a flag or leaf that throws as unrouted", async () => {
    const throwing = InstantEvalSearchRoutingService.create({
      flags: {
        isEnabled: async () => {
          throw new Error("flag store down");
        },
      },
      projects: { findOrganizationId: async () => "org-1" },
      judges: { routedSearchCall: async () => ({ outcome: "unrouted" }) },
      ownModels: { isOwnDecisionModel: async () => false },
    });

    expect(await throwing.isRunRouted(ask)).toBe(false);
  });
});
