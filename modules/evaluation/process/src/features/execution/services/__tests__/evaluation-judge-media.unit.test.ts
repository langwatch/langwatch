/**
 * @vitest-environment node
 * @see modules/evaluation/specs/judge-media.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import type { EvaluatorApi, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import {
  type DecisionModelResolution,
  type JudgeContentPart,
  ModelInputUnsupportedError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import {
  judgeFiles,
  type JudgeTestFile,
} from "../../../../__tests__/support/judge-files.fixtures.ts";
import { onlineEvaluationResultColumns } from "../../../../rules/evaluation-result-columns.rules.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

const PROJECT = "project-1";
const MODEL = "openai/gpt-6-luna";
const PASS_FAIL: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };

/** An image told from another by its last bytes. */
function pngOf(name: string, padding = 0): JudgeTestFile {
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    Buffer.alloc(padding),
    Buffer.from(name),
  ]);
  return { mediaType: "image/png", bytes };
}

/** One second of 16 kHz mono sound, its rate in the header. */
function wavOf(name: string): JudgeTestFile {
  const bytes = Buffer.alloc(32_044);
  bytes.write("RIFF", 0);
  bytes.write("WAVE", 8);
  bytes.writeUInt32LE(32_000, 28);
  bytes.write(name, 44);
  return { mediaType: "audio/wav", bytes };
}

const base64Of = ({ bytes }: JudgeTestFile) => Buffer.from(bytes).toString("base64");
const dataUriOf = (file: JudgeTestFile) => `data:${file.mediaType};base64,${base64Of(file)}`;

type JudgeStructured = ModelProviderApi["judgeStructured"];
type JudgeCall = Parameters<JudgeStructured>[0];
type Reads = "image" | "audio";

const partsOf = (call: JudgeCall | undefined): JudgeContentPart[] =>
  (call?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : content));
const filesOf = (call: JudgeCall | undefined) =>
  partsOf(call).flatMap((part) => (part.type === "text" ? [] : [[part.type, part.data]]));
const textOf = (call: JudgeCall | undefined) =>
  partsOf(call)
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

/** The real execution over a judge that refuses the kinds it does not read, as a provider does. */
function project({
  stored = {},
  links = {},
  trace = {},
  reads = ["image", "audio"],
  decisionModel = { kind: "langwatch" },
}: {
  stored?: Record<string, JudgeTestFile>;
  links?: Record<string, JudgeTestFile>;
  trace?: Partial<Trace>;
  reads?: readonly Reads[];
  decisionModel?: DecisionModelResolution;
} = {}) {
  const calls: JudgeCall[] = [];
  const opened: string[] = [];
  const decisions: InstantEvalJudgeCall[] = [];
  const judgeStructured: JudgeStructured = async (input) => {
    calls.push(input);
    const kinds = (["image", "audio"] as const).filter(
      (kind) => !reads.includes(kind) && partsOf(input).some(({ type }) => type === kind),
    );
    if (kinds.length > 0) throw new ModelInputUnsupportedError({ model: MODEL, kinds });
    const object = input.schema.parse({ reasoning: "It fits.", result: true });
    const usage = {
      inputTokens: 1_700,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 20,
      reasoningTokens: 0,
    };
    return { object, model: MODEL, usage, costUsd: 0.0004 };
  };
  const evaluate = vi.fn<LangevalsEvaluatorService["evaluate"]>();
  const evaluators = createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const media = judgeFiles({ stored, links, opened });
  const unused = () => {
    throw new Error("no such call in these cases");
  };
  const judgedTrace = {
    trace_id: "trace-1",
    project_id: PROJECT,
    metadata: {},
    input: { value: "What is on this picture?" },
    output: { value: "Listen to my answer." },
    timestamps: { started_at: Date.now(), inserted_at: Date.now(), updated_at: Date.now() },
    spans: [],
    ...trace,
  } as Trace;
  const service = EvaluationExecutionService.create({
    media,
    traces: { readTracesWithSpans: async () => [judgedTrace], readThreadsTraces: unused },
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused },
    spanDigest: { format: async () => "", formatThread: unused },
    modelEnvResolver: { resolveForEvaluator: unused },
    langevalsClient: { evaluate },
    evaluators,
    workflowExecutor: { run: unused },
    judges: {
      judge: async (input) => {
        decisions.push(input);
        const verdicts = [{ questionId: "judge", probability: 0.9 }];
        return {
          outcome: "judged",
          judgement: { verdicts, inputTokens: 400, isTextTruncated: false },
          priceUsd: 0.0001,
        };
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    decisionModels: { resolveDecisionModel: async () => decisionModel },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    installEnvironment: {},
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      media,
      models: createApiFixture<ModelProviderApi>({
        judgeStructured,
        assertEvaluatorModelEnabled: async () => {},
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects,
      evaluators,
    }),
  });
  /** An evaluate API call: `placeholders` are the fields sent beside the ones every judge reads. */
  const judge = ({
    data,
    placeholders,
    prompt = "Is it fine?",
    model = MODEL,
    messages,
  }: {
    data: Record<string, unknown>;
    placeholders?: Record<string, unknown>;
    prompt?: string;
    model?: string;
    messages?: readonly { role: string; content: string }[];
  }) =>
    service.executeForData({
      projectId: PROJECT,
      evaluatorType: "langevals/llm_boolean",
      data: { type: "default", data, ...(placeholders ? { placeholders } : {}) },
      settings: { model, ...(messages ? { messages } : { prompt }) },
    });
  const judgeOnline = ({
    engine = PASS_FAIL,
    model = MODEL,
    contexts,
  }: {
    engine?: EvaluatorEngine;
    model?: string;
    contexts?: MappingState["mapping"][string];
  } = {}) =>
    service.execute({
      projectId: PROJECT,
      traceId: "trace-1",
      evaluatorType: "langevals/llm_boolean",
      settings: { model, prompt: "Is it fine?" },
      mappings: {
        mapping: {
          input: { source: "input" },
          output: { source: "output" },
          ...(contexts ? { contexts } : {}),
        },
        expansions: [],
      },
      monitor: { id: "monitor-1", isGuardrail: false, engine },
    });
  return { judge, judgeOnline, calls, opened, evaluate, decisions };
}

const CAT = pngOf("cat");
const DOG = pngOf("dog");
const VOICE = wavOf("voice");

describe("Feature: An LLM judge reads the images and audio it is asked about", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    /** @scenario "An input, output or context that is one image is sent as an image" */
    it.each([
      ["an input as a data URI", { input: dataUriOf(CAT) }],
      ["an output at an address", { output: "https://acme.test/cat.png?size=2" }],
      ["an address with parameters", { output: "https://acme.test/cat.png;size=2" }],
      ["an address with a ; in a folder", { output: "https://acme.test/a;b/cat.png" }],
      ["an output as markdown", { output: "![a cat](https://acme.test/cat.png?size=2)" }],
      ["a context", { contexts: JSON.stringify([dataUriOf(CAT)]) }],
    ])("sends %s as an image the text names", async (_name, data) => {
      const links = {
        "https://acme.test/cat.png?size=2": CAT,
        "https://acme.test/cat.png;size=2": CAT,
        "https://acme.test/a;b/cat.png": CAT,
      };
      const { judge, calls, evaluate } = project({ links });

      const result = await judge({ data });

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(filesOf(calls[0])).toEqual([["image", base64Of(CAT)]]);
      expect(textOf(calls[0])).toContain("[image 1]");
      expect(textOf(calls[0])).not.toContain("acme.test");
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "An input, output or context that is one image is sent as an image" */
    it("keeps a text that only mentions an image address as text", async () => {
      const { judge, calls } = project();
      const output = "Your label is at https://acme.test/label.png until Friday.";

      await judge({ data: { output } });

      expect(filesOf(calls[0])).toEqual([]);
      expect(textOf(calls[0])).toContain(output);
    });

    /** @scenario "Two images in different variables both reach the judge" */
    it("sends the images of two variables in the order the judge reads them", async () => {
      const stored = { "project-1/cat": CAT, "project-1/dog": DOG };
      const { judge, calls } = project({ stored });

      await judge({
        data: { output: "/api/files/project-1/dog" },
        placeholders: { reference: "/api/files/project-1/cat" },
        prompt: "Does {{output}} show the animal of {{reference}}?",
      });

      expect(filesOf(calls[0])).toEqual([
        ["image", base64Of(DOG)],
        ["image", base64Of(CAT)],
      ]);
      expect(textOf(calls[0])).toContain("Does [image 1] show the animal of [image 2]?");
    });

    /** @scenario "Two images in different variables both reach the judge" */
    it("sends the images with the last user turn of a judge written as messages", async () => {
      const { judge, calls } = project();
      const messages = [
        { role: "user", content: "You check pictures of animals." },
        { role: "assistant", content: "Ready." },
        { role: "user", content: "Does {{output}} match {{input}}?" },
      ];

      await judge({ data: { input: dataUriOf(CAT), output: dataUriOf(DOG) }, messages });

      const [first, ...rest] = (calls[0]?.messages ?? []).filter(({ role }) => role === "user");
      expect(JSON.stringify(first)).not.toContain('"image"');
      expect(filesOf({ ...calls[0]!, messages: rest })).toHaveLength(2);
      expect(textOf(calls[0])).toContain("Does [image 2] match [image 1]?");
    });

    /** @scenario "Media inside a message is taken out of the text" */
    it("sends the files of a chat message once each and keeps its words", async () => {
      const { judge, calls } = project();
      const picture = { type: "image_url", image_url: { url: dataUriOf(CAT) } };
      const input = JSON.stringify([
        {
          role: "user",
          content: [
            { type: "text", text: "Is this animal the one you hear?" },
            picture,
            { type: "input_audio", input_audio: { data: base64Of(VOICE), format: "wav" } },
            picture,
          ],
        },
      ]);

      await judge({ data: { input, output: "Yes." } });

      expect(filesOf(calls[0])).toEqual([
        ["image", base64Of(CAT)],
        ["audio", base64Of(VOICE)],
      ]);
      expect(textOf(calls[0])).toContain("Is this animal the one you hear?");
      expect(textOf(calls[0])).toContain("[audio 1]");
      expect(textOf(calls[0])).not.toContain(base64Of(CAT));
      expect(textOf(calls[0])).not.toContain(base64Of(VOICE).slice(0, 60));
    });

    /** @scenario "A file reference inside a readable trace is sent" */
    it("sends the stored image a readable trace names", async () => {
      const { judge, calls } = project({ stored: { "project-1/cat": CAT } });
      const trace = [
        '- user: {"type":"image","source":"/api/files/project-1/cat"} what is it?',
        "- assistant: a cat, see /api/files/project-1/cat",
      ].join("\n");

      await judge({
        data: { output: "a cat" },
        placeholders: { trace },
        prompt: "Judge {{trace}}",
      });

      expect(filesOf(calls[0])).toEqual([["image", base64Of(CAT)]]);
      expect(textOf(calls[0])).toContain("a cat, see [image 1]");
      expect(textOf(calls[0])).not.toContain("/api/files/");
    });

    /** @scenario "Media the captured input and output leave out is added from the trace" */
    it("adds the files of the trace to the captured text they belong to", async () => {
      const { judgeOnline, calls } = project({
        trace: { spans: spansWithFiles(), metadata: { note: "Ordered twice." } },
      });

      await judgeOnline({ contexts: { source: "metadata", key: "note" } });

      const labels = partsOf(calls[0]).flatMap((part) =>
        part.type === "text" && part.text.endsWith(":") ? [part.text] : [],
      );
      expect(labels).toEqual(["[image 1] in the input:", "[audio 1] in the output:"]);
      expect(filesOf(calls[0])).toEqual([
        ["image", base64Of(CAT)],
        ["audio", base64Of(VOICE)],
      ]);
      expect(textOf(calls[0])).toContain("Ordered twice.");
    });
  });

  describe("given files in several places", () => {
    /** @scenario "A run reads only its own project's files" */
    it("never opens a file of another project and names the output it skipped", async () => {
      const { judge, calls, opened } = project({ stored: { "project-2/cat": CAT } });

      const result = await judge({ data: { output: "/api/files/project-2/cat" } });

      expect(opened).toEqual([]);
      expect(calls).toEqual([]);
      expect(result).toMatchObject({
        status: "skipped",
        details: expect.stringMatching(/The output cannot be judged: .* not available/),
      });
    });

    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it.each([
      ["not available", undefined],
      ["of type text/html", { mediaType: "text/html", bytes: Buffer.from("<html></html>") }],
    ])("names an address that is %s", async (reason, answer) => {
      const url = "https://acme.test/cat.png";
      const { judge, calls } = project({ links: answer ? { [url]: answer } : {} });

      const result = await judge({ data: { output: url } });

      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "skipped" });
      expect(result.details).toContain(`The output cannot be judged: its image is ${reason}`);
    });
  });

  describe("given a judge model that does not read everything", () => {
    /** @scenario "A model that cannot read an image refuses by name" */
    it("refuses an image by the model's name, and langevals is not asked", async () => {
      const { judge, evaluate } = project({ reads: [] });

      const refused = judge({ data: { output: dataUriOf(CAT) } });

      await expect(refused).rejects.toMatchObject({
        code: "model_input_unsupported",
        meta: { model: MODEL, kinds: ["image"] },
      });
      expect(evaluate).not.toHaveBeenCalled();
    });

    /** @scenario "A model that cannot hear reads the text that stands for the audio" */
    it("asks again without the audio and says so to the judge and in the details", async () => {
      const { judgeOnline, calls } = project({
        reads: ["image"],
        trace: { spans: spansWithFiles({ asks: [] }) },
      });

      const result = await judgeOnline();

      expect(calls).toHaveLength(2);
      expect(filesOf(calls[1])).toEqual([]);
      expect(textOf(calls[1])).toContain("Listen to my answer.");
      expect(textOf(calls[1])).toContain("[audio not sent to the judge");
      expect(result.details).toContain(`"${MODEL}" does not read audio input`);
      expect(result.judgedOn).toBeUndefined();
    });

    /** @scenario "Audio with no text refuses by name" */
    it("refuses a clip with no text by the model's name", async () => {
      const { judge, calls } = project({ reads: ["image"] });

      await expect(judge({ data: { output: dataUriOf(VOICE) } })).rejects.toMatchObject({
        code: "model_input_unsupported",
        meta: { model: MODEL, kinds: ["audio"] },
      });
      expect(calls).toHaveLength(1);
    });
  });

  describe("given files over the limits", () => {
    /** @scenario "A field that is one file over the size limit is skipped by name" */
    it.each([
      ["10 MB", MODEL, 10_000_000],
      ["3.75 MB", "anthropic/claude-haiku-5-5", 3_750_000],
    ])("skips an image over %s for %s", async (limit, model, size) => {
      const { judge, calls } = project({ stored: { "project-1/big": pngOf("big", size) } });

      const result = await judge({ data: { output: "/api/files/project-1/big" }, model });

      expect(calls).toEqual([]);
      expect(result).toMatchObject({ status: "skipped", reason: "evaluator_input_too_large" });
      expect(result.details).toContain(`The output cannot be judged`);
      expect(result.details).toContain(`larger than the ${limit} limit`);
    });

    /** @scenario "Files over the limits beside other content are left out and said so" */
    it("sends the first files a call takes and counts the rest in the details", async () => {
      const ids = Array.from({ length: 10 }, (_, index) => `file-${index}`);
      const { judge, calls } = project({
        stored: Object.fromEntries(ids.map((id) => [`project-1/${id}`, pngOf(id)])),
      });
      const trace = ids.map((id) => `- saw /api/files/project-1/${id} today`).join("\n");

      const result = await judge({
        data: { output: "done" },
        placeholders: { trace },
        prompt: "Judge {{trace}}",
      });

      expect(filesOf(calls[0])).toHaveLength(8);
      expect(
        textOf(calls[0]).match(/not sent to the judge: over the limit of 8 files/g),
      ).toHaveLength(2);
      expect(result.details).toContain("The judge did not get 2 files in the trace");
    });
  });

  describe("given online evaluations judged on text, an image, and audio with an image", () => {
    /** @scenario "A run records what it was judged on" */
    it.each([
      ["text", []],
      ["image", spansWithFiles({ answers: [] })],
      ["audio", spansWithFiles()],
    ])("records %s", async (judgedOn, spans) => {
      const { judgeOnline } = project({ trace: { spans } });

      const result = await judgeOnline();

      const columns = onlineEvaluationResultColumns({
        evaluatorType: "langevals/llm_boolean",
        engine: PASS_FAIL,
        judged: true,
        threadId: undefined,
        judgedOn: result.judgedOn,
      });
      expect(columns.judgedOn).toBe(judgedOn);
    });

    /** @scenario "A run records what it was judged on" */
    it("answers an evaluate API call with no such field", async () => {
      const { judge } = project();

      const result = await judge({ data: { output: dataUriOf(CAT) } });

      expect(result).toMatchObject({ status: "processed" });
      expect(result).not.toHaveProperty("judgedOn");
    });
  });

  describe("given a judge on a decision model", () => {
    const DECISION: EvaluatorEngine = { kind: "decision", resultType: "pass_fail" };
    const own = (wire: "openai_decisions" | "gemini_decisions"): DecisionModelResolution => ({
      kind: "own",
      model: "acme/decision-1",
      wire,
      providerModel: "decision-1",
      endpoint: "https://decisions.test/v1",
      authHeader: "bearer",
      apiKey: "a-key",
    });

    /** @scenario "A decision model that reads text only refuses a file by name" */
    it.each<[string, DecisionModelResolution]>([
      ["LangWatch Evals (preview)", { kind: "langwatch" }],
      ["acme/decision-1", own("openai_decisions")],
    ])("skips a field that is one file, naming %s", async (name, decisionModel) => {
      const { judge, decisions } = project({ decisionModel });

      const result = await judge({
        data: { output: dataUriOf(CAT) },
        model: INSTANT_EVAL_JUDGE_MODEL_ID,
      });

      expect(decisions).toEqual([]);
      expect(result).toMatchObject({ status: "skipped" });
      expect(result.details).toContain(
        `The output cannot be judged: its image is not read by ${name}`,
      );
    });

    /** @scenario "A text-only decision model says which files it did not read" */
    it("judges the text and counts the files it did not read", async () => {
      const { judgeOnline, decisions } = project({
        trace: { spans: spansWithFiles({ answers: [] }) },
      });

      const result = await judgeOnline({ engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]).not.toHaveProperty("media");
      expect(decisions[0]?.text).toContain("What is on this picture?");
      expect(result.details).toContain("The judge did not get 1 image in the input");
      expect(result.judgedOn).toBeUndefined();
    });

    /** @scenario "Gemini Decision reads the media" */
    it("sends the text and the image to Gemini Decision", async () => {
      const { judgeOnline, decisions } = project({
        decisionModel: own("gemini_decisions"),
        trace: { spans: spansWithFiles({ answers: [] }) },
      });

      const result = await judgeOnline({ engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]?.media).toEqual([
        { type: "text", text: "[image 1] in the input:" },
        { type: "image", data: base64Of(CAT), mediaType: "image/png" },
      ]);
      expect(decisions[0]?.text).toContain("[image 1]");
      expect(result.judgedOn).toBe("image");
    });
  });
});

type FilePart = Record<string, string | Record<string, string>>;

/** A trace of one model call asked with an image and answered with a voice clip. */
function spansWithFiles({
  asks = [{ type: "image_url", image_url: { url: dataUriOf(CAT) } }],
  answers = [{ type: "input_audio", input_audio: { data: base64Of(VOICE), format: "wav" } }],
}: { asks?: FilePart[]; answers?: FilePart[] } = {}): Trace["spans"] {
  const messages = (role: string, text: string, files: FilePart[]) => ({
    type: "json" as const,
    value: [{ role, content: [{ type: "text", text }, ...files] }],
  });
  return [
    {
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      input: messages("user", "What is on this picture?", asks),
      output: messages("assistant", "Listen to my answer.", answers),
      timestamps: { started_at: 1, finished_at: 2 },
    },
  ];
}
