import {
  type Annotation,
  type AnnotationApi,
  AnnotationNotFoundError,
} from "@langwatch/annotation-contract";
import type {
  EvaluationRunData,
  ReviewBatchItem,
  TraceEvaluationData,
} from "@langwatch/evaluation-contract";
import {
  type Evaluator,
  type EvaluatorApi,
  EvaluatorVersionNotFoundError,
  type JudgeExample,
} from "@langwatch/evaluator-contract";
import { type MonitorApi, MonitorNotFoundError } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import type { EvaluationBatchWindowRepository } from "../../../../repositories/evaluation-batch-window.repository.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { MemoryEvaluationReviewBatchRepository } from "../../../../repositories/memory/memory.evaluation-review-batch.repository.ts";
import type {
  OnlineEvaluationResultsRepository,
  OnlineEvaluationReviewSampleQuery,
} from "../../../../repositories/online-evaluation-results.repository.ts";
import type { EvaluationService } from "../../../../services/evaluation.service.ts";
import { EvaluationCorrectionService } from "../evaluation-correction.service.ts";
import { EvaluationExampleFollowService } from "../evaluation-example-follow.service.ts";
import { EvaluationReviewBatchService } from "../evaluation-review-batch.service.ts";
import { EvaluatorCorrectionListService } from "../evaluator-correction-list.service.ts";

export const PROJECT_ID = "project-review";
export const MONITOR_ID = "monitor-review";
export const ANN = { id: "user-ann" };
export const BEN = { id: "user-ben" };
export const NOW = "2026-12-20T12:00:00.000Z";

export function judgeEvaluator(overrides: Record<string, unknown> = {}) {
  return {
    id: "evaluator-judge",
    projectId: PROJECT_ID,
    config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Is it kind?" } },
    engine: { kind: "llm_judge", resultType: "pass_fail" },
    ...overrides,
  };
}

export function runOf(overrides: Partial<EvaluationRunData> = {}): EvaluationRunData {
  return {
    evaluationId: "evaluation-1",
    evaluatorId: MONITOR_ID,
    evaluatorType: "langevals/llm_boolean",
    traceId: "trace-1",
    status: "processed",
    passed: true,
    score: null,
    label: null,
    details: "It reads kind.",
    ...overrides,
  } as EvaluationRunData;
}

export function itemsOf(count: number): ReviewBatchItem[] {
  return Array.from({ length: count }, (_, index) => ({
    evaluationId: `evaluation-${index + 1}`,
    traceId: `trace-${index + 1}`,
    passed: true,
    score: null,
    label: null,
  }));
}

type Annotated = Pick<Annotation, "id" | "projectId" | "traceId" | "comment"> &
  Pick<Annotation, "anchorKind" | "anchorId" | "correction" | "userId" | "scoreOptions">;

/** The annotation module as reviews use it: one stored list. */
function annotationStore() {
  const stored: Annotated[] = [];
  const byId = (id: string) => {
    const found = stored.find((annotation) => annotation.id === id);
    if (!found) throw new AnnotationNotFoundError(id);
    return found;
  };
  const api = createApiFixture<AnnotationApi>({
    list: async ({ traceIds, isCorrection, limit }) =>
      (isCorrection
        ? stored.filter(({ correction }) => correction).toReversed()
        : stored.filter(({ traceId }) => traceIds?.includes(traceId))
      ).slice(0, limit) as Annotation[],
    getById: async ({ id }) => byId(id) as Annotation,
    createReview: async ({ actorId, comment, correction, anchorKind, anchorId, ...input }) => {
      const created: Annotated = {
        id: `annotation-${stored.length + 1}`,
        projectId: input.projectId,
        traceId: input.traceId,
        comment: comment ?? "",
        correction: correction ?? null,
        anchorKind: anchorKind ?? null,
        anchorId: anchorId ?? null,
        userId: actorId,
        scoreOptions: input.scoreOptions,
      };
      stored.push(created);
      return created as Annotation;
    },
    delete: async ({ id }) => {
      const [gone] = stored.splice(stored.indexOf(byId(id)), 1);
      return gone as Annotation;
    },
    updateReview: async ({ id, comment, correction }) =>
      Object.assign(byId(id), { comment, correction }) as Annotation,
  });
  return { api, stored };
}

type Setup = {
  runs?: EvaluationRunData[];
  evaluator?: Record<string, unknown> | null;
  label?: string | null;
  editorOn?: boolean;
  readsContent?: boolean;
  /** Whether the person may see tool calls, which a judged text can quote. */
  readsTools?: boolean;
  /** Attributes a rule restricts from the reader. */
  hiddenAttributes?: string[];
  /** Whether an example cannot be brought in line with its correction right now. */
  followFails?: boolean;
  sample?: ReviewBatchItem[];
  /** The version the online evaluation runs. */
  runningVersion?: number;
  /** The latest version, where a label holds the online evaluation on another. */
  latest?: Record<string, unknown>;
  /** The evaluator at older versions, by number. */
  versions?: Record<number, Record<string, unknown>>;
  /** The stored results and windows a batch samples, in place of `sample`. */
  stored?: {
    results: Pick<OnlineEvaluationResultsRepository, "findReviewSample">;
    windows: Pick<EvaluationBatchWindowRepository, "findUnits">;
  };
};

export function setUpReviews({
  runs = [runOf()],
  evaluator = judgeEvaluator(),
  label = null,
  editorOn = true,
  readsContent = true,
  readsTools = true,
  hiddenAttributes = [],
  followFails = false,
  sample = itemsOf(40),
  runningVersion = 3,
  latest,
  versions = {},
  stored,
}: Setup = {}) {
  const annotations = annotationStore();
  const held: JudgeExample[] = [];
  /** What reached the judges from a changed or deleted correction. */
  const followed: unknown[] = [];
  const sampled: OnlineEvaluationReviewSampleQuery[] = [];
  const monitor = buildMonitor({
    id: MONITOR_ID,
    projectId: PROJECT_ID,
    evaluator,
    evaluatorLabel: label,
  });
  const monitors = createApiFixture<MonitorApi>({
    getById: async ({ id }) => {
      if (id !== MONITOR_ID) throw new MonitorNotFoundError(id);
      return monitor;
    },
    findByEvaluator: async ({ evaluatorId }) =>
      evaluatorId === monitor.evaluator?.id ? [{ id: MONITOR_ID, name: monitor.name }] : [],
  });
  const evaluators = createApiFixture<EvaluatorApi>({
    addJudgeExample: async ({ example }) => {
      held.push(example);
      return { examples: [...held], version: 4 };
    },
    followJudgeExample: async ({ annotationId, correction, caller }) => {
      if (followFails) throw new Error("The evaluators could not be read");
      followed.push({ annotationId, correction, caller });
    },
    removeJudgeExample: async ({ annotationId }) => {
      const left = held.filter((example) => example.annotationId !== annotationId);
      held.splice(0, held.length, ...left);
      return { examples: left, version: 5 };
    },
    atLabelOrLatest: async (input) =>
      input.label === null && latest
        ? ({ ...input.evaluator, ...latest } as Evaluator)
        : { ...input.evaluator, version: runningVersion },
    getById: async ({ id, version }) => {
      const found = version === undefined ? undefined : versions[version];
      if (!found) throw new EvaluatorVersionNotFoundError({ evaluatorId: id, version });
      return { ...found, version } as Awaited<ReturnType<EvaluatorApi["getById"]>>;
    },
  });
  const traces = createApiFixture<TraceApi>({
    resolveViewerProtections: async () => ({
      canSeeCosts: true,
      canSeeCapturedInput: readsContent,
      canSeeCapturedOutput: readsContent,
      contentCategories: {
        input: { canSee: readsContent, restrictVisibleTo: null },
        output: { canSee: readsContent, restrictVisibleTo: null },
        system: { canSee: true, restrictVisibleTo: null },
        tools: { canSee: readsTools, restrictVisibleTo: null },
      },
      hiddenAttributes: hiddenAttributes.map((pattern) => ({ pattern, visibleTo: "Admins" })),
    }),
  });
  const names = new Map([
    [ANN.id, "Ann"],
    [BEN.id, "Ben"],
  ]);
  const examples = EvaluationExampleFollowService.create({
    annotations: annotations.api,
    evaluators,
  });
  const editorFlag = { isOnStrictly: async () => editorOn };
  const users = createApiFixture<UserApi>({
    getProfiles: (async ({ userIds }: { userIds: string[] }) =>
      userIds.map((id) => ({ id, name: names.get(id) ?? null }))) as UserApi["getProfiles"],
  });
  /** The stored results' reads fail while this is set. */
  const outage = { isOn: false };
  const findRunsOfTraces: EvaluationService["findRunsOfTraces"] = async (read) => {
    if (outage.isOn) throw new Error("The results could not be read");
    return runs
      .filter(({ traceId }) => traceId !== null && read.traceIds.includes(traceId))
      .map(({ inputs, ...run }): TraceEvaluationData => ({
        ...run,
        ...(read.withInputs ? { inputs } : {}),
        timestamps: { scheduledAt: null, startedAt: null, completedAt: null },
      }));
  };
  const batches = EvaluationReviewBatchService.create({
    batches: MemoryEvaluationReviewBatchRepository.create(),
    examples,
    results: stored?.results ?? {
      findReviewSample: async (query) => {
        sampled.push(query);
        return sample.slice(0, query.limit);
      },
    },
    runs: { findRunsOfTraces },
    windows: stored?.windows ?? MemoryEvaluationBatchWindowRepository.create(),
    monitors,
    evaluators,
    users,
    traces,
    annotations: annotations.api,
    editorFlag,
    now: () => Temporal.Instant.from(NOW),
  });
  const corrections = EvaluationCorrectionService.create({
    runs: {
      findRunByEvaluationId: async ({ evaluationId }) =>
        runs.find((run) => run.evaluationId === evaluationId) ?? null,
      resolveRunInputs: async () => ({ output: "Try looking harder.", contexts: ["Our policy"] }),
    },
    annotations: annotations.api,
    monitors,
    evaluators,
    traces,
    users,
    batches,
    examples,
    editorFlag,
  });
  const correctionLists = EvaluatorCorrectionListService.create({
    runs: {
      findRunsOfTraces,
      readStoredInputs: async ({ inputs }) => inputs ?? {},
    },
    annotations: annotations.api,
    monitors,
    traces,
    editorFlag,
  });
  return {
    batches,
    corrections,
    correctionLists,
    examples,
    annotations: annotations.stored,
    annotationApi: annotations.api,
    held,
    followed,
    sampled,
    outage,
  };
}
