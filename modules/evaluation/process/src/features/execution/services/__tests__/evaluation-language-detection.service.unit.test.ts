/**
 * @vitest-environment node
 * Language detection in nlpgo, and when langevals answers instead (ADR-279).
 * @see modules/evaluation/specs/language-detection-in-nlpgo.feature
 */
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorApi,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpLanguageDetectionChannel } from "../../../../channels/http/http.language-detection.channel.ts";
import type { LangevalsPayloadStaging } from "../../../../channels/langevals.channel.ts";
import {
  type LanguageDetectionChannel,
  languageDetectionEndpointOf,
} from "../../../../channels/language-detection.channel.ts";
import { NullLanguageDetectionChannel } from "../../../../channels/null.language-detection.channel.ts";
import { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import type { EvaluationLangevalsRunService } from "../evaluation-langevals-run.service.ts";
import { EvaluationLanguageDetectionService } from "../evaluation-language-detection.service.ts";

const NLPGO = "http://nlpgo.example";
const DETECTION_URL = `${NLPGO}/go/evaluators/lingua/language_detection/evaluate`;
const SETTINGS = { check_for: "output_matches_language", expected_language: "FR" };
const DATA = { input: "a private question", output: "a private answer", contexts: ["a document"] };
const DETECTED: SingleEvaluationResult = {
  status: "processed",
  score: 1,
  passed: true,
  label: "FR",
  details: "Languages detected: FR",
  raw_response: { input: null, output: { FR: 0.9 } },
};

const unknownRoute = () =>
  new Response(
    "nlpgo serves only /go/* paths (studio execution + the playground proxy) and the health endpoints.\n",
    { status: 502, headers: { "X-LangWatch-NLPGO-Version": "3.35.0" } },
  );
const detected = () =>
  Response.json([DETECTED], { headers: { "X-LangWatch-NLPGO-Version": "3.40.0" } });

function httpChannel() {
  return HttpLanguageDetectionChannel.create({
    config: {
      stagingThresholdBytes: 1,
      stagingTtlSeconds: 60,
      evaluationMaxPayloadBytes: 1_000_000,
      topicClusteringMaxPayloadBytes: 1_000_000,
    },
    nlpInternalSecret: "engine-secret",
  });
}

function bodyOf({ body }: RequestInit): Promise<string> {
  return new Response(body).text();
}

function nlpgoAnswers(answer: () => Response | Promise<Response>) {
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.resolve().then(answer));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function detection({
  channel = httpChannel(),
  installEnvironment = {},
}: {
  channel?: LanguageDetectionChannel;
  installEnvironment?: Record<string, string>;
} = {}) {
  const { logger, lines } = createTestLogger();
  const langevalsRuns: Parameters<EvaluationLangevalsRunService["run"]>[0][] = [];
  const service = EvaluationLanguageDetectionService.create({
    languageDetectionClient: LangevalsEvaluatorService.create({
      config: {
        endpoint: languageDetectionEndpointOf({ nlpServiceUrl: `${NLPGO}/` }),
        maxRetries: 1,
        timeoutMs: 20,
      },
      langevals: channel,
      staging: createApiFixture<LangevalsPayloadStaging>(),
    }),
    langevalsRun: {
      run: async (input) => {
        langevalsRuns.push(input);
        return DETECTED;
      },
    },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    installEnvironment,
    logger,
  });
  const run = () =>
    service.run({
      evaluator: AVAILABLE_EVALUATORS["lingua/language_detection"]!,
      projectId: "project-1",
      data: DATA,
      settings: SETTINGS,
      idempotencyKey: "key-1",
      signal: undefined,
      droppedCategories: [],
      onlineEvaluation: undefined,
    });
  return { run, langevalsRuns, lines };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("given an nlpgo with the language detection route", () => {
  describe("when language detection runs", () => {
    /** @scenario "Language detection runs in nlpgo with no model provider" */
    it("sends nlpgo the texts, the settings and the secret, and never calls langevals", async () => {
      const fetchMock = nlpgoAnswers(detected);
      const { run, langevalsRuns } = detection();

      expect(await run()).toEqual(DETECTED);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(DETECTION_URL);
      expect(init.headers).toMatchObject({ "X-LangWatch-NLP-Secret": "engine-secret" });
      expect(JSON.parse(await bodyOf(init))).toMatchObject({
        data: [{ input: DATA.input, output: DATA.output }],
        settings: SETTINGS,
        env: {},
      });
      expect(await bodyOf(init)).not.toContain("a document");
      expect(langevalsRuns).toEqual([]);
    });
  });
});

describe("given the two services that can answer", () => {
  describe("when each of them answers", () => {
    /** @scenario "The result does not say which service ran it" */
    it("names the service in the log only, without the texts", async () => {
      nlpgoAnswers(detected);
      const onNlpgo = detection();
      const fromNlpgo = await onNlpgo.run();
      nlpgoAnswers(unknownRoute);
      const onLangevals = detection();
      const fromLangevals = await onLangevals.run();

      expect(fromNlpgo).toEqual(fromLangevals);
      expect(onNlpgo.lines).toHaveLength(1);
      expect(onNlpgo.lines[0]).toMatchObject({
        projectId: "project-1",
        engine: "nlpgo",
        nlpgoVersion: "3.40.0",
      });
      expect(onLangevals.lines).toHaveLength(1);
      expect(onLangevals.lines[0]).toMatchObject({
        projectId: "project-1",
        engine: "langevals",
        nlpgoVersion: "3.35.0",
      });
      expect(JSON.stringify([...onNlpgo.lines, ...onLangevals.lines])).not.toContain("private");
    });
  });
});

describe("given an nlpgo older than the route", () => {
  describe("when language detection runs", () => {
    /** @scenario "An nlpgo without the route hands the check to langevals" */
    it("asks nlpgo once and runs langevals with the evaluator's own data and settings", async () => {
      const fetchMock = nlpgoAnswers(unknownRoute);
      const { run, langevalsRuns } = detection();

      expect(await run()).toEqual(DETECTED);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(langevalsRuns).toEqual([
        expect.objectContaining({
          evaluatorType: "lingua/language_detection",
          data: DATA,
          settings: SETTINGS,
          idempotencyKey: "key-1",
        }),
      ]);
    });

    /** @scenario "Running language detection where it is not installed fails with the explanation" */
    it("fails with how to turn it on where langevals has no package for it either", async () => {
      nlpgoAnswers(unknownRoute);
      const { run, langevalsRuns } = detection({
        installEnvironment: {
          LANGWATCH_ENABLE_LINGUA: "false",
          LANGWATCH_NLP_SERVICE: NLPGO,
        },
      });

      const error = await run().catch((thrown: unknown) => thrown);

      expect(HandledError.isHandled(error)).toBe(true);
      expect(error).toMatchObject({ code: "evaluator_config_error" });
      expect(langevalsRuns).toEqual([]);
    });
  });
});

describe("given a server with no NLP service", () => {
  describe("when language detection runs", () => {
    /** @scenario "A server with no NLP service uses langevals" */
    it("runs langevals", async () => {
      const { run, langevalsRuns } = detection({ channel: NullLanguageDetectionChannel.create() });

      expect(await run()).toEqual(DETECTED);

      expect(langevalsRuns).toHaveLength(1);
    });
  });
});

describe("given an nlpgo that fails", () => {
  const refused = () => Response.json({ code: "unauthorized" }, { status: 401 });
  const timesOut = () =>
    Promise.reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
  const unreachable = () => Promise.reject(new TypeError("fetch failed"));
  const proxyFailure = () => new Response("<html>Bad Gateway</html>", { status: 502 });

  describe("when the failure is not a missing route", () => {
    /** @scenario "Another failure of nlpgo does not move the check to langevals" */
    it.each([
      { failure: "a refused secret", answer: refused, asks: 1, meta: { httpStatus: 401 } },
      { failure: "a timeout", answer: timesOut, asks: 1, meta: { timeoutMs: 20 } },
      { failure: "no connection", answer: unreachable, asks: 1, meta: { retryAfterMs: 5_000 } },
      { failure: "a proxy's 502", answer: proxyFailure, asks: 2, meta: { httpStatus: 502 } },
    ])("fails as a langevals failure does on $failure", async ({ answer, asks, meta }) => {
      const fetchMock = nlpgoAnswers(answer);
      const { run, langevalsRuns, lines } = detection();

      const error = await run().catch((thrown: unknown) => thrown);

      expect(HandledError.isHandled(error)).toBe(true);
      expect((error as HandledError).meta).toMatchObject({
        evaluatorType: "lingua/language_detection",
        ...meta,
      });
      expect(JSON.stringify((error as HandledError).meta)).not.toContain("nlpgo");
      expect(fetchMock).toHaveBeenCalledTimes(asks);
      expect(langevalsRuns).toEqual([]);
      expect([...lines]).toEqual([]);
    });
  });
});
