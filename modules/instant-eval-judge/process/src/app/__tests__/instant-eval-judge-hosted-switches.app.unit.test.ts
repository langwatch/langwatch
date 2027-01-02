/**
 * An organization kept on the hosted classifier, or off every hosted model, at each door of the
 * judge: the metered call, the unmetered classify, a completion and a scenario judgement.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 * @vitest-environment node
 */
import {
  INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
  instantEvalCostUsd,
  NANO_USD_PER_USD,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  completion,
  POLITE,
  REASONING,
} from "../../__tests__/support/instant-eval-judge-completion.test-fakes.ts";
import {
  CALL,
  CLASSIFIER_ONLY,
  HOSTED_DISABLED,
  ORGANIZATION_ID,
  bootHostedSwitches,
  expectNothingSent,
  type HostedSwitchesBooted,
} from "../../__tests__/support/instant-eval-judge-hosted-switches.test-fakes.ts";
import { syntheticRouteTable } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { scenarioJudgeCall } from "../../__tests__/support/instant-eval-scenario-judge.test-fakes.ts";

const politeCompletion = { name: "polite", schema: POLITE };
const writtenCompletion = { name: "verdict", schema: REASONING };

describe("given an organization kept on the hosted classifier", () => {
  const switches = { [CLASSIFIER_ONLY]: "on" } as const;

  /** @scenario "A routed judge call is answered by the hosted classifier" */
  it("answers a routed judge call on the classifier at its flat price", async () => {
    const kept = await bootHostedSwitches({ switches });
    const unrouted = await bootHostedSwitches();

    const answer = await kept.app.judge({ ...CALL, route: { job: "llm_judge" } });
    const flat = await unrouted.app.judge(CALL);

    expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
    expect(answer.outcome === "judged" && answer.priceUsd).toBeGreaterThan(0);
    expect(answer.outcome === "judged" && answer.priceUsd).toBe(
      flat.outcome === "judged" && flat.priceUsd,
    );
  });

  it("answers a yes or no completion on LangWatch Evals from the classifier", async () => {
    const kept = await bootHostedSwitches({ switches });

    const answer = await kept.app.complete(completion({ job: "evals", schema: politeCompletion }));

    expect(answer).toMatchObject({ outcome: "completed", route: "decision" });
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
  });

  /** @scenario "A routed run or judged query is answered by the hosted classifier" */
  it("answers a routed classify on the classifier", async () => {
    const kept = await bootHostedSwitches({ switches });

    const judgement = await kept.app.classify({ ...CALL, route: { job: "llm_judge" } });

    expect(judgement.verdicts).toHaveLength(1);
    expect(judgement.routing).toBeUndefined();
    expect(judgement.isRouteDropped).toBe(true);
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
  });

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it("holds the classifier's send on the ceiling a routed classify came with", async () => {
    const kept = await bootHostedSwitches({ switches });
    const hold = vi.fn(async (_nanoUsd: number) => true);
    const settle = vi.fn();
    const costCeiling = { hold, settle };

    await kept.app.classify({ ...CALL, route: SEARCH_ROUTE, costCeiling });

    const heldNanoUsd = hold.mock.calls[0]?.[0] ?? 0;
    expect(hold).toHaveBeenCalledTimes(1);
    expect(heldNanoUsd).toBeGreaterThan(0);
    // 1,000 input tokens at the published rate, before the markup.
    const costNanoUsd = Math.ceil(instantEvalCostUsd({ inputTokens: 1_000 }) * NANO_USD_PER_USD);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ heldNanoUsd, costNanoUsd });
  });

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it("sends nothing where the ceiling has no room for the classifier", async () => {
    const kept = await bootHostedSwitches({ switches });
    const costCeiling = { hold: async () => false, settle: vi.fn() };

    const judgement = await kept.app.classify({ ...CALL, route: SEARCH_ROUTE, costCeiling });

    expect(judgement.skippedReason).toBe("query_cost_ceiling");
    expectNothingSent(kept);
  });

  it("holds nothing where the caller sent no route and holds the send itself", async () => {
    const kept = await bootHostedSwitches({ switches });
    const hold = vi.fn(async () => true);

    const judgement = await kept.app.classify({
      ...CALL,
      costCeiling: { hold, settle: vi.fn() },
    });

    expect(judgement).not.toHaveProperty("isRouteDropped");
    expect(hold).not.toHaveBeenCalled();
    expect(kept.classified).toHaveBeenCalledTimes(1);
  });

  /** @scenario "What only an LLM answers is refused" */
  it.each([
    {
      name: "LangWatch Judge on a yes or no schema",
      ask: ({ app }: HostedSwitchesBooted) =>
        app.complete(completion({ job: "judge", schema: politeCompletion })),
    },
    {
      name: "a schema an LLM must write",
      ask: ({ app }: HostedSwitchesBooted) =>
        app.complete(completion({ job: "evals", schema: writtenCompletion })),
    },
    {
      name: "a scenario verdict",
      ask: ({ app }: HostedSwitchesBooted) => app.judgeScenario(scenarioJudgeCall()),
    },
    {
      name: "a scenario turn decision",
      ask: ({ app }: HostedSwitchesBooted) =>
        app.judgeScenario(scenarioJudgeCall({ phase: "decision" })),
    },
  ])("refuses $name", async ({ ask }) => {
    const kept = await bootHostedSwitches({ switches });

    expect(await ask(kept)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_classifier_only",
    });
    expectNothingSent(kept);
  });

  /** @scenario "An LLM judge on LangWatch Judge (preview) never runs on another model" */
  it("refuses a judge call on LangWatch Judge instead of asking the classifier", async () => {
    const kept = await bootHostedSwitches({ switches });

    expect(await kept.app.judge({ ...CALL, route: { job: "scenario_judge" } })).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_classifier_only",
    });
    expectNothingSent(kept);
  });

  /** @scenario "Without a hosted classifier in the route table every call is refused" */
  it("refuses every call where the route table names no hosted classifier", async () => {
    const table = syntheticRouteTable({
      backends: { "decision-b": { kind: "decisions", model: "decision-model-b" } },
    });
    const kept = await bootHostedSwitches({ switches, table });

    expect(await kept.app.judge(CALL)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_classifier_only",
    });
    expect(await kept.app.classify({ ...CALL, route: SEARCH_ROUTE })).toMatchObject({
      verdicts: [],
      skippedReason: "classifier_not_configured",
    });
    expectNothingSent(kept);
  });
});

describe("given a license key that names its organization and no project", () => {
  const call = { ...CALL, projectId: "vk-managed", organizationId: ORGANIZATION_ID };

  /** @scenario "A call through a license key that names no project is still judged" */
  it("classifies on the key's own rate share", async () => {
    const { app, classified } = await bootHostedSwitches();

    expect((await app.classify(call)).verdicts).toHaveLength(1);
    expect(classified.mock.calls[0]?.[0]).toMatchObject({ projectId: "vk-managed" });
  });

  /** @scenario "A call through a license key that names no project obeys the switches" */
  it("reads the organization's switches", async () => {
    const off = await bootHostedSwitches({ switches: { [HOSTED_DISABLED]: "on" } });
    const kept = await bootHostedSwitches({ switches: { [CLASSIFIER_ONLY]: "on" } });

    expect(await off.app.classify(call)).toMatchObject({
      verdicts: [],
      skippedReason: "classifier_not_configured",
    });
    expectNothingSent(off);
    await kept.app.classify({ ...call, route: { job: "llm_judge" } });
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
  });
});

describe("given an organization with LangWatch's hosted models switched off", () => {
  const switches = { [HOSTED_DISABLED]: "on" } as const;

  /** @scenario "Every hosted judge call is refused by name" */
  it.each([
    { name: "a judge call", ask: ({ app }: HostedSwitchesBooted) => app.judge(CALL) },
    {
      name: "a routed judge call",
      ask: ({ app }: HostedSwitchesBooted) => app.judge({ ...CALL, route: { job: "llm_judge" } }),
    },
    {
      name: "a paid model call",
      ask: ({ app }: HostedSwitchesBooted) => app.judge({ ...CALL, billedAs: "model_call" }),
    },
    {
      name: "a completion",
      ask: ({ app }: HostedSwitchesBooted) =>
        app.complete(completion({ job: "evals", schema: writtenCompletion })),
    },
    {
      name: "a scenario judgement",
      ask: ({ app }: HostedSwitchesBooted) => app.judgeScenario(scenarioJudgeCall()),
    },
  ])("refuses $name", async ({ ask }) => {
    const off = await bootHostedSwitches({ switches });

    expect(await ask(off)).toEqual({
      outcome: "refused",
      code: "instant_eval_hosted_disabled",
      message: INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
    });
    expectNothingSent(off);
  });

  it("skips a run's classify as not configured", async () => {
    const off = await bootHostedSwitches({ switches });

    expect((await off.app.classify(CALL)).skippedReason).toBe("classifier_not_configured");
    expectNothingSent(off);
  });

  /** @scenario "Off wins over classifier only" */
  it("refuses as switched off when both switches are on", async () => {
    const off = await bootHostedSwitches({ switches: { ...switches, [CLASSIFIER_ONLY]: "on" } });

    expect(await off.app.judge(CALL)).toMatchObject({ code: "instant_eval_hosted_disabled" });
  });

  /** @scenario "An own decision model still answers" */
  it("answers on the organization's own decision model and reads no switch", async () => {
    const off = await bootHostedSwitches({ switches });
    const decisionModel = {
      model: "acme/decisions",
      wire: "jev",
      providerModel: "decisions",
      endpoint: "https://api.example.com/v1/decisions",
      authHeader: "bearer",
      apiKey: "customer-key",
    } as const;

    expect(await off.app.judge({ ...CALL, decisionModel })).toMatchObject({ outcome: "judged" });
    expect((await off.app.classify({ ...CALL, decisionModel })).verdicts).toHaveLength(1);
    expect(off.reads).not.toHaveBeenCalled();
  });
});

describe("given an organization whose switches cannot be read", () => {
  /** @scenario "A judge call is refused while a switch cannot be read" */
  it.each([CLASSIFIER_ONLY, HOSTED_DISABLED])(
    "judges nothing while %s is unreadable",
    async (flag) => {
      const unread = await bootHostedSwitches({ switches: { [flag]: "unreadable" } });

      expect(await unread.app.judge(CALL)).toMatchObject({
        outcome: "refused",
        code: "instant_eval_hosted_unreadable",
      });
      expect(await unread.app.classify(CALL)).toMatchObject({
        skippedReason: "classifier_provider_unavailable",
        isUnsent: true,
      });
      expectNothingSent(unread);
    },
  );

  /** @scenario "A judge call is refused while a switch cannot be read" */
  it.each([
    {
      name: "a completion",
      ask: ({ app }: HostedSwitchesBooted) =>
        app.complete(completion({ job: "evals", schema: politeCompletion })),
    },
    {
      name: "a scenario verdict",
      ask: ({ app }: HostedSwitchesBooted) => app.judgeScenario(scenarioJudgeCall()),
    },
    {
      name: "a scenario turn decision",
      ask: ({ app }: HostedSwitchesBooted) =>
        app.judgeScenario(scenarioJudgeCall({ phase: "decision" })),
    },
  ])("refuses $name while a switch is unreadable", async ({ ask }) => {
    const unread = await bootHostedSwitches({ switches: { [HOSTED_DISABLED]: "unreadable" } });

    expect(await ask(unread)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_unreadable",
    });
    expectNothingSent(unread);
  });

  it("judges nothing when the read throws", async () => {
    const unread = await bootHostedSwitches();
    unread.reads.mockRejectedValue(new Error("the store is down"));

    expect(await unread.app.judge(CALL)).toMatchObject({ code: "instant_eval_hosted_unreadable" });
    expectNothingSent(unread);
  });
});
