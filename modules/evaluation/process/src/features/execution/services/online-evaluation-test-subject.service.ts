import {
  type OnlineEvaluationTestInput,
  OnlineEvaluationTestQueryMissingError,
  onlineEvaluationTestInputSchema,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { ValidationError } from "@langwatch/handled-error";
import {
  type MonitorApi,
  type MonitorWithEvaluator,
  withoutQueryOnlyPrecondition,
} from "@langwatch/monitor-contract";

import type {
  ConfiguredJudge,
  EvaluationConfiguredJudgeService,
} from "../../../services/evaluation-configured-judge.service.ts";

type Draft = OnlineEvaluationTestInput["draft"];

const draftShape = onlineEvaluationTestInputSchema.shape.draft.shape;

/** What a request names to be tested: a saved evaluation, changes to it, or a new one. */
export type OnlineEvaluationTestSubject = Readonly<{
  monitorId?: string | undefined;
  query?: string | undefined;
  level?: Draft["level"] | undefined;
  schedule?: Draft["schedule"];
  preconditions?: Draft["preconditions"];
  evaluatorId?: string | undefined;
  evaluatorLabel?: string | undefined;
  evaluatorVersion?: number | undefined;
  evaluator?: Readonly<{ evaluatorType: string; settings: Record<string, unknown> }> | undefined;
}>;

/** The part of a draft its query and trigger decide. */
export type OnlineEvaluationTestScope = Pick<
  Draft,
  "level" | "query" | "schedule" | "preconditions" | "mappings"
>;

/** How the run judges, with what a person would call it. */
export type OnlineEvaluationTestJudge = ConfiguredJudge &
  Readonly<{
    /** The saved evaluator that judges, null for one the request or the evaluation describes. */
    evaluatorId: string | null;
    workflowId: string | null;
    workflowVersionId: string | null;
    name: string;
  }>;

type JudgedBy = Pick<MonitorWithEvaluator, "evaluator" | "checkType" | "parameters">;

type OnlineEvaluationTestSubjectDeps = Readonly<{
  monitors: Pick<MonitorApi, "getById">;
  evaluators: Pick<EvaluatorApi, "getById">;
  judges: Pick<EvaluationConfiguredJudgeService, "judgeOf">;
}>;

/**
 * Reads what a test over an API key names, a saved evaluation with its changes or a new one, as
 * the draft the page's test takes. Nothing of it is saved.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
export class OnlineEvaluationTestSubjectService {
  static create(deps: OnlineEvaluationTestSubjectDeps): OnlineEvaluationTestSubjectService {
    return new OnlineEvaluationTestSubjectService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationTestSubjectDeps) {}

  /** The saved evaluation the request names, if any; one of another project is not found. */
  async findSaved({
    projectId,
    subject,
  }: {
    projectId: string;
    subject: OnlineEvaluationTestSubject;
  }): Promise<MonitorWithEvaluator[]> {
    if (subject.monitorId === undefined) return [];
    return [await this.deps.monitors.getById({ projectId, id: subject.monitorId })];
  }

  /** The query, level, schedule and conditions sent, else the saved evaluation's. */
  scopeOf({
    subject,
    saved,
  }: {
    subject: OnlineEvaluationTestSubject;
    saved: MonitorWithEvaluator | undefined;
  }): OnlineEvaluationTestScope {
    const query = subject.query ?? saved?.query ?? undefined;
    if (query === undefined) throw new OnlineEvaluationTestQueryMissingError();
    const level = subject.level ?? draftShape.level.catch("trace").parse(saved?.level);
    const schedule = subject.schedule === undefined ? saved?.schedule : subject.schedule;
    if (level === "batch" && subject.preconditions !== undefined) {
      assertNoConditions(subject.preconditions);
    }
    const [kept] = findKeptPreconditions(saved);
    const preconditions = subject.preconditions ?? kept;
    return {
      query,
      level: level === "thread" ? "conversation" : level,
      ...(schedule == null ? {} : { schedule }),
      ...(preconditions === undefined ? {} : { preconditions }),
      ...(saved === undefined ? {} : { mappings: saved.mappings }),
    };
  }

  /** The judge sent, else the saved evaluation's own at the version it runs now. */
  async judgeOf({
    projectId,
    subject,
    saved,
  }: {
    projectId: string;
    subject: OnlineEvaluationTestSubject;
    saved: MonitorWithEvaluator | undefined;
  }): Promise<OnlineEvaluationTestJudge> {
    const judgedBy = await this.judgedBy({ projectId, subject, saved });
    const judge = await this.deps.judges.judgeOf(judgedBy);
    const { evaluator } = judgedBy;
    return {
      ...judge,
      evaluatorId: evaluator?.id ?? null,
      workflowId: evaluator?.workflowId ?? null,
      workflowVersionId: evaluator?.workflowVersionId ?? null,
      name: evaluator?.name ?? judge.resolved.evaluatorType,
    };
  }

  private async judgedBy({
    projectId,
    subject: { evaluator: inline, evaluatorId, evaluatorLabel, evaluatorVersion },
    saved,
  }: {
    projectId: string;
    subject: OnlineEvaluationTestSubject;
    saved: MonitorWithEvaluator | undefined;
  }): Promise<JudgedBy> {
    if (inline !== undefined) return builtInJudge(inline);
    const picksVersion = evaluatorLabel !== undefined || evaluatorVersion !== undefined;
    const id = evaluatorId ?? (picksVersion ? saved?.evaluatorId : undefined);
    if (id == null) {
      if (picksVersion) {
        throw new ValidationError(
          "This online evaluation has no saved evaluator, so it has no label or version to pick. Send evaluatorId.",
        );
      }
      if (saved === undefined) throw new Error("The request names no evaluator to judge with");
      return saved;
    }
    const evaluator = await this.deps.evaluators.getById({
      id,
      projectId,
      ...(evaluatorLabel === undefined ? {} : { label: evaluatorLabel }),
      ...(evaluatorVersion === undefined ? {} : { version: evaluatorVersion }),
    });
    return { evaluator, checkType: evaluator.type, parameters: {} };
  }
}

/** A batch reads no conditions, so sent ones would let through what they were to leave out. */
function assertNoConditions(preconditions: NonNullable<Draft["preconditions"]>): void {
  if (preconditions.length === 0) return;
  throw new ValidationError(
    "Conditions are not read at batch level, so nothing was run. Put them in the query instead.",
  );
}

function builtInJudge({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Record<string, unknown>;
}): JudgedBy {
  return {
    evaluator: null,
    checkType: evaluatorType,
    parameters: settings as JudgedBy["parameters"],
  };
}

/**
 * The conditions a match of the saved evaluation still answers to, as its runs read them.
 * @throws when they are kept in a form its runs cannot read either, so no trace meets them
 */
function findKeptPreconditions(
  saved: MonitorWithEvaluator | undefined,
): NonNullable<Draft["preconditions"]>[] {
  if (saved?.preconditionsAfterQuery !== true) return [];
  const kept: unknown = withoutQueryOnlyPrecondition(saved.preconditions);
  if (kept == null) return [];
  const read = draftShape.preconditions.unwrap().safeParse(kept);
  if (read.success) return [read.data];
  throw new ValidationError(
    "The saved conditions of this online evaluation cannot be read, so no trace meets them. Send preconditions, or save the evaluation's conditions again.",
  );
}
