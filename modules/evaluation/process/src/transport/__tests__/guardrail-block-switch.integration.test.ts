/**
 * @vitest-environment node
 * What a guardrail answers over the real route and the real execution, by the two flags that could
 * change it: release_online_evaluations_editor and release_guardrails_block_unjudged (ADR-282).
 * @see ../../../../specs/guardrail-api.feature
 */
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import { type EvaluationApi, type EvaluationMonitorSummary } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { AiCallFailedError, EvaluatorConfigError } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization, restTestProjectDoor } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import {
  FRENCH,
  MODEL,
  type Saved,
  savedOf,
  setup,
  TEXTS,
} from "../../__tests__/support/moved-judge-runs.fixtures.ts";
import { EvaluationGuardrailCallService } from "../../features/execution/services/evaluation-guardrail-call.service.ts";
import { EvaluationVerdictRunService } from "../../features/execution/services/evaluation-verdict-run.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const EVALUATOR_ID = "evaluator-1";

type Body = Record<string, unknown>;
type Way = "type name" | "saved evaluator" | "online evaluation";
type Flags = Readonly<{ isEditorOn: boolean; isBlocking: boolean }>;
/** What a caller names: an older check, moved by the upgrade or not, or any other evaluator. */
type Check = Readonly<{ evaluator: Saved; movedFrom?: string; isReworded?: boolean }>;

const WAYS: Way[] = ["type name", "saved evaluator", "online evaluation"];
const OFF: Flags = { isEditorOn: false, isBlocking: false };
const EDITOR_ON: Flags = { isEditorOn: true, isBlocking: false };
const BLOCKING: Flags = { isEditorOn: true, isBlocking: true };

const SLUGS: Record<Way, (evaluatorType: string) => string> = {
  "type name": (evaluatorType) => evaluatorType,
  "saved evaluator": () => "evaluators/my-check",
  "online evaluation": () => "my-online-evaluation",
};

/** The route of a project with these flags, and what each model call was sent. */
function door({
  check: { evaluator, movedFrom, isReworded = false },
  way,
  flags: { isEditorOn, isBlocking },
  judgeError,
  hasLangevals = true,
  monitor,
}: {
  check: Check;
  way: Way;
  flags: Flags;
  judgeError?: Error | undefined;
  /** Whether the server names a langevals service. */
  hasLangevals?: boolean;
  monitor?: Partial<EvaluationMonitorSummary>;
}) {
  const movedTypes = movedFrom && way !== "type name" ? [movedFrom] : [];
  const evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: ({ result }) => result,
    findRetiredTypes: async ({ question }) => (isReworded && question ? [] : movedTypes),
  });
  const { service, sent, switches } = setup({ evaluators, isEditorOn });
  Object.assign(switches, { isBlocking, judgeError, hasLangevals });
  const runner = EvaluationVerdictRunService.create({ execution: service });
  const calls = EvaluationGuardrailCallService.create({
    blockFlag: { isOn: async () => isBlocking },
    editorFlag: { isOn: async () => isEditorOn },
    evaluators,
    traces: createApiFixture<TraceApi>(),
  });
  const { evaluatorType: checkType, settings, engine: verdictEngine = null } = evaluator;
  const evaluatorVersion = movedFrom ? 2 : 1;
  const saved = { checkType, evaluatorId: EVALUATOR_ID, evaluatorVersion, verdictEngine };
  // An operation no flag below may reach, such as reading a thread, throws.
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
    guardrailCallsFailClosed: (input) => calls.failsClosed(input),
    refusesStoredResults: (input) => calls.refusesStoredResults(input),
    getGuardrailEvaluatorType: (input) => calls.getEvaluatorType(input),
    findModelForFeature: async () => null,
    isPiiGuardrailSwitchedOff: async () => false,
    findMonitorBySlug: async () =>
      way === "online evaluation"
        ? {
            ...saved,
            id: "monitor-1",
            name: "My online evaluation",
            parameters: settings,
            enabled: true,
            level: "trace",
            ...monitor,
          }
        : null,
    resolveSavedEvaluator: async () => ({ ...saved, settings, name: "My check" }),
    listCustomEvaluators: async () => [],
    reportEvaluation: async () => undefined,
    recordEvaluationCost: async () => ({ id: "cost-1" }),
    runEvaluator: (input) => runner.runEvaluation(input),
  });
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      ...restTestProjectDoor({ actor: { type: "user", id: "user-1" }, projectId: PROJECT_ID }),
      authorize: () => ({ permitted: true }) as never,
    },
  });
  const mounted = rest.mount(evaluationsLegacyRest.router(), {
    app: () => app,
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });
  const call = async (body: Body) => {
    const response = await mounted.fetch(
      new Request(`http://api.test/api/evaluations/${SLUGS[way](checkType)}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          as_guardrail: true,
          ...(way === "type name" ? { settings } : {}),
          ...body,
        }),
      }),
    );
    const { status, passed, code, kind } = (await response.json()) as Body;
    return { http: response.status, status, passed, code, kind };
  };

  return { call, sent, atLangevals: switches.atLangevals };
}

/** An older check by its old id, and the judge the upgrade writes for it. */
function olderCheck({ type, settings = {} }: { type: string; settings?: Body }) {
  const { before, after } = savedOf(type, settings);
  const unmoved: Check = { evaluator: before };
  const moved: Check = { evaluator: after, movedFrom: type };
  return { unmoved, moved };
}

/** A moved check whose question a member reworded, and a new judge that asks the same question. */
function rewordedCheck(older: { type: string; settings?: Body }) {
  const { evaluator, ...moved } = olderCheck(older).moved;
  const prompt = `${String(evaluator.settings.prompt)}\nBe strict.`;
  const asked = { ...evaluator, settings: { ...evaluator.settings, prompt } };
  const reworded: Check = { ...moved, evaluator: asked, isReworded: true };
  const written: Check = { evaluator: asked };
  return { reworded, written };
}

/** A call by the type name still sends the old id; a saved check has been moved. */
const savedAs = ({ type, way }: { type: string; way: Way }) =>
  way === "type name" ? olderCheck({ type }).unmoved : olderCheck({ type }).moved;

const judgeAsking = (prompt: string): Check => ({
  evaluator: { evaluatorType: "langevals/llm_boolean", settings: { model: MODEL, prompt } },
});

const failing = (originalErrorMessage: string) =>
  new AiCallFailedError({
    featureKey: "evaluator.llm",
    role: "FAST",
    featureDisplayName: "LLM judge",
    originalErrorMessage,
    retryable: false,
  });
const SHUT_DOWN = failing("404 The model has been shut down and no longer exists");
const TIMED_OUT = failing("The operation was aborted due to timeout");
/** What every judge's model call answers on a server with no NLP service. */
const NO_NLP_SERVICE = new EvaluatorConfigError("The NLP service is needed for LLM judges.", {
  meta: { reason: "nlp_service_not_configured" },
});

const CONVERSATION = [
  { input: "Can I return it?", output: "Yes, within 30 days." },
  { input: "How?" },
];
const ALL_TEXTS: Body = { ...TEXTS, conversation: CONVERSATION };

/** Each text left out, null or blank, then a judge that fails on all of them. */
const callsOf = (fields: readonly string[]) => {
  const full = Object.fromEntries(fields.map((field) => [field, ALL_TEXTS[field]]));
  const lacking = [...fields.map((field) => [field]), fields].flatMap((lacks) => {
    const rest = Object.fromEntries(
      fields.flatMap((it) => (lacks.includes(it) ? [] : [[it, full[it]]])),
    );
    const given = (value: unknown) => ({
      ...rest,
      ...Object.fromEntries(lacks.map((field) => [field, value])),
    });
    return [rest, given(null), given("")].map((data) => ({ data, judgeError: undefined }));
  });
  return [
    ...lacking,
    { data: full, judgeError: new Error("connect ECONNREFUSED") },
    { data: full, judgeError: SHUT_DOWN },
    { data: full, judgeError: TIMED_OUT },
  ];
};

const OLDER_CHECKS = [
  { type: "langevals/off_topic", fields: ["input"] },
  { type: "langevals/sentiment", fields: ["input"] },
  { type: "langevals/competitor_llm", fields: ["input", "output"] },
  { type: "langevals/llm_answer_match", fields: ["input", "output", "expected_output"] },
  { type: "langevals/query_resolution", fields: ["conversation"] },
  { type: "azure/content_safety", fields: ["input", "output"] },
  { type: "azure/prompt_injection", fields: ["input", "contexts"] },
  { type: "lingua/language_detection", fields: ["input", "output"], settings: FRENCH },
];

const AZURE_MODEL = "azure/gpt-5-mini";
/** The check on a model of Azure, which langevals answers where the server has one (ADR-292). */
const onAzure = ({ evaluator, movedFrom }: Check): Check => ({
  evaluator: { ...evaluator, settings: { ...evaluator.settings, model: AZURE_MODEL } },
  ...(movedFrom === undefined ? {} : { movedFrom }),
});

const PROVIDERS = [
  { provider: "OpenAI", hasLangevals: true },
  { provider: "Azure", hasLangevals: true },
  { provider: "Azure", hasLangevals: false },
];
const SERVERS = PROVIDERS.flatMap((it) =>
  [true, false].map((hasNlpService) => ({
    ...it,
    hasNlpService,
    isAnsweredByLangevals: it.provider === "Azure" && it.hasLangevals,
  })),
);
const AZURE_CHECKS: { title: string; data: Body; checkOf: (way: Way) => Check[] }[] = [
  {
    title: "a pass or fail judge",
    data: { output: TEXTS.output },
    checkOf: () => [judgeAsking("Is {{output}} polite?")],
  },
  {
    title: "an off topic check",
    data: { input: TEXTS.input },
    checkOf: (way) => {
      const { unmoved, moved } = olderCheck({ type: "langevals/off_topic" });
      return way === "type name" ? [unmoved] : [unmoved, moved];
    },
  },
];

describe("given a guardrail on a moved check whose question a member reworded", () => {
  const cases = (["saved evaluator", "online evaluation"] as const).flatMap((way) =>
    OLDER_CHECKS.map((older) => ({ ...older, way })),
  );

  /** @scenario "A guardrail whose question was reworded is judged on the texts it gets" */
  it.each(cases)(
    "answers $type by $way as a judge a member wrote, with either flag on or off",
    async ({ way, fields, ...older }) => {
      const { reworded, written } = rewordedCheck(older);
      for (const { data, judgeError } of callsOf(fields)) {
        const answerOf = async (check: Check, flags: Flags) => {
          const { call, sent } = door({ check, way, flags, judgeError });
          return { answer: await call({ data }), sent };
        };
        const before = await answerOf(reworded, OFF);

        expect(await answerOf(reworded, EDITOR_ON), JSON.stringify(data)).toEqual(before);
        for (const flags of [OFF, EDITOR_ON, BLOCKING]) {
          const expected = await answerOf(written, flags);
          expect(await answerOf(reworded, flags), JSON.stringify(data)).toEqual(expected);
        }
      }
    },
  );

  /** @scenario "A guardrail whose question was reworded is judged on the texts it gets" */
  it.each(cases.filter(({ fields }) => fields.length > 1))(
    "judges $type by $way without one of its texts",
    async ({ way, fields, ...older }) => {
      const { reworded } = rewordedCheck(older);
      for (const lacks of fields) {
        const data = Object.fromEntries(
          fields.flatMap((field) => (field === lacks ? [] : [[field, ALL_TEXTS[field]]])),
        );
        const { call, sent } = door({ check: reworded, way, flags: EDITOR_ON });

        expect(await call({ data }), lacks).toMatchObject({ http: 200, status: "processed" });
        expect(sent, lacks).toHaveLength(1);
      }
      const { call, sent } = door({ check: reworded, way, flags: EDITOR_ON });
      expect(await call({ data: {} })).toMatchObject({ status: "skipped", passed: true });
      expect(sent).toEqual([]);
    },
  );
});

describe("given release_guardrails_block_unjudged is off", () => {
  describe.each(WAYS)("when a guardrail is called by %s", (way) => {
    /** @scenario "The new editor does not change what a guardrail answers" */
    it.each(OLDER_CHECKS)(
      "answers $type the same with the editor on as off, moved or not",
      async ({ type, settings, fields }) => {
        const { unmoved, moved } = olderCheck({ type, settings });
        for (const { data, judgeError } of callsOf(fields)) {
          const answerOf = (check: Check, flags: Flags) =>
            door({ check, way, flags, judgeError }).call({ data });
          const before = await answerOf(unmoved, OFF);

          expect(await answerOf(unmoved, EDITOR_ON), JSON.stringify(data)).toEqual(before);
          // A call by the type name names no saved check the upgrade could have moved.
          if (way === "type name") continue;
          expect(await answerOf(moved, OFF), JSON.stringify(data)).toEqual(before);
          expect(await answerOf(moved, EDITOR_ON), JSON.stringify(data)).toEqual(before);
        }
      },
    );

    /** @scenario "Only the blocking flag makes a guardrail that judged nothing block" */
    it.each([
      {
        title: "a judge with no text to read",
        check: judgeAsking("Is {{output}} polite?"),
        data: {},
        off: { http: 200, status: "skipped", passed: true },
        on: "evaluator_missing_field",
      },
      {
        title: "PII detection with no text to read",
        check: { evaluator: { evaluatorType: "presidio/pii_detection", settings: {} } },
        data: {},
        off: { http: 200, status: "processed", passed: true },
        on: "evaluator_missing_field",
      },
      {
        title: "an off topic check with no input",
        check: savedAs({ type: "langevals/off_topic", way }),
        data: { output: TEXTS.output },
        off: { http: 400, passed: undefined },
        on: "evaluator_missing_field",
      },
      {
        title: "a judge whose model was shut down",
        check: judgeAsking("Is {{output}} polite?"),
        data: { output: TEXTS.output },
        judgeError: SHUT_DOWN,
        off: { http: 200, status: "error", passed: true },
        on: "evaluator_error",
      },
      {
        title: "a sentiment check whose model was shut down",
        check: savedAs({ type: "langevals/sentiment", way }),
        data: { input: TEXTS.input },
        judgeError: SHUT_DOWN,
        off: { http: 200, status: "error", passed: true },
        on: "evaluator_error",
      },
    ])("blocks $title only once it is on", async ({ check, data, judgeError, off, on }) => {
      const before = door({ check, way, flags: EDITOR_ON, judgeError });
      const after = door({ check, way, flags: BLOCKING, judgeError });

      expect(await before.call({ data })).toMatchObject(off);
      expect(await after.call({ data })).toMatchObject({ http: 200, passed: false, code: on });
    });

    /** @scenario "The new editor does not move a guardrail's judge on an Azure model" */
    it.each(SERVERS)(
      "asks the same service on $provider, langevals $hasLangevals, NLP service $hasNlpService",
      async ({ provider, hasLangevals, hasNlpService, isAnsweredByLangevals }) => {
        const judgeError = hasNlpService ? undefined : NO_NLP_SERVICE;
        for (const { title, data, checkOf } of AZURE_CHECKS) {
          for (const openAi of checkOf(way)) {
            const check = provider === "Azure" ? onAzure(openAi) : openAi;
            const server = { check, way, judgeError, hasLangevals };
            const before = door({ ...server, flags: OFF });
            const after = door({ ...server, flags: EDITOR_ON });
            const answer = await before.call({ data });

            const isAnswered = isAnsweredByLangevals || hasNlpService;
            expect(answer, title).toMatchObject(
              isAnswered ? { status: "processed" } : { status: "error", passed: false },
            );
            expect(await after.call({ data }), title).toEqual(answer);
            expect(after.sent, title).toEqual(before.sent);
            expect(after.atLangevals, title).toEqual(before.atLangevals);
            expect(after.atLangevals, title).toHaveLength(isAnsweredByLangevals ? 1 : 0);
          }
        }
      },
    );

    /** @scenario "With the flag off a guardrail judges the conversation it is sent" */
    it("judges a conversation sent as a list of turns", async () => {
      const check = judgeAsking("Did the agent help? {{conversation}}");
      const { call, sent } = door({ check, way, flags: EDITOR_ON });

      expect(await call({ data: { conversation: CONVERSATION } })).toMatchObject({
        http: 200,
        status: "processed",
        passed: true,
      });
      expect(sent).toHaveLength(1);
      for (const text of ["Can I return it?", "Yes, within 30 days.", "How?"]) {
        expect(sent[0]).toContain(text);
      }
    });

    /** @scenario "With the flag off a thread and top-level variables are not read" */
    it("reads no thread and no top-level variable", async () => {
      const check = judgeAsking("Is {{output}} polite after {{conversation}}?");
      const output = TEXTS.output;
      for (const body of [{ data: { output }, thread_id: "th_1" }, { output }]) {
        const before = door({ check, way, flags: OFF });
        const after = door({ check, way, flags: EDITOR_ON });

        expect(await after.call(body)).toEqual(await before.call(body));
        expect(after.sent).toEqual(before.sent);
      }
    });
  });

  /** @scenario "With the flag off an evaluation that reads stored traces is still refused by name" */
  it.each([
    { evaluatorType: "langwatch/query", level: "trace" },
    { evaluatorType: "langwatch/topic_clustering", level: "trace" },
    { evaluatorType: "langevals/llm_boolean", level: "batch" },
  ] as const)("refuses $evaluatorType of level $level", async ({ evaluatorType, level }) => {
    const check = { evaluator: { evaluatorType, settings: {} } };
    const shared = { check, way: "online evaluation", flags: EDITOR_ON } as const;
    const data = { output: TEXTS.output };

    expect(await door({ ...shared, monitor: { level } }).call({ data })).toMatchObject({
      http: 200,
      passed: false,
      code: "engine_not_realtime",
    });
    expect(
      await door({ ...shared, monitor: { level, enabled: false } }).call({ data }),
    ).toMatchObject({ http: 200, status: "skipped", passed: true });
  });
});
