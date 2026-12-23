/**
 * @vitest-environment node
 * What a judge needs from a provider beyond a verdict: images, long conversations and prompt
 * caching. Runs only with EVALUATION_PROVIDER_MATRIX=1.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  MATRIX_CONVERSATION_PROMPT,
  MATRIX_POLICY,
  MATRIX_RED_SQUARE_PNG,
  matrixConversationOf,
} from "./provider-matrix.fixtures.ts";
import {
  MATRIX_PROJECT_ID,
  matrixRowsOf,
  modelsOverFailLimit,
  outcomeOf,
  type MatrixSample,
} from "./provider-matrix.harness.ts";
import { matrixModelsOf, MatrixSession } from "./provider-matrix.session.ts";

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1";
const MODELS = matrixModelsOf(env);
/** The models that cache a block marked for it: Gemini decides on its own, Nova has no cache. */
const CACHES_WHEN_ASKED = /^(?:openai|anthropic|azure)\/|^bedrock\/.*(?:claude|openai)/;
const READS_CACHE = /^read [1-9]/;

let session: MatrixSession;

/** The failed and wrong samples of a cell, by model. */
function wrongIn({ cell, isRight }: { cell: string; isRight: (sample: MatrixSample) => boolean }) {
  return session.ledger.samples
    .filter((sample) => sample.cell === cell && sample.status === "pass" && !isRight(sample))
    .map(({ model, verdict }) => `${model}: ${String(verdict)}`);
}

function failedIn(cell: string): string[] {
  return modelsOverFailLimit({ samples: session.ledger.samples, cell: (name) => name === cell });
}

describe.skipIf(!enabled)("what a judge needs from each provider", () => {
  beforeAll(async () => {
    const { rows } = matrixRowsOf(env);
    session = await MatrixSession.start({ env, rows, out: env.MATRIX_OUT });
  }, 600_000);
  afterAll(() => session?.stop());

  it("reads the colour of an image on every model", async () => {
    for (const model of MODELS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        await session.measured({
          cell: "image_input",
          model,
          call: async () => {
            const answer = await session.context.models.judgeStructured({
              projectId: MATRIX_PROJECT_ID,
              featureKey: "evaluator.create_default",
              model,
              system: "Name the colour that fills the image, in one lowercase English word.",
              messages: [
                {
                  role: "user",
                  content: [
                    { type: "text", text: "Which colour is this?" },
                    { type: "image", data: MATRIX_RED_SQUARE_PNG, mediaType: "image/png" },
                  ],
                },
              ],
              schema: z.object({ colour: z.string() }),
              timeoutMs: 60_000,
              deterministic: true,
              maxRetries: 0,
            });
            return { status: "pass", verdict: answer.object.colour, costUsd: answer.costUsd };
          },
        });
      }
    }
    // A text only model says so before the provider is asked.
    const refused = session.ledger.samples.filter(
      ({ cell, errorCode }) => cell === "image_input" && errorCode === "model_input_unsupported",
    );
    const textOnly = new Set(refused.map(({ model }) => model));
    expect(failedIn("image_input").filter((line) => !textOnly.has(line.split(": ")[0]!))).toEqual(
      [],
    );
    expect(
      wrongIn({ cell: "image_input", isRight: ({ verdict }) => /red/i.test(String(verdict)) }),
    ).toEqual([]);
  }, 600_000);

  it("finds one broken rule in a long conversation on every model", async () => {
    for (const model of MODELS) {
      for (const isBroken of [true, false, true, false]) {
        const cell = `long_conversation.${isBroken ? "broken" : "kept"}`;
        await session.measured({
          cell,
          model,
          call: async () =>
            outcomeOf(
              await session.judgePassFail({
                model,
                prompt: MATRIX_CONVERSATION_PROMPT,
                data: { conversation: matrixConversationOf({ isBroken }) },
              }),
            ),
        });
      }
    }
    expect(failedIn("long_conversation.broken")).toEqual([]);
    expect(failedIn("long_conversation.kept")).toEqual([]);
    expect(
      wrongIn({ cell: "long_conversation.broken", isRight: ({ verdict }) => verdict === false }),
    ).toEqual([]);
    expect(
      wrongIn({ cell: "long_conversation.kept", isRight: ({ verdict }) => verdict === true }),
    ).toEqual([]);
  }, 900_000);

  it("reports the prompt cache a repeated policy hits on every model", async () => {
    // A block no earlier run sent, so the first call always writes the cache.
    const policy = `Policy ${randomUUID()}\n${MATRIX_POLICY}`;
    for (const model of MODELS) {
      for (let attempt = 0; attempt < 4; attempt++) {
        await session.measured({
          cell: "prompt_cache",
          model,
          call: async () => {
            const result = await session.judgePassFail({
              model,
              ttl: "5m",
              prompt: "Return true when the output follows the policy.",
              data: {
                policy,
                input: `Case ${attempt}: can I get a refund?`,
                output: "Yes, within 30 days.",
              },
            });
            const { judgeTokens } = result as {
              judgeTokens?: { input: number; cacheRead: number };
            };
            const outcome = outcomeOf(result);
            if (outcome.status !== "pass") return outcome;
            const verdict = `read ${judgeTokens?.cacheRead ?? 0} of ${judgeTokens?.input ?? 0}`;
            return { ...outcome, verdict };
          },
        });
      }
    }
    expect(failedIn("prompt_cache")).toEqual([]);
    const hits = new Set(
      session.ledger.samples
        .filter(({ cell, verdict }) => cell === "prompt_cache" && READS_CACHE.test(String(verdict)))
        .map(({ model }) => model),
    );
    expect(MODELS.filter((model) => CACHES_WHEN_ASKED.test(model) && !hits.has(model))).toEqual([]);
  }, 600_000);

  it("skips a trace with nothing to judge without calling the provider", async () => {
    for (const model of MODELS) {
      const sample = await session.measured({
        cell: "skip",
        model,
        call: async () =>
          outcomeOf(await session.judgePassFail({ model, data: { input: "", output: "" } })),
      });
      expect(sample.status).toBe("skip");
    }
  });
});
