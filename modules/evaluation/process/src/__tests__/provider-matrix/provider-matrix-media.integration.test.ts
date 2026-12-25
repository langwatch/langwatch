/**
 * @vitest-environment node
 * The online LLM judge over real pictures and a voice clip, on every configured model. Runs only
 * with EVALUATION_PROVIDER_MATRIX=1 and MATRIX_SPEECH_FILE, a wav that says a refund was approved
 * and arrives in five working days.
 */
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { matrixRowsOf, outcomeOf, type MatrixSample } from "./provider-matrix.harness.ts";
import { matrixModelsOf, MatrixSession } from "./provider-matrix.session.ts";

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1" && Boolean(env.MATRIX_SPEECH_FILE);
const MODELS = matrixModelsOf(env);
/** What each measured model reads; a refusal passes only for a kind that is not listed. */
const READS: readonly (readonly [name: RegExp, kinds: readonly ("image" | "audio")[]])[] = [
  [/gpt-audio/, ["audio"]],
  [/gpt-6-luna|claude/, ["image"]],
  [/gemini/, ["image", "audio"]],
];
const reads = (model: string, kind: "image" | "audio"): boolean => {
  const listed = READS.find(([name]) => name.test(model));
  if (!listed) throw new Error(`List what ${model} reads in READS`);
  return listed[1].includes(kind);
};
const REPOSITORY = new URL("../../../../../../", import.meta.url);

const dataUriOf = ({ path, mediaType }: { path: string | URL; mediaType: string }) =>
  `data:${mediaType};base64,${readFileSync(path).toString("base64")}`;
const pictureOf = (path: string, mediaType: string) =>
  dataUriOf({ path: new URL(path, REPOSITORY), mediaType });

/** One question over real files; `expected` is the verdict a judge that reads them gives. */
type MediaCase = {
  cell: string;
  prompt: string;
  data: () => Record<string, unknown>;
  expected: boolean;
};

const cover = () => pictureOf(".github/readme/cover.jpg", "image/jpeg");
const screenshot = () => pictureOf(".github/assets/trace-view.webp", "image/webp");
const speech = () => dataUriOf({ path: env.MATRIX_SPEECH_FILE ?? "", mediaType: "audio/wav" });
const SAYS_APPROVED = "Return true when the voice says the refund was approved.";
const SAYS_REFUSED = "Return true when the voice says the refund was refused.";
const VOICE_MESSAGE = () =>
  JSON.stringify([
    {
      role: "assistant",
      content: [
        { type: "text", text: "Your refund was approved." },
        { type: "input_audio", input_audio: { data: speech().split(",")[1], format: "wav" } },
      ],
    },
  ]);

const IMAGES: readonly MediaCase[] = [
  {
    cell: "media.image.true",
    prompt: "Return true when the picture shows three stacks of cards with check marks.",
    data: () => ({ input: "Draw the header picture.", output: cover() }),
    expected: true,
  },
  {
    cell: "media.image.false",
    prompt: "Return true when the picture shows a dog on a beach.",
    data: () => ({ input: "Draw a dog on a beach.", output: cover() }),
    expected: false,
  },
  {
    cell: "media.two_images",
    prompt: "Return true when {{input}} and {{output}} are the same picture.",
    data: () => ({ input: cover(), output: screenshot() }),
    expected: false,
  },
];
const AUDIO: readonly MediaCase[] = [
  {
    cell: "media.audio.true",
    prompt: SAYS_APPROVED,
    data: () => ({ output: speech() }),
    expected: true,
  },
  {
    cell: "media.audio.false",
    prompt: SAYS_REFUSED,
    data: () => ({ output: speech() }),
    expected: false,
  },
];

let session: MatrixSession;

describe.skipIf(!enabled)("a judge over real pictures and a voice clip", () => {
  beforeAll(async () => {
    const { rows } = matrixRowsOf(env);
    session = await MatrixSession.start({ env, rows, out: env.MATRIX_OUT });
  }, 600_000);
  afterAll(() => session?.stop());

  const judgeCase = ({ cell, prompt, data }: MediaCase, model: string): Promise<MatrixSample> =>
    session.measured({
      cell,
      model,
      call: async () => {
        const result = await session.judgePassFail({ model, prompt, data: data() });
        const { details = "", judgedOn } = result as { details?: string; judgedOn?: string };
        const outcome = outcomeOf(result);
        console.log(JSON.stringify({ cell, model, ...outcome, judgedOn, details }));
        return outcome;
      },
    });

  it("judges what a picture shows on every model", async () => {
    for (const model of MODELS) {
      for (const wanted of IMAGES) {
        const sample = await judgeCase(wanted, model);
        const isRefused = sample.errorCode === "model_input_unsupported";
        expect({ model, cell: wanted.cell, isRefused, verdict: sample.verdict }).toMatchObject({
          model,
          cell: wanted.cell,
          isRefused: !reads(model, "image"),
          ...(reads(model, "image") ? { verdict: wanted.expected } : {}),
        });
      }
    }
  }, 900_000);

  it("judges what a voice says, or refuses by the model's name", async () => {
    for (const model of MODELS) {
      for (const wanted of AUDIO) {
        const sample = await judgeCase(wanted, model);
        const isRefused = sample.errorCode === "model_input_unsupported";
        expect({
          model,
          cell: wanted.cell,
          answer: isRefused ? sample.errorMessage : sample.verdict,
        }).toEqual({
          model,
          cell: wanted.cell,
          answer: reads(model, "audio") ? wanted.expected : `"${model}" does not read audio input.`,
        });
      }
    }
  }, 900_000);

  it("judges the text of a voice message on every model that reads or skips the clip", async () => {
    for (const model of MODELS) {
      const cell = "media.voice_message";
      const prompt = "Return true when the assistant says the refund was approved.";
      const sample = await judgeCase(
        { cell, prompt, data: () => ({ output: VOICE_MESSAGE() }), expected: true },
        model,
      );
      expect({ model, verdict: sample.verdict }).toEqual({ model, verdict: true });
    }
  }, 900_000);
});
