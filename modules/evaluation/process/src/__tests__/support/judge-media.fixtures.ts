/**
 * A project whose judges are asked about images and audio: the real execution over files held in
 * memory and a judge that refuses the kinds it does not read, as a provider does.
 * @see modules/evaluation/specs/judge-media.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import type { GuardrailCheckDirection } from "@langwatch/evaluation-contract";
import type { EvaluatorApi, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeCall } from "@langwatch/instant-eval-judge-contract";
import {
  type DecisionModelResolution,
  type JudgeContentPart,
  ModelInputUnsupportedError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { vi } from "vitest";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import type { LangevalsEvaluatorService } from "../../features/evaluators/services/langevals-evaluator.service.ts";
import { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationMonitorJudgmentsService } from "../../features/execution/services/evaluation-monitor-judgments.service.ts";
import { judgeFiles, type JudgeTestFile } from "./judge-files.fixtures.ts";

export const PROJECT = "project-1";
export const MODEL = "openai/gpt-6-luna";
export const PASS_FAIL: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };

/** An image told from another by its last bytes. */
export function pngOf(name: string, padding = 0): JudgeTestFile {
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    Buffer.alloc(padding),
    Buffer.from(name),
  ]);
  return { mediaType: "image/png", bytes };
}

/** One second of 16 kHz mono sound, its rate in the header. */
export function wavOf(
  name: string,
  { size = 32_044, bytesPerSecond = 32_000 }: { size?: number; bytesPerSecond?: number } = {},
): JudgeTestFile {
  const bytes = Buffer.alloc(size);
  bytes.write("RIFF", 0);
  bytes.write("WAVE", 8);
  bytes.writeUInt32LE(bytesPerSecond, 28);
  bytes.write(name, 44);
  return { mediaType: "audio/wav", bytes };
}

export const base64Of = ({ bytes }: JudgeTestFile) => Buffer.from(bytes).toString("base64");
export const dataUriOf = (file: JudgeTestFile) => `data:${file.mediaType};base64,${base64Of(file)}`;

type JudgeStructured = ModelProviderApi["judgeStructured"];
type JudgeCall = Parameters<JudgeStructured>[0];
type Reads = "image" | "audio";

export const partsOf = (call: JudgeCall | undefined): JudgeContentPart[] =>
  (call?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : content));
export const filesOf = (call: JudgeCall | undefined) =>
  partsOf(call).flatMap((part) => (part.type === "text" ? [] : [[part.type, part.data]]));
export const textOf = (call: JudgeCall | undefined) =>
  partsOf(call)
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

/** The real execution over a judge that refuses the kinds it does not read, as a provider does. */
export function project({
  stored = {},
  links = {},
  trace = {},
  reads = ["image", "audio"],
  decisionModel = { kind: "langwatch" },
  stalled = [],
  readTimeoutMs,
  isMediaOn = true,
  isBlocking = false,
  keepsVerdicts = false,
}: {
  stored?: Record<string, JudgeTestFile>;
  links?: Record<string, JudgeTestFile>;
  trace?: Partial<Trace>;
  reads?: readonly Reads[];
  decisionModel?: DecisionModelResolution;
  /** Stored files, as "project/id", whose bytes never arrive. */
  stalled?: readonly string[];
  readTimeoutMs?: number;
  /** Whether the project has release_online_evaluations_editor on. */
  isMediaOn?: boolean;
  /** Whether the project has release_guardrails_block_unjudged on. */
  isBlocking?: boolean;
  /** Whether a monitor's decision verdicts are kept and reused. */
  keepsVerdicts?: boolean;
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
  const media = judgeFiles({ stored, links, opened, stalled, readTimeoutMs });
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
    comparisons: createApiFixture(),
    editorFlag: { isOn: async () => isMediaOn },
    guardrailBlockFlag: { isOn: async () => isBlocking },
    isSaas: true,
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
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => decisionModel,
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: EvaluationMonitorJudgmentsService.create({
      results: MemoryEvaluationInstantEvalResultsChannel.create(),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => keepsVerdicts }),
    }),
    projects,
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      media,
      models: createApiFixture<ModelProviderApi>({
        judgeStructured,
        assertEvaluatorModelEnabled: async () => {},
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isMediaOn }),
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
    isGuardrail,
    guardrailDirection,
  }: {
    data: Record<string, unknown>;
    placeholders?: Record<string, unknown>;
    prompt?: string;
    model?: string;
    messages?: readonly { role: string; content: string }[];
    /** Called over REST or an SDK to block a request. */
    isGuardrail?: boolean;
    /** Checked by the gateway for a guardrail on a virtual key. */
    guardrailDirection?: GuardrailCheckDirection;
  }) =>
    service.executeForData({
      projectId: PROJECT,
      evaluatorType: "langevals/llm_boolean",
      data: { type: "default", data, ...(placeholders ? { placeholders } : {}) },
      settings: { model, ...(messages ? { messages } : { prompt }) },
      isGuardrail,
      guardrailDirection,
    });
  const judgeOnline = ({
    engine = PASS_FAIL,
    model = MODEL,
    prompt = "Is it fine?",
    contexts,
    ...selected
  }: {
    engine?: EvaluatorEngine;
    model?: string;
    prompt?: string;
    contexts?: MappingState["mapping"][string];
    /** The variables a statement selected, which are read in place of the mapping. */
    variables?: Record<string, unknown>;
    level?: "trace" | "thread";
  } = {}) =>
    service.execute({
      projectId: PROJECT,
      traceId: "trace-1",
      evaluatorType: "langevals/llm_boolean",
      settings: { model, prompt },
      mappings: {
        mapping: {
          input: { source: "input" },
          output: { source: "output" },
          ...(contexts ? { contexts } : {}),
        },
        expansions: [],
      },
      monitor: { id: "monitor-1", isGuardrail: false, engine },
      ...selected,
    });
  return { service, judge, judgeOnline, calls, opened, evaluate, decisions };
}

export const CAT = pngOf("cat");
export const DOG = pngOf("dog");
export const VOICE = wavOf("voice");

type FilePart = Record<string, string | Record<string, string>>;

/** A trace of one model call asked with an image and answered with a voice clip. */
export function spansWithFiles({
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
