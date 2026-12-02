/**
 * The LangWatch models door: System One on the metered judge, PII on data-privacy, charged once
 * per idempotency key and only to the key's project. Specs: specs/ai-gateway/systemone-endpoint,
 * pii-endpoints and langwatch-models-api-key-door (.feature).
 */
import {
  type DataPrivacyApi,
  type PiiCallInput,
  PiiModelUnansweredError,
} from "@langwatch/data-privacy-contract";
import {
  INSTANT_EVAL_PRICING,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
  instantEvalCostUsd,
  instantEvalPriceUsd,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  LangwatchModelsDoorService,
  type LangwatchModelsOperation,
} from "../langwatch-models-door.service.ts";

type PricedFact = Readonly<{ projectId: string; requestKey: string | undefined }>;

const POLITE_AND_LANGUAGE = [
  { id: "q1", kind: "yes_no", question: "Is the reply polite?" },
  { id: "q2", kind: "category", question: "Which language?", categories: ["en", "nl"] },
];

/** What the judge charges for 600 Instant input tokens, from the judge contract's own pricing. */
const INSTANT_PRICE_600 = instantEvalPriceUsd({
  costUsd: instantEvalCostUsd({ inputTokens: 600 }),
});

function judgedInstant(): InstantEvalJudgeAnswer {
  return {
    outcome: "judged",
    judgement: {
      verdicts: [
        { questionId: "q1", probability: 0.91 },
        { questionId: "q2", label: "en", probabilities: { en: 0.8, nl: 0.2 } },
      ],
      inputTokens: 600,
      isTextTruncated: false,
    },
    priceUsd: INSTANT_PRICE_600,
  };
}

/** The metered judge: one priced fact per request key, as the judge's own spend id gives. */
function judgeDouble(
  answer: (call: InstantEvalJudgeCall) => InstantEvalJudgeAnswer = judgedInstant,
) {
  const facts: PricedFact[] = [];
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async (call) => {
    const answered = answer(call);
    const repeated = call.requestKey && facts.some((f) => f.requestKey === call.requestKey);
    if (answered.outcome === "judged" && !repeated) {
      facts.push({ projectId: call.projectId, requestKey: call.requestKey });
    }
    return answered;
  });
  return { judge, facts, api: createApiFixture<InstantEvalJudgeApi>({ judge }) };
}

/** The PII model, priced per character once per request key, as data-privacy prices it. */
function piiDouble() {
  const facts: (PricedFact & { organizationId: string })[] = [];
  const record = ({ projectId, organizationId, requestKey }: PiiCallInput) => {
    if (facts.some((f) => f.requestKey === requestKey)) return;
    facts.push({ projectId, organizationId, requestKey });
  };
  const usage = (text: string) => ({ characters: text.length, costUsd: text.length * 5e-7 });
  const detectPii = vi.fn<DataPrivacyApi["detectPii"]>(async (input) => {
    record(input);
    return { entities: [], usage: usage(input.text) };
  });
  const redactPii = vi.fn<DataPrivacyApi["redactPii"]>(async (input) => {
    record(input);
    return { text: input.text, entities: [], usage: usage(input.text) };
  });
  return {
    facts,
    detectPii,
    redactPii,
    api: createApiFixture<DataPrivacyApi>({ detectPii, redactPii }),
  };
}

function envelope({
  projectId = "project-1",
  organizationId = "org-1",
  idempotencyKey,
  payload,
}: {
  projectId?: string;
  organizationId?: string;
  idempotencyKey?: string;
  payload: unknown;
}): string {
  return JSON.stringify({
    virtual_key_id: `vk-models-${projectId}`,
    organization_id: organizationId,
    project_id: projectId,
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    payload,
  });
}

function doorOver({
  judge = judgeDouble(),
  pii = piiDouble(),
}: {
  judge?: ReturnType<typeof judgeDouble>;
  pii?: ReturnType<typeof piiDouble>;
} = {}) {
  const door = LangwatchModelsDoorService.create({ judge: judge.api, pii: pii.api });
  const call = (operation: LangwatchModelsOperation, raw: string) =>
    door.answer({ operation, raw });
  return { judge, pii, call };
}

const systemOne = (model: string, questions: unknown[] = POLITE_AND_LANGUAGE) => ({
  model,
  text: "Thanks so much for your help, have a great day!",
  questions,
});

describe("the LangWatch models door", () => {
  describe("when a System One call names Instant with two questions", () => {
    /** @scenario "A System One call on Instant returns a verdict per question" */
    it("answers one verdict per question on the classifier, routed as decision, with its cost", async () => {
      const { judge, call } = doorOver();

      const answered = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/instant-preview") }),
      );

      expect(answered?.status).toBe(200);
      expect(answered?.headers?.["x-langwatch-route"]).toBe("decision");
      expect(answered?.body).toMatchObject({
        model: "langwatch/instant-preview",
        verdicts: [
          expect.objectContaining({ probability: 0.91 }),
          expect.objectContaining({ label: "en" }),
        ],
        usage: { input_tokens: 600, cost_usd: INSTANT_PRICE_600 },
      });
      expect(judge.judge).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "project-1",
          questions: [
            expect.objectContaining({ id: "q1", kind: "boolean" }),
            expect.objectContaining({ id: "q2", kind: "category" }),
          ],
        }),
      );
      expect(judge.judge).toHaveBeenCalledWith(
        expect.not.objectContaining({ route: expect.anything() }),
      );
    });
  });

  describe("when a System One call names Evals with a score question", () => {
    /** @scenario "A System One call on Evals goes through the judge router" */
    it("asks the judge router and answers the score with its cost", async () => {
      const judge = judgeDouble(() => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "s1", score: 4 }],
          inputTokens: 900,
          outputTokens: 40,
          isTextTruncated: false,
        },
        priceUsd: 0.0012,
      }));
      const { call } = doorOver({ judge });

      const answered = await call(
        "systemone",
        envelope({
          payload: systemOne("langwatch/evals-preview", [
            { id: "s1", kind: "score", question: "How helpful is the reply?", min: 1, max: 5 },
          ]),
        }),
      );

      expect(answered?.status).toBe(200);
      expect(judge.judge).toHaveBeenCalledWith(
        expect.objectContaining({
          route: expect.objectContaining({ job: "llm_judge" }),
          questions: [
            expect.objectContaining({ id: "s1", kind: "score", range: { min: 1, max: 5 } }),
          ],
        }),
      );
      expect(answered?.body).toMatchObject({
        model: "langwatch/evals-preview",
        verdicts: [expect.objectContaining({ score: 4 })],
        usage: { input_tokens: 900, output_tokens: 40, cost_usd: 0.0012 },
      });
    });
  });

  describe("when a System One call names the old Instant id", () => {
    /** @scenario "The old Instant id is answered as Instant" */
    it("answers as langwatch/instant-preview on the classifier", async () => {
      const { judge, call } = doorOver();

      const answered = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/instant-evals") }),
      );

      expect(answered?.status).toBe(200);
      expect(answered?.body).toMatchObject({ model: "langwatch/instant-preview" });
      expect(judge.judge).toHaveBeenCalledWith(
        expect.not.objectContaining({ route: expect.anything() }),
      );
    });
  });

  describe("when a System One call on Instant is answered with 600 input tokens", () => {
    /** @scenario "A System One call is charged once as an Instant Evals judgement" */
    it("judges once on the metered judge and relays the judge's own price", async () => {
      const { judge, call } = doorOver();

      const answered = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/instant-preview") }),
      );

      expect(judge.judge).toHaveBeenCalledTimes(1);
      expect(judge.facts).toEqual([expect.objectContaining({ projectId: "project-1" })]);
      const { usdPerMillionInputTokens, markup } = INSTANT_EVAL_PRICING;
      const usage = (answered?.body as { usage?: { input_tokens: number; cost_usd: number } })
        ?.usage;
      expect(usage?.input_tokens).toBe(600);
      expect(usage?.cost_usd).toBeCloseTo(
        (600 / 1_000_000) * usdPerMillionInputTokens * markup,
        12,
      );
    });
  });

  describe("when the organization used its free Instant Evals budget", () => {
    /** @scenario "A System One call counts toward Instant Evals usage like any judgement" */
    it("refuses with instant_eval_free_budget_exhausted and charges nothing", async () => {
      const judge = judgeDouble(() => ({
        outcome: "refused",
        code: "instant_eval_free_budget_exhausted",
        message: "the free Instant Evals budget is used up",
      }));
      const { call } = doorOver({ judge });

      const answered = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/instant-preview") }),
      );

      expect(answered?.status ?? 0).toBeGreaterThanOrEqual(400);
      expect(answered?.body).toMatchObject({
        error: { code: "instant_eval_free_budget_exhausted" },
      });
      expect(judge.facts).toHaveLength(0);
    });
  });

  describe("when the same System One call arrives twice with one idempotency key", () => {
    /** @scenario "Repeating a System One call with the same idempotency key charges once" */
    it("asks the judge with one request key both times, so one priced fact is recorded", async () => {
      const { judge, call } = doorOver();
      const raw = envelope({
        idempotencyKey: "idem-1",
        payload: systemOne("langwatch/instant-preview"),
      });

      const payload = systemOne("langwatch/instant-preview");

      await call("systemone", raw);
      await call("systemone", raw);
      await call("systemone", envelope({ idempotencyKey: "idem-2", payload }));
      await call("systemone", envelope({ payload }));
      await call("systemone", envelope({ payload }));

      const [repeated, again, otherKey, keyless, keylessAgain] = judge.judge.mock.calls.map(
        ([sent]) => sent.requestKey,
      );
      expect(repeated).toMatch(/^langwatch-models:systemone:project-1:idem-1:/);
      expect(again).toBe(repeated);
      expect(otherKey).toMatch(/^langwatch-models:systemone:project-1:idem-2:/);
      expect(keyless).toMatch(/^langwatch-models:systemone:project-1:/);
      expect(keylessAgain).toMatch(/^langwatch-models:systemone:project-1:/);
      expect(new Set([repeated, otherKey, keyless, keylessAgain]).size).toBe(4);
    });
  });

  describe("when two different System One calls reuse one idempotency key", () => {
    /** @scenario "Reusing an idempotency key for a different System One call charges that call too" */
    it("asks the judge with a different request key for each, so two priced facts are recorded", async () => {
      const { judge, call } = doorOver();
      const polite = systemOne("langwatch/instant-preview");
      const rude = { ...polite, text: "Stop wasting my time." };

      await call("systemone", envelope({ idempotencyKey: "idem-1", payload: polite }));
      await call("systemone", envelope({ idempotencyKey: "idem-1", payload: rude }));

      const [first, second] = judge.judge.mock.calls.map(([sent]) => sent.requestKey);
      expect(second).not.toBe(first);
      expect(judge.facts).toHaveLength(2);
      expect(first).toMatch(/^langwatch-models:systemone:project-1:idem-1:/);
      expect(second).toMatch(/^langwatch-models:systemone:project-1:idem-1:/);
    });
  });

  describe("when a System One call on Evals asks more than 20 questions", () => {
    /** @scenario "A System One call on Evals is capped at 20 questions" */
    it("refuses with 400 and never reaches the judge router, while 20 still pass", async () => {
      const { judge, call } = doorOver();
      const questions = (count: number) =>
        Array.from({ length: count }, (_, at) => ({
          id: `q${at}`,
          kind: "yes_no",
          question: `Is point ${at} covered?`,
        }));

      const over = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/evals-preview", questions(21)) }),
      );
      const chargedBeforeWithin = judge.facts.length;
      const within = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/evals-preview", questions(20)) }),
      );

      expect(over?.status).toBe(400);
      expect(over?.body).toMatchObject({ error: { code: "invalid_request" } });
      expect(chargedBeforeWithin).toBe(0);
      expect(within?.status).toBe(200);
      expect(judge.judge).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a System One body holds no questions", () => {
    /** @scenario "A malformed System One body is refused and not charged" */
    it("refuses with 400 and never reaches the judge", async () => {
      const { judge, call } = doorOver();

      const answered = await call(
        "systemone",
        envelope({ payload: systemOne("langwatch/instant-preview", []) }),
      );
      const unbounded = await call(
        "systemone",
        envelope({
          payload: systemOne("langwatch/evals-preview", [
            { id: "s1", kind: "score", question: "How helpful is the reply?" },
          ]),
        }),
      );

      expect(answered?.status).toBe(400);
      expect(unbounded?.status).toBe(400);
      expect(judge.judge).not.toHaveBeenCalled();
    });
  });

  describe("when two projects' keys use the same idempotency key", () => {
    /** @scenario "A call is charged only to the project that owns the key" */
    it("charges the first project's call to the first project alone", async () => {
      const { judge, call } = doorOver();
      const payload = systemOne("langwatch/instant-preview");

      await call("systemone", envelope({ idempotencyKey: "idem-1", payload }));
      await call(
        "systemone",
        envelope({
          projectId: "project-2",
          organizationId: "org-2",
          idempotencyKey: "idem-1",
          payload,
        }),
      );

      const [first, second] = judge.judge.mock.calls.map(([sent]) => sent);
      expect(first?.projectId).toBe("project-1");
      expect(second?.projectId).toBe("project-2");
      expect(first?.requestKey).toBeDefined();
      expect(first?.requestKey).not.toBe(second?.requestKey);
      expect(judge.facts.filter((fact) => fact.projectId === "project-1")).toHaveLength(1);
    });
  });

  describe("when the same PII redact call arrives twice with one idempotency key", () => {
    /** @scenario "Repeating a PII redact call with the same idempotency key charges once" */
    it("redacts with one request key both times, so one priced fact is recorded", async () => {
      const { pii, call } = doorOver();
      const raw = envelope({
        idempotencyKey: "idem-redact",
        payload: { text: "Mail jane@example.com" },
      });

      await call("pii-redact", raw);
      await call("pii-redact", raw);
      await call(
        "pii-redact",
        envelope({
          projectId: "project-2",
          organizationId: "org-2",
          idempotencyKey: "idem-redact",
          payload: { text: "Mail jane@example.com" },
        }),
      );
      await call(
        "pii-redact",
        envelope({ idempotencyKey: "idem-redact-2", payload: { text: "Mail jane@example.com" } }),
      );

      const keys = pii.redactPii.mock.calls.map(([sent]) => sent.requestKey);
      expect(keys).toHaveLength(4);
      expect(keys[0]).toBeDefined();
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
      expect(keys[3]).not.toBe(keys[0]);
      expect(pii.facts).toEqual([
        expect.objectContaining({ projectId: "project-1", organizationId: "org-1" }),
        expect.objectContaining({ projectId: "project-2", organizationId: "org-2" }),
        expect.objectContaining({ projectId: "project-1", organizationId: "org-1" }),
      ]);
    });
  });

  describe("when the PII model could not answer a redact", () => {
    // supports: "A redact call the model could not answer is not charged"
    it("answers 503 hosted_service_unavailable itself", async () => {
      const pii = piiDouble();
      pii.redactPii.mockRejectedValueOnce(new PiiModelUnansweredError());
      const { call } = doorOver({ pii });

      const answered = await call("pii-redact", envelope({ payload: { text: "Mail jane@x.io" } }));

      expect(answered?.status).toBe(503);
      expect(answered?.body).toMatchObject({ error: { code: "hosted_service_unavailable" } });
    });
  });

  describe("when the same PII detect call arrives twice with one idempotency key", () => {
    /** @scenario "Repeating a PII detect call with the same idempotency key charges once" */
    it("detects with one request key both times, so one priced fact is recorded", async () => {
      const { pii, call } = doorOver();
      const raw = envelope({
        idempotencyKey: "idem-detect",
        payload: { text: "Call Jane on +31 6 1234 5678" },
      });

      await call("pii-detect", raw);
      await call("pii-detect", raw);
      await call(
        "pii-detect",
        envelope({
          projectId: "project-2",
          organizationId: "org-2",
          idempotencyKey: "idem-detect",
          payload: { text: "Call Jane on +31 6 1234 5678" },
        }),
      );
      await call(
        "pii-detect",
        envelope({
          idempotencyKey: "idem-detect-2",
          payload: { text: "Call Jane on +31 6 1234 5678" },
        }),
      );

      const keys = pii.detectPii.mock.calls.map(([sent]) => sent.requestKey);
      expect(keys).toHaveLength(4);
      expect(keys[0]).toBeDefined();
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
      expect(keys[3]).not.toBe(keys[0]);
      expect(pii.facts).toHaveLength(3);
    });
  });

  describe("when a PII redact body holds no text", () => {
    /** @scenario "A malformed PII body is refused and not charged" */
    it("refuses with 400 and never reaches the PII model", async () => {
      const { pii, call } = doorOver();

      const answered = await call("pii-redact", envelope({ payload: {} }));

      expect(answered?.status).toBe(400);
      expect(pii.redactPii).not.toHaveBeenCalled();
      expect(pii.detectPii).not.toHaveBeenCalled();
    });
  });
});
