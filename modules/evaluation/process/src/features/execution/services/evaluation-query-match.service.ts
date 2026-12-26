import type { MappingState } from "@langwatch/dataset-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  holdsQueryOnlyPrecondition,
  monitorRunsAfterOf,
  readsConversationsView,
  runsAtConversationLevel,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import { BACKFILL_CHANGED_SKIP } from "../../../rules/evaluation-backfill.rules.ts";
import { BATCH_SKIP } from "../../../rules/evaluation-batch.rules.ts";
import {
  asConversationEnd,
  conversationEndCheckOf,
  CONVERSATION_SKIP,
  isQuietEnd,
} from "../../../rules/evaluation-conversation.rules.ts";
import {
  DEPENDENT_SKIP,
  withUpstreamVariables,
} from "../../../rules/evaluation-dependent.rules.ts";
import {
  deterministicQueueingOf,
  DETERMINISTIC_SKIP,
  runsQueryEngine,
} from "../../../rules/evaluation-deterministic.rules.ts";
import {
  MICROBATCH_SKIP,
  preconditionsReadContent,
  runsOnMicrobatch,
} from "../../../rules/evaluation-microbatch.rules.ts";
import {
  arrivingTracePlan,
  QUERY_MATCH_SKIP,
  type ArrivingTracePlan,
} from "../../../rules/evaluation-query-match.rules.ts";
import { buildTraceEvaluationFields } from "../../../rules/evaluation-trace-fields.rules.ts";
import type { EvaluationMicrobatchFlagService } from "../../microbatch/services/evaluation-microbatch-flag.service.ts";
import type { EvaluationMicrobatchQueueService } from "../../microbatch/services/evaluation-microbatch-queue.service.ts";
import type { EvaluationConversationMarkService } from "./evaluation-conversation-mark.service.ts";
import { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";

/**
 * Whether the plan decided: no, so the preconditions do; judge it, with the micro-batch's
 * variables when it carried them; skip it quietly, and why; or skip it with a reported result.
 */
export type EvaluationQueryMatch =
  | Readonly<{ kind: "preconditions" }>
  | Readonly<{
      kind: "matched";
      mappings: MappingState | null;
      variables?: Readonly<Record<string, unknown>> | null;
    }>
  | Readonly<{ kind: "unmatched"; reason: string }>
  | Readonly<{ kind: "skipped"; reason: string }>;

type EvaluationQueryMatchDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  traces: Pick<TraceApi, "findSummary" | "getEvaluationMatchSpans" | "matchesFilterQuery">;
  /** Absent, a micro-batch plan judges nothing on arrival; present, it queues it. ADR-246. */
  microbatch?: Readonly<{
    flag: Pick<EvaluationMicrobatchFlagService, "isOn">;
    queue: Pick<EvaluationMicrobatchQueueService, "enqueue">;
  }>;
  /** Absent, a matched conversation end is judged without its mark; present, judged once. */
  conversationMarks?: Pick<EvaluationConversationMarkService, "claim">;
}>;

const PRECONDITIONS: EvaluationQueryMatch = { kind: "preconditions" };

/** One command's read of the micro-batch flag: asked at most once, then the same answer. */
export type MicrobatchFlagRead = Readonly<{ isOn: () => Promise<boolean> }>;

/** A micro-batch monitor reading another evaluation's result waits for it to land (ADR-254). */
function awaitsUpstream(monitor: MonitorWithEvaluator): boolean {
  return runsOnMicrobatch(monitor) && monitorRunsAfterOf(monitor.matchPlan).length > 0;
}

/**
 * Behind release_online_evaluations_editor, a trace-level monitor with a query is judged when
 * its stored match plan holds on the settled trace. Reads stay on the one trace and tenant.
 * @see modules/evaluation/specs/online-evaluation-trace-matching.feature
 */
export class EvaluationQueryMatchService {
  static create(deps: EvaluationQueryMatchDeps): EvaluationQueryMatchService {
    return new EvaluationQueryMatchService(deps, EvaluationEditorFlagService.create(deps));
  }

  private constructor(
    private readonly deps: EvaluationQueryMatchDeps,
    private readonly editorFlag: EvaluationEditorFlagService,
  ) {}

  async decide(input: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    /** The revision that judges a micro-batch match, when it is not the monitor as saved now. */
    judgedBy?: MonitorWithEvaluator;
    /** The command's flag read, shared with its sampling decision; else read here. */
    microbatchFlag?: MicrobatchFlagRead;
  }): Promise<EvaluationQueryMatch> {
    const { data, monitor, judgedBy = monitor } = input;
    const flag = input.microbatchFlag ?? this.microbatchFlagFor({ projectId: data.tenantId });
    if (data.backfill) return this.decideBackfilled({ data, monitor });
    if (data.batch || data.microbatch) {
      return this.decideCarried({ data, monitor, judgedBy, flag });
    }
    if (awaitsUpstream(monitor) && (await flag.isOn())) {
      return { kind: "unmatched", reason: DEPENDENT_SKIP.awaitsUpstream };
    }
    if (monitor.level === "thread" && monitor.query) {
      return this.decideConversation({ data, monitor, flag });
    }
    // A conversation check sent under an earlier conversation query never runs another path.
    if (data.conversation) {
      return { kind: "unmatched", reason: CONVERSATION_SKIP.arrivalMoved };
    }
    if (runsQueryEngine(monitor)) return this.decideDeterministic({ data, monitor, flag });
    if (!monitor.query || !monitor.matchPlan || monitor.level !== "trace") return PRECONDITIONS;
    if (!(await this.editorFlag.isOn(data.tenantId))) return PRECONDITIONS;
    const plan = arrivingTracePlan(monitor.matchPlan);
    if (plan.kind === "streaming") return this.matchSettledTrace({ data, plan });
    if (runsOnMicrobatch(monitor) && (await flag.isOn())) {
      await this.deps.microbatch?.queue.enqueue(data);
      return { kind: "unmatched", reason: QUERY_MATCH_SKIP.queued };
    }
    return { kind: "unmatched", reason: plan.reason };
  }

  /**
   * A deterministic evaluation reads its column from ClickHouse, so it is only ever queued for the
   * micro-batch; with either flag off, or no query at trace level, it judges nothing (ADR-247).
   */
  private async decideDeterministic({
    data,
    monitor,
    flag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    flag: MicrobatchFlagRead;
  }): Promise<EvaluationQueryMatch> {
    const queueing = deterministicQueueingOf(monitor);
    if (queueing.kind === "dropped") return { kind: "unmatched", reason: queueing.reason };
    if (!(await this.editorFlag.isOn(data.tenantId))) {
      return { kind: "unmatched", reason: DETERMINISTIC_SKIP.editorOff };
    }
    if (!(await flag.isOn())) {
      return { kind: "unmatched", reason: DETERMINISTIC_SKIP.needsMicrobatch };
    }
    await this.deps.microbatch?.queue.enqueue(data);
    return { kind: "unmatched", reason: QUERY_MATCH_SKIP.queued };
  }

  /**
   * A conversation-level monitor with a query: its quiet end and its arrivals queue for the
   * micro-batch, which checks the end and the query. Without the flag the thread path runs as
   * before, and a check sent beside the thread command is dropped. ADR-260.
   */
  private async decideConversation({
    data,
    monitor,
    flag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    flag: MicrobatchFlagRead;
  }): Promise<EvaluationQueryMatch> {
    if (!(await flag.isOn()) || !this.deps.microbatch) {
      return data.conversation
        ? { kind: "unmatched", reason: CONVERSATION_SKIP.arrivalWithoutEditor }
        : PRECONDITIONS;
    }
    if (!runsAtConversationLevel(monitor) || !readsConversationsView(monitor.query)) {
      return { kind: "unmatched", reason: CONVERSATION_SKIP.oldQuery };
    }
    if (!data.threadId) return { kind: "unmatched", reason: CONVERSATION_SKIP.noConversation };
    if (isQuietEnd(data)) {
      const { queue } = this.deps.microbatch;
      return this.queueQuietEnd({ data, threadId: data.threadId, monitor, queue });
    }
    if (!conversationEndCheckOf(monitor.endRule).endsOnArrival) {
      return { kind: "unmatched", reason: CONVERSATION_SKIP.quietOnly };
    }
    await this.deps.microbatch.queue.enqueue({ ...data, conversation: { stage: "arrival" } });
    return { kind: "unmatched", reason: CONVERSATION_SKIP.arrivalQueued };
  }

  /**
   * Queues a quiet end. A full queue never holds it: the debounced thread command judges it itself,
   * while a per-trace end check drops, as does a query the thread path cannot judge (ADR-274).
   */
  private async queueQuietEnd({
    data,
    threadId,
    monitor,
    queue,
  }: {
    data: ExecuteEvaluationCommandData;
    threadId: string;
    monitor: MonitorWithEvaluator;
    queue: Pick<EvaluationMicrobatchQueueService, "enqueue">;
  }): Promise<EvaluationQueryMatch> {
    const queued = await queue.enqueue(asConversationEnd(data));
    if (queued !== "full") return { kind: "unmatched", reason: CONVERSATION_SKIP.endQueued };
    if (data.conversation || holdsQueryOnlyPrecondition(monitor.preconditions)) {
      return { kind: "unmatched", reason: CONVERSATION_SKIP.queueFull };
    }
    if (!(await this.claimsEnd({ data, threadId }))) {
      return { kind: "unmatched", reason: CONVERSATION_SKIP.judged };
    }
    return PRECONDITIONS;
  }

  /**
   * A conversation end the micro-batch matched: judged with the variables its row selected, once
   * per end trace, unless the monitor as saved now no longer runs at conversation level.
   */
  private async decideConversationEnd({
    data,
    monitor,
    flag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    flag: MicrobatchFlagRead;
  }): Promise<EvaluationQueryMatch> {
    const { microbatch, threadId } = data;
    const runs =
      runsAtConversationLevel(monitor) &&
      readsConversationsView(monitor.query) &&
      (await flag.isOn());
    if (!microbatch || !runs) {
      // A quiet end was the thread command; when the thread path runs again it judges it (ADR-274).
      if (!(await this.takesThreadPath({ data, monitor, flag }))) {
        return { kind: "unmatched", reason: MICROBATCH_SKIP.moved };
      }
      if (threadId && !(await this.claimsEnd({ data, threadId }))) {
        return { kind: "unmatched", reason: CONVERSATION_SKIP.judged };
      }
      return PRECONDITIONS;
    }
    if (!threadId) return { kind: "unmatched", reason: CONVERSATION_SKIP.noConversation };
    if (microbatch.isOversized) return { kind: "skipped", reason: MICROBATCH_SKIP.oversized };
    if (!(await this.claimsEnd({ data, threadId }))) {
      return { kind: "unmatched", reason: CONVERSATION_SKIP.judged };
    }
    return { kind: "matched", mappings: null, variables: microbatch.variables };
  }

  /** Whether this command holds the end's judged mark: the same end is judged once. */
  private async claimsEnd({
    data,
    threadId,
  }: {
    data: ExecuteEvaluationCommandData;
    threadId: string;
  }): Promise<boolean> {
    return (await this.deps.conversationMarks?.claim({ ...data, threadId })) ?? true;
  }

  /** Whether the thread command a quiet end came from would now run the thread path itself. */
  private async takesThreadPath({
    data,
    monitor,
    flag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    flag: MicrobatchFlagRead;
  }): Promise<boolean> {
    if (monitor.level !== "thread" || !isQuietEnd(data)) return false;
    return !monitor.query || !this.deps.microbatch || !(await flag.isOn());
  }

  /** Whether this run takes the conversation path, so sampling keys on the conversation. */
  async samplesByConversation({
    data,
    monitor,
    microbatchFlag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    /** The command's flag read, shared with its routing decision; else read here. */
    microbatchFlag?: MicrobatchFlagRead;
  }): Promise<boolean> {
    if (!data.threadId || !runsAtConversationLevel(monitor)) return false;
    if (!readsConversationsView(monitor.query)) return false;
    return (microbatchFlag ?? this.microbatchFlagFor({ projectId: data.tenantId })).isOn();
  }

  /**
   * What the preconditions read and the run does not carry, from the trace summary, as the settle
   * trigger reads it for a direct run: a queued run lacks its input and output, a backfill's all.
   */
  async withTraceContent({
    data,
    preconditions,
  }: {
    data: ExecuteEvaluationCommandData;
    preconditions: unknown;
  }): Promise<ExecuteEvaluationCommandData> {
    const isCarried = data.computedInput !== undefined || data.computedOutput !== undefined;
    const isRead = data.backfill
      ? Array.isArray(preconditions) && preconditions.length > 0
      : data.microbatch && !isCarried && preconditionsReadContent(preconditions);
    if (!isRead) return data;
    const summary = await this.deps.traces.findSummary({
      projectId: data.tenantId,
      traceId: data.traceId,
      occurredAtMs: data.occurredAt,
    });
    if (data.backfill) return summary ? { ...buildTraceEvaluationFields(summary), ...data } : data;
    return {
      ...data,
      computedInput: summary?.computedInput ?? undefined,
      computedOutput: summary?.computedOutput ?? undefined,
    };
  }

  /** A flag read for one command, so its sampling and its routing see the same answer. */
  microbatchFlagFor({ projectId }: { projectId: string }): MicrobatchFlagRead {
    let answer: Promise<boolean> | undefined;
    return {
      isOn: () => {
        answer ??= this.deps.microbatch?.flag.isOn(projectId) ?? Promise.resolve(false);
        return answer;
      },
    };
  }

  /** A run carrying what decides it: a batch item, a conversation end or a micro-batch match. */
  private decideCarried({
    data,
    monitor,
    judgedBy,
    flag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    judgedBy: MonitorWithEvaluator;
    flag: MicrobatchFlagRead;
  }): Promise<EvaluationQueryMatch> {
    if (data.batch) return this.decideBatchItem({ data, monitor, judgedBy });
    if (data.conversation?.stage === "ended") {
      return this.decideConversationEnd({ data, monitor, flag });
    }
    return this.decideMicrobatchMatch({ data, monitor, judgedBy, flag });
  }

  /**
   * A backfilled trace, matched when it was sent: judged unless the evaluation was saved, turned
   * off or given a new version since. It claims no conversation mark, so the live end is still
   * judged. ADR-277.
   */
  private decideBackfilled({
    data: { backfill, microbatch },
    monitor,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
  }): EvaluationQueryMatch {
    const isSame =
      monitor.enabled &&
      monitor.updatedAt.getTime() === backfill?.monitorRevision &&
      (monitor.evaluator?.version ?? null) === (microbatch?.evaluator?.version ?? null);
    if (!microbatch || !isSame) return { kind: "unmatched", reason: BACKFILL_CHANGED_SKIP };
    if (microbatch.isOversized) return { kind: "skipped", reason: MICROBATCH_SKIP.oversized };
    if (microbatch.variables) {
      return { kind: "matched", mappings: null, variables: microbatch.variables };
    }
    if (runsQueryEngine(monitor)) return { kind: "matched", mappings: null, variables: {} };
    const plan = monitor.matchPlan ? arrivingTracePlan(monitor.matchPlan) : null;
    return { kind: "matched", mappings: plan?.kind === "streaming" ? plan.mappings : null };
  }

  /**
   * A batch window's item: judged with the variables its page pass read, unless the monitor as
   * saved now left batch level or the editor flag is off (ADR-261).
   */
  private async decideBatchItem({
    data,
    monitor,
    judgedBy,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    judgedBy: MonitorWithEvaluator;
  }): Promise<EvaluationQueryMatch> {
    const { microbatch } = data;
    const runs =
      monitor.level === "batch" && !!monitor.query && (await this.editorFlag.isOn(data.tenantId));
    if (!microbatch || !runs) return { kind: "unmatched", reason: BATCH_SKIP.moved };
    if (microbatch.isOversized) return { kind: "skipped", reason: MICROBATCH_SKIP.oversized };
    const variables = microbatch.variables ?? (runsQueryEngine(judgedBy) ? {} : null);
    return { kind: "matched", mappings: null, variables };
  }

  /**
   * A trace the micro-batch matched: judged with the variables it carries, unless the monitor as
   * saved now moved off the micro-batch, or the variables were too large to carry.
   */
  private async decideMicrobatchMatch({
    data,
    monitor,
    judgedBy,
    flag,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    judgedBy: MonitorWithEvaluator;
    flag: MicrobatchFlagRead;
  }): Promise<EvaluationQueryMatch> {
    const { microbatch } = data;
    const runs = runsOnMicrobatch(monitor) && (await flag.isOn());
    if (!microbatch || !runs) return { kind: "unmatched", reason: MICROBATCH_SKIP.moved };
    if (microbatch.isOversized) return { kind: "skipped", reason: MICROBATCH_SKIP.oversized };
    // A query engine reads its column from the variables, so none selected is still variables.
    const selected = microbatch.variables ?? (runsQueryEngine(judgedBy) ? {} : null);
    const variables =
      selected === null
        ? null
        : withUpstreamVariables({ variables: selected, dependency: data.dependency });
    return { kind: "matched", mappings: null, variables };
  }

  private async matchSettledTrace({
    data,
    plan,
  }: {
    data: ExecuteEvaluationCommandData;
    plan: Extract<ArrivingTracePlan, { kind: "streaming" }>;
  }): Promise<EvaluationQueryMatch> {
    // An every-trace plan holds before the trace settles, as empty preconditions do. ADR-274.
    if (plan.filter === "" && !plan.readsSpans) return { kind: "matched", mappings: plan.mappings };
    const read = { tenantId: data.tenantId, traceId: data.traceId, occurredAtMs: data.occurredAt };
    const foldState = await this.deps.traces.findSummary({
      projectId: data.tenantId,
      traceId: data.traceId,
      occurredAtMs: data.occurredAt,
    });
    if (!foldState) return { kind: "unmatched", reason: QUERY_MATCH_SKIP.noTrace };
    const spanRead = plan.readsSpans ? await this.deps.traces.getEvaluationMatchSpans(read) : null;
    if (spanRead && !spanRead.complete) {
      return { kind: "unmatched", reason: QUERY_MATCH_SKIP.spansTruncated };
    }
    const matched = this.deps.traces.matchesFilterQuery({
      query: plan.filter,
      foldState,
      evaluations: null,
      events: null,
      spans: spanRead?.spans ?? null,
    });
    return matched
      ? { kind: "matched", mappings: plan.mappings }
      : { kind: "unmatched", reason: QUERY_MATCH_SKIP.noMatch };
  }
}
