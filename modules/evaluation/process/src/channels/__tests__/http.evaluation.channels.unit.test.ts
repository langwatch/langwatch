/**
 * @vitest-environment node
 * @see modules/evaluation/specs/language-detection-in-nlpgo.feature
 * The live channels built with the secrets `EvaluationModule` declares, through the real resolver:
 * an installation test boots over the memory channels, so it never reads one of these.
 */
import { NLP_INTERNAL_SECRET_HEADER } from "@langwatch/process/nlp-internal-secret";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EVALUATION_TEST_CONFIG } from "../../app/__tests__/evaluation.fixture.ts";
import { EvaluationModule } from "../../app/evaluation.app.ts";
import { HttpEvaluationChannels } from "../http/http.evaluation.channels.ts";

const NLP_SERVICE = "http://nlp.langwatch.test";

function liveChannels({ environment }: { environment: Readonly<Record<string, string>> }) {
  const resolver = SecretsResolver.over(SecretsChain.start({ environment }).withEnv());

  return HttpEvaluationChannels.create({
    config: { ...EVALUATION_TEST_CONFIG, nlpServiceUrl: NLP_SERVICE },
    secrets: resolver.scopeTo("evaluation", Object.values(EvaluationModule.secrets)),
    bound: {
      spend: createApiFixture(),
      instantEvalResults: createApiFixture(),
      topics: createApiFixture(),
    },
  });
}

afterEach(() => vi.unstubAllGlobals());

const SECRET_CASES: readonly {
  environment: Readonly<Record<string, string>>;
  sent: string | null;
}[] = [
  { environment: { LANGWATCH_NLP_INTERNAL_SECRET: "synthetic" }, sent: "synthetic" },
  { environment: {}, sent: null },
];

describe("given an NLP service is configured", () => {
  describe("when evaluation builds its live channels from its declared secrets", () => {
    /** @scenario "Evaluation reaches the NLP service with the secrets it declares" */
    it.each(SECRET_CASES)("sends the internal secret as $sent", async ({ environment, sent }) => {
      const requests: Headers[] = [];
      vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
        requests.push(new Headers(init?.headers));
        return Response.json([{ status: "skipped", details: "too short" }]);
      });
      const { languageDetection } = await liveChannels({ environment });

      await languageDetection.post({
        url: `${NLP_SERVICE}/go/evaluators/language-detection`,
        body: { data: [] },
        kind: "evaluation",
        staging: createApiFixture(),
      });

      expect(requests.map((headers) => headers.get(NLP_INTERNAL_SECRET_HEADER))).toEqual([sent]);
    });
  });
});
