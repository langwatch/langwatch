/**
 * A completion over scripted channels: a fitting schema filled from one judge call, a refused one
 * written by one LLM call with the schema as its forced tool, and one priced fact. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-completion.feature
 */
import { InstantEvalJudgeStoppedError } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  completion,
  completionHarness as harness,
  completionRouteTable,
  POLITE_WITH_PROBABILITY,
  REASONING,
  written,
} from "../../__tests__/support/instant-eval-judge-completion.test-fakes.ts";

describe("a completion in the caller's JSON schema", () => {
  /** @scenario "A schema that fits is answered by one judge call and filled from its verdict" */
  it("fills a fitting schema from one sure decision", async () => {
    const { service, hostedDecisions, llmJudge, recorded } = harness({ probability: 0.995 });

    const answer = await service.complete(completion());

    expect(answer).toMatchObject({ outcome: "completed", route: "decision" });
    expect(answer.outcome === "completed" && JSON.parse(answer.json)).toEqual({ passed: true });
    expect(hostedDecisions.requests).toHaveLength(1);
    expect(llmJudge.calls).toHaveLength(0);
    expect(recorded).toHaveLength(1);
  });

  /** @scenario "A fitted call the judge skipped without charging is not answered, and charges nothing" */
  it("answers skipped with the judge's reason when the decision backend fails", async () => {
    const { service, recorded } = harness({
      decisionFails: true,
      table: completionRouteTable({ withLlm: false }),
    });

    const answer = await service.complete(completion());

    expect(answer).toMatchObject({ outcome: "skipped" });
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "A fitted call the router escalated to an LLM says so" */
  it("says llm when the router escalated an unsure decision", async () => {
    const { service, llmJudge } = harness({ probability: 0.6, llmVerdict: false });

    const answer = await service.complete(completion());

    expect(answer).toMatchObject({ outcome: "completed", route: "llm" });
    expect(answer.outcome === "completed" && JSON.parse(answer.json)).toEqual({ passed: false });
    expect(llmJudge.requests).toHaveLength(1);
  });

  /** @scenario "A schema that does not fit is written by one LLM call with the schema as its forced tool" */
  it.each(["evals", "judge"] as const)(
    "writes a reasoning schema on %s with one forced tool call",
    async (job) => {
      const { service, llmJudge, hostedDecisions } = harness();

      const answer = await service.complete(
        completion({ job, schema: { name: "verdict", schema: REASONING } }),
      );

      expect(answer).toMatchObject({ outcome: "completed", route: "llm" });
      expect(answer.outcome === "completed" && JSON.parse(answer.json)).toEqual({
        verdict: "fail",
        reasoning: "The policy says 30 days.",
      });
      expect(llmJudge.calls).toHaveLength(1);
      const [sent] = llmJudge.calls;
      expect(sent?.tools).toHaveLength(1);
      expect(sent?.tools[0]?.parameters).toEqual(REASONING);
      expect(sent?.forcedTool).toBe(sent?.tools[0]?.name);
      expect(sent?.system).toContain("Was the agent polite?");
      expect(sent?.user).toContain("assistant: you are welcome");
      expect(hostedDecisions.requests).toHaveLength(0);
    },
  );

  /** @scenario "The LLM that writes the schema is one the model's own llm_judge route reaches" */
  it("sends the forced call to the llm_judge route's LLM, not the scenario decision backend", async () => {
    const { service, llmJudge } = harness();

    await service.complete(completion({ schema: { name: "verdict", schema: REASONING } }));

    expect(llmJudge.calls.map((call) => call.model)).toEqual(["llm-model-a"]);
  });

  /** @scenario "With no LLM on the route a schema that does not fit is refused, and nothing is charged" */
  it("refuses as llm_unavailable when the llm_judge route reaches no LLM", async () => {
    const { service, llmJudge, recorded } = harness({
      table: completionRouteTable({ withLlm: false }),
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "refused", code: "llm_unavailable" });
    expect(llmJudge.calls).toHaveLength(0);
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "An LLM that fails before billing anything is refused as unavailable, and nothing is charged" */
  it("refuses as llm_unavailable when every writer fails before it bills", async () => {
    const { service, recorded } = harness({
      toolCall: () => {
        throw new Error("upstream down");
      },
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "refused", code: "llm_unavailable" });
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "A caller's regex pattern is sent to the model but never run on our servers" */
  it("completes at once when the answer would make the caller's pattern backtrack", async () => {
    const schema = {
      type: "object",
      properties: { code: { type: "string", pattern: "^(a|aa)+$" } },
      required: ["code"],
    };
    const code = `${"a".repeat(40)}!`;
    const { service, llmJudge } = harness({ toolCall: () => written({ code }) });

    const started = performance.now();
    const answer = await service.complete(completion({ schema: { name: "verdict", schema } }));

    expect(performance.now() - started).toBeLessThan(1_000);
    expect(answer).toMatchObject({ outcome: "completed", route: "llm" });
    expect(llmJudge.calls[0]?.tools[0]?.parameters).toEqual(schema);
  });

  /** @scenario "The LLM that writes the schema is one the model's own llm_judge route reaches" */
  it("writes on an LLM the route reaches only as the decision backend's fallback", async () => {
    const { service, llmJudge } = harness({
      table: completionRouteTable({ llmOnlyAsFallback: true }),
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "completed", route: "llm" });
    expect(llmJudge.calls).toHaveLength(1);
  });

  /** @scenario "A completion stopped after a paid LLM attempt still records what it was charged" */
  it("records the paid first writer when the fallback is stopped", async () => {
    const stop = new AbortController();
    let sends = 0;
    const { service, recorded } = harness({
      table: completionRouteTable({ llmFallsBack: true }),
      toolCall: () => {
        sends += 1;
        if (sends === 1) {
          return {
            outcome: "skipped",
            reason: "classifier_failed",
            inputTokens: 700,
            outputTokens: 0,
          };
        }
        stop.abort();
        throw new Error("stopped");
      },
    });

    const stopped = await service
      .complete(completion({ schema: { name: "verdict", schema: REASONING }, signal: stop.signal }))
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(sends).toBe(2);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.inputTokens).toBe(700);
    expect(stopped).toBeInstanceOf(InstantEvalJudgeStoppedError);
    const paid = stopped as InstantEvalJudgeStoppedError;
    expect(paid.inputTokens).toBe(700);
    expect(paid.priceUsd).toBe((recorded[0]?.priceNanoUsd ?? 0) / 1e9);
    expect(paid.priceUsd).toBeGreaterThan(0);
  });

  /** @scenario "A schema no LLM can take is refused before anything is sent" */
  it("refuses patternProperties nested under a draft-07 dependency named properties", async () => {
    const { service, llmJudge } = harness();
    const schema = {
      type: "object",
      dependencies: { properties: { patternProperties: { "^x-": { type: "string" } } } },
    };

    const answer = await service.complete(completion({ schema: { name: "verdict", schema } }));

    expect(answer).toMatchObject({ outcome: "refused", code: "schema_unusable" });
    expect(llmJudge.calls).toHaveLength(0);
  });

  /** @scenario "A schema that does not fit is written by one LLM call with the schema as its forced tool" */
  it.each([
    ["an object root written as a one-type list", { ...REASONING, type: ["object"] }],
    [
      "a literal value that happens to hold the word patternProperties",
      {
        ...REASONING,
        properties: {
          ...(REASONING as { properties: Record<string, unknown> }).properties,
          tag: { const: { patternProperties: "literal" } },
        },
      },
    ],
  ])("writes %s on an LLM", async (_name, schema) => {
    const { service, llmJudge } = harness();

    const answer = await service.complete(completion({ schema: { name: "verdict", schema } }));

    expect(answer).toMatchObject({ outcome: "completed", route: "llm" });
    expect(llmJudge.calls).toHaveLength(1);
  });

  /** @scenario "A fitted Instant call honours the project's routed Instant flag" */
  it.each([
    ["flag on and routable: sends the search route", true, true, { job: "search" }],
    ["flag on, not routable: sends no route", true, false, undefined],
    ["flag off: sends no route and asks nothing", false, true, undefined],
  ] as const)("%s", async (_name, isInstantRouted, isSearchRoutable, route) => {
    const { service, judge, searchCalls } = harness({ isSearchRoutable });
    const judged = vi.spyOn(judge, "judge");

    const answer = await service.complete(
      completion({ job: "instant", spendModel: "langwatch/instant-preview", isInstantRouted }),
    );

    expect(answer).toMatchObject({ outcome: "completed" });
    expect(judged.mock.calls[0]?.[0].route).toEqual(route);
    expect(searchCalls).toHaveLength(isInstantRouted ? 1 : 0);
    expect(searchCalls[0]?.text ?? "").toBe(isInstantRouted ? completion().transcript : "");
  });

  /** @scenario "A fitted Instant call honours the project's routed Instant flag" */
  it("asks about every call when the every-call flag is on, whatever the routed flag says", async () => {
    const { service, judge, searchCalls } = harness({ isSearchRoutable: true });
    const judged = vi.spyOn(judge, "judge");

    await service.complete(
      completion({
        job: "instant",
        spendModel: "langwatch/instant-preview",
        isInstantRouted: false,
        isEveryCallRouted: true,
      }),
    );

    expect(searchCalls[0]).toMatchObject({ coverage: "every_call" });
    expect(judged.mock.calls[0]?.[0].route).toEqual({ job: "search" });
  });

  /** @scenario "A schema that does not fit is written by one LLM call with the schema as its forced tool" */
  it.each([
    ["a one-type-list root", { ...REASONING, type: ["object"] }],
    ["a root with no type", { properties: (REASONING as { properties: unknown }).properties }],
  ])("sends %s to the LLM with the plain object type", async (_name, schema) => {
    const { service, llmJudge } = harness();

    await service.complete(completion({ schema: { name: "verdict", schema } }));

    expect(llmJudge.calls[0]?.tools[0]?.parameters).toEqual({ ...schema, type: "object" });
  });

  /** @scenario "A paid completion writes one spend row at the answer's price" */
  it.each([
    ["a decision", POLITE_WITH_PROBABILITY, "decision"],
    ["an LLM", REASONING, "llm"],
  ] as const)(
    "records one model-call row at the answer's price for %s",
    async (_n, schema, route) => {
      const { service, recorded } = harness();

      const answer = await service.complete(completion({ schema: { name: "verdict", schema } }));

      expect(answer).toMatchObject({ outcome: "completed", route });
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        model: "langwatch/evals-preview",
        billedAs: "model_call",
      });
      expect(answer.outcome === "completed" && answer.priceUsd).toBe(
        (recorded[0]?.priceNanoUsd ?? 0) / 1e9,
      );
    },
  );

  /** @scenario "A licence call is recorded as hosted Instant Evals spend on the contract" */
  it.each([
    ["a decision", POLITE_WITH_PROBABILITY, "decision"],
    ["an LLM", REASONING, "llm"],
  ] as const)("names the calling key on the priced fact for %s", async (_n, schema, route) => {
    const { service, recorded } = harness();

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema }, virtualKeyId: "vk-connect-licence-1" }),
    );

    expect(answer).toMatchObject({ outcome: "completed", route });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ virtualKeyId: "vk-connect-licence-1" });
  });

  /** @scenario "A writer that answers no tool falls back to the next, and both are charged in one row" */
  it("records one row with both writers' tokens and price when the fallback writer answers", async () => {
    let sends = 0;
    const { service, recorded, llmJudge } = harness({
      table: completionRouteTable({ llmFallsBack: true }),
      toolCall: () => {
        sends += 1;
        if (sends === 1) {
          return {
            outcome: "skipped",
            reason: "classifier_failed",
            inputTokens: 700,
            outputTokens: 10,
          };
        }
        return written({ verdict: "fail", reasoning: "The policy says 30 days." });
      },
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(llmJudge.calls.map((call) => call.model)).toEqual(["llm-model-a", "llm-model-b"]);
    expect(answer).toMatchObject({ outcome: "completed", route: "llm", inputTokens: 2_700 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ inputTokens: 2_700, outputTokens: 90 });
    expect(recorded[0]?.priceNanoUsd).toBeGreaterThan(0);
    expect(answer.outcome === "completed" && answer.priceUsd).toBe(
      (recorded[0]?.priceNanoUsd ?? 0) / 1e9,
    );
  });

  /** @scenario "Instant has no LLM leg" */
  it("refuses a schema that does not fit on Instant as schema_needs_llm, asking nothing", async () => {
    const { service, llmJudge, hostedDecisions, classifierRequests, recorded } = harness();

    const answer = await service.complete(
      completion({
        job: "instant",
        spendModel: "langwatch/instant-preview",
        schema: { name: "verdict", schema: REASONING },
      }),
    );

    expect(answer).toMatchObject({ outcome: "refused", code: "schema_needs_llm" });
    expect(llmJudge.calls).toHaveLength(0);
    expect(hostedDecisions.requests).toHaveLength(0);
    expect(classifierRequests).toHaveLength(0);
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "An LLM answer outside the caller's schema is incomplete and still charged" */
  it("answers incomplete with its price when the tool input breaks the schema", async () => {
    const { service, recorded } = harness({
      toolCall: () => written({ verdict: 3, reasoning: "x" }),
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "incomplete", reason: "answer_not_in_schema" });
    expect(answer.outcome === "incomplete" && answer.priceUsd).toBeGreaterThan(0);
    expect(recorded).toHaveLength(1);
  });

  /** @scenario "A decision that gave nothing writable is incomplete and never retried on an LLM" */
  it("answers incomplete when an escalated verdict would be written as a probability", async () => {
    const { service, llmJudge, recorded } = harness({ probability: 0.6 });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: POLITE_WITH_PROBABILITY } }),
    );

    expect(answer).toMatchObject({ outcome: "incomplete", reason: "decision_unwritable" });
    expect(answer.outcome === "incomplete" && answer.priceUsd).toBeGreaterThan(0);
    expect(llmJudge.calls).toHaveLength(0);
    expect(recorded).toHaveLength(1);
  });

  /** @scenario "A completion the model refused to judge says so" */
  it("answers a fitted schema incomplete as refused, with its price", async () => {
    const { service, recorded } = harness({
      decisionRefuses: true,
      table: completionRouteTable({ withLlm: false }),
    });

    const answer = await service.complete(completion());

    expect(answer).toMatchObject({ outcome: "incomplete", reason: "model_refused" });
    expect(answer.outcome === "incomplete" && answer.priceUsd).toBeGreaterThan(0);
    expect(recorded).toHaveLength(1);
  });

  const refusedCall = {
    outcome: "skipped",
    reason: "classifier_refused",
    inputTokens: 700,
    outputTokens: 10,
  } as const;

  /** @scenario "A completion the model refused to judge says so" */
  it("answers a written schema incomplete as refused when its writer refuses", async () => {
    const { service, recorded } = harness({ toolCall: () => refusedCall });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "incomplete", reason: "model_refused" });
    expect(recorded).toHaveLength(1);
  });

  /** @scenario "A refusal that used no tokens is skipped as refused, never as unavailable" */
  it("skips a written schema as refused when its writer refuses and bills no tokens", async () => {
    const { service, recorded } = harness({
      toolCall: () => ({ ...refusedCall, inputTokens: 0, outputTokens: 0 }),
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toEqual({ outcome: "skipped", reason: "classifier_refused" });
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "A completion the model refused to judge says so" */
  it("completes when the next writer answers the text the first refused", async () => {
    let sends = 0;
    const { service, llmJudge } = harness({
      table: completionRouteTable({ llmFallsBack: true }),
      toolCall: () =>
        sends++ === 0
          ? refusedCall
          : written({ verdict: "fail", reasoning: "The policy says 30 days." }),
    });

    const answer = await service.complete(
      completion({ schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({ outcome: "completed", route: "llm" });
    expect(llmJudge.calls.map((call) => call.model)).toEqual(["llm-model-a", "llm-model-b"]);
  });

  /** @scenario "One LLM-written completion is one spend row under the public model, billed as a model call" */
  it("records one priced fact per paid send under the public id, one retry key or not", async () => {
    const { service, recorded } = harness();
    const call = completion({
      job: "judge",
      spendModel: "langwatch/judge-preview",
      schema: { name: "verdict", schema: REASONING },
      requestKey: "retry-key",
    });

    await service.complete(call);
    await service.complete(call);

    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ model: "langwatch/judge-preview", billedAs: "model_call" });
    expect(recorded[0]?.requestId).not.toBe(recorded[1]?.requestId);
  });

  /** @scenario "A capped organization's LLM completion holds its worst case before it sends" */
  it("sends nothing and refuses as exhausted when the free budget cannot hold the call", async () => {
    const { service, llmJudge, seed } = harness({
      usageBilled: false,
      spentNanoUsd: 999_999_999n,
    });
    await seed();

    const answer = await service.complete(
      completion({ billedAs: undefined, schema: { name: "verdict", schema: REASONING } }),
    );

    expect(answer).toMatchObject({
      outcome: "refused",
      code: "instant_eval_free_budget_exhausted",
    });
    expect(llmJudge.calls).toHaveLength(0);
  });

  /** @scenario "A schema nested deeper than the size limits allow is refused, not a crash" */
  it("refuses a schema 10,000 levels deep as schema_unusable, sending nothing", async () => {
    const { service, llmJudge, recorded } = harness();
    let schema: Record<string, unknown> = { type: "string" };
    for (let level = 1; level < 10_000; level++) {
      schema = { type: "object", properties: { a: schema } };
    }

    const answer = await service.complete(completion({ schema: { name: "verdict", schema } }));

    expect(answer).toMatchObject({ outcome: "refused", code: "schema_unusable" });
    expect(llmJudge.calls).toHaveLength(0);
    expect(recorded).toHaveLength(0);
  });

  /** @scenario "A schema no LLM can take is refused before anything is sent" */
  it.each([
    ["a string root", { type: "string" }],
    [
      "a schema that refers to itself",
      { type: "object", properties: { children: { type: "array", items: { $ref: "#" } } } },
    ],
    ["a required list that is text", { type: "object", required: "verdict" }],
    [
      "patternProperties",
      { type: "object", properties: {}, patternProperties: { "^(a|aa)+$": { type: "string" } } },
    ],
  ])("refuses %s as schema_unusable, sending nothing", async (_name, schema) => {
    const { service, llmJudge, recorded } = harness();

    const answer = await service.complete(completion({ schema: { name: "verdict", schema } }));

    expect(answer).toMatchObject({ outcome: "refused", code: "schema_unusable" });
    expect(llmJudge.calls).toHaveLength(0);
    expect(recorded).toHaveLength(0);
  });
});
