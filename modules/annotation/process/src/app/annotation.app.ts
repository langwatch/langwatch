import {
  ANNOTATION_KSUID_RESOURCE,
  AnnotationApi,
  AnnotationNotFoundError,
  AnnotationAnnotatorInvalidError,
  AnnotationAnnotatorReferenceInvalidError,
  AnnotationQueueMemberInvalidError,
  AnnotationScoreInvalidError,
  findAnnotationSuggestionTargets,
  withReadableAnnotationAnchor,
  type Annotation,
  type CreateAnnotationInput,
  type CreateUnattributedAnnotationInput,
  type ListProjectionAnnotationsInput,
  type UpdateAnnotationInput,
  type DeleteAnnotationInput,
  type AnnotationByIdInput,
  type ListAnnotationsInput,
  type ListAnnotationScoreNamesInput,
  type UpsertAnnotationScoreInput,
  type ListAnnotationScoresInput,
  type AnnotationScoreByIdInput,
  type ToggleAnnotationScoreInput,
  type AnnotationQueueConfiguration,
  type AnnotationQueueScope,
  type AnnotationQueueCaller,
  type QueueAnnotationTracesInput,
  type AnnotationReviewUpdateInput,
  type AnnotationReviewDeleteInput,
  type AnnotationReviewOptimizedQueuesInput,
  type AnnotationQueuePageItem,
  type AnnotationReviewQueueItem,
  type AnnotationReviewCreateInput,
  type AnnotationReviewSaved,
  type AnnotationSuggestionNotice,
  type AnnotationSuggestionSource,
  type AnnotationUsageCount,
  type AnnotationOptimizedQueues,
  type AnnotationQueueDetail,
  type AnnotationQueueItem,
  type AnnotationQueueItemWithTrace,
  type AnnotationQueueListEntry,
  type AnnotationQueueListedItem,
  type AnnotationQueuePendingCount,
  type AnnotationQueueRecord,
  type AnnotationQueueWalkStep,
  type AnnotationQueueWalkStepInput,
  type AnnotationScore,
  type AnnotationScoreName,
  type AnnotationWithFullUser,
  type AnnotationWithUserSummary,
  type ProjectionAnnotation,
} from "@langwatch/annotation-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import type { OwnEventStore } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  OrganizationApi,
  UserNotInOrganizationError,
  type User as OrganizationMember,
} from "@langwatch/organization-contract";
import { ProjectApi } from "@langwatch/project-contract";
import { fromDate, nowInstant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi, type UserFullProfile } from "@langwatch/user-contract";
import { z } from "zod";

import {
  buildAnnotationLifecyclePipeline,
  type AnnotationLifecyclePipeline,
} from "#eventing/annotation-lifecycle.pipeline";
import type { AnnotationQueueWalkScope } from "#repositories/annotation-queue-item.repository";
import type { AnnotationRepositories } from "#repositories/annotation.repositories";
import {
  AnnotationFactsService,
  type AnnotationLifecycleSenders,
} from "#services/annotation-facts.service";
import { AnnotationQueueService } from "#services/annotation-queue.service";
import { AnnotationScoreService } from "#services/annotation-score.service";
import { AnnotationTraceErasureService } from "#services/annotation-trace-erasure.service";
import { AnnotationService } from "#services/annotation.service";

/**
 * Everything the process hands this module, one member per key: repositories
 * the registry built, and peer applications read through their own tokens.
 * This list IS the member set; an unsuppliable member fails at the install call.
 */
type AnnotationSetup = Readonly<{
  repositories: AnnotationRepositories;
  dependencies: Readonly<{
    projects: ProjectApi;
    organizations: OrganizationApi;
    traces: TraceApi;
    users: UserApi;
    permissions: AuthzApi;
    /** The tier-effective bounds the queue reads clamp their take to. */
    entitlement: EntitlementApi;
  }>;
  config: undefined;
}>;
const logger = createLogger("langwatch:annotation:app");
/** Why a save left its suggestion out, in the words its author reads. */
const SUGGESTION_LEFT_OUT = {
  withheld: {
    code: "suggestion_not_saved_over_hidden_value",
    because: "it would change a value you can't see",
  },
  placeholder: {
    code: "suggestion_not_saved_over_hidden_value",
    because: "it holds a placeholder for a hidden value",
  },
  changed: {
    code: "suggestion_not_saved_correction_changed",
    because: "someone else changed the correction at the same time",
  },
} as const;

function noticeOfSuggestionLeftOut({
  field,
  reason,
}: {
  field: AnnotationSuggestionNotice["field"];
  reason: keyof typeof SUGGESTION_LEFT_OUT;
}): AnnotationSuggestionNotice {
  const { code, because } = SUGGESTION_LEFT_OUT[reason];
  return {
    code,
    field,
    message: `Your suggested ${field} was not saved, because ${because}. The rest of your annotation was saved.`,
  };
}

const annotatorReferenceSchema = z.string().transform((reference, context) => {
  if (reference.startsWith("queue-") && reference.length > 6) {
    return { type: "queue" as const, id: reference.slice(6) };
  }

  if (reference.startsWith("user-") && reference.length > 5) {
    return { type: "user" as const, id: reference.slice(5) };
  }

  context.addIssue({ code: "custom", message: "Invalid annotator" });

  return z.NEVER;
});

export class AnnotationModule implements AnnotationApi {
  static readonly contract = AnnotationApi;
  static readonly dependencies = {
    projects: ProjectApi,
    organizations: OrganizationApi,
    traces: TraceApi,
    users: UserApi,
    permissions: AuthzApi,
    entitlement: EntitlementApi,
  };

  #annotations: AnnotationService;
  #scores: AnnotationScoreService;
  #facts = AnnotationFactsService.create();
  readonly #lifecycle: AnnotationLifecyclePipeline;
  /** annotation_lifecycle's own event store, handed over when the pipeline is installed. */
  #eventStore: OwnEventStore | undefined;
  #queues: AnnotationQueueService;
  #count: AnnotationRepositories["count"];
  #projects: ProjectApi;
  #organizations: OrganizationApi;
  #users: UserApi;
  #traces: TraceApi;
  #permissions: AuthzApi;
  #entitlement: EntitlementApi;

  private constructor(
    repositories: AnnotationRepositories,
    dependencies: AnnotationSetup["dependencies"],
  ) {
    this.#annotations = AnnotationService.create({
      repository: repositories.annotations,
      facts: this.#facts,
    });
    this.#scores = AnnotationScoreService.create({
      repository: repositories.scores,
      facts: this.#facts,
    });

    this.#queues = AnnotationQueueService.create({
      queues: repositories.queues,
      items: repositories.queueItems,
    });

    const traceErasure = AnnotationTraceErasureService.create({
      annotations: repositories.annotations,
      queueItems: repositories.queueItems,
      events: () => this.#eventStore,
      record: (fact) => this.#facts.traceRowsErased(fact),
      recordFailed: (fact) => this.#facts.traceRowsEraseFailed(fact),
    });
    this.#lifecycle = buildAnnotationLifecyclePipeline({
      erasedTraces: dependencies.traces,
      eraseMarkedTraces: (delivery) => traceErasure.eraseMarkedTraces(delivery),
    });

    this.#count = repositories.count;
    this.#projects = dependencies.projects;
    this.#organizations = dependencies.organizations;
    this.#users = dependencies.users;
    this.#traces = dependencies.traces;
    this.#permissions = dependencies.permissions;
    this.#entitlement = dependencies.entitlement;
  }

  static create({ repositories, dependencies }: AnnotationSetup): AnnotationModule {
    return new AnnotationModule(repositories, dependencies);
  }

  /** The annotation_lifecycle pipeline this module registers, and the store its events live in. */
  lifecyclePipeline({
    eventStore,
  }: { eventStore?: OwnEventStore } = {}): AnnotationLifecyclePipeline {
    this.#eventStore = eventStore;
    return this.#lifecycle;
  }

  /** Binds the built lifecycle pipeline's own senders. */
  connectLifecycleCommands(commands: AnnotationLifecycleSenders): void {
    this.#facts.connect(commands);
  }

  create(input: CreateAnnotationInput): Promise<Annotation> {
    return this.#annotations.create(input);
  }

  async createUnattributed(input: CreateUnattributedAnnotationInput): Promise<Annotation> {
    const created = await this.#annotations.createUnattributed(input);

    await this.#recordMarkerBestEffort(created);

    return created;
  }

  update(input: UpdateAnnotationInput): Promise<Annotation> {
    return this.#annotations.update(input);
  }

  async delete(input: DeleteAnnotationInput): Promise<Annotation> {
    const deleted = await this.#annotations.delete(input);

    await this.#removeMarkerBestEffort(deleted);

    return deleted;
  }

  getById(input: AnnotationByIdInput): Promise<Annotation> {
    return this.#annotations.getById(input);
  }

  list(input: ListAnnotationsInput): Promise<Annotation[]> {
    return this.#annotations.list(input);
  }

  listForProjection(input: ListProjectionAnnotationsInput): Promise<ProjectionAnnotation[]> {
    return this.#annotations.listForProjection(input);
  }

  listScoreNames(input: ListAnnotationScoreNamesInput): Promise<AnnotationScoreName[]> {
    return this.#scores.listScoreNames(input);
  }

  upsertScore(input: UpsertAnnotationScoreInput): Promise<AnnotationScore> {
    return this.#scores.upsertScore(input);
  }

  listScores(input: ListAnnotationScoresInput): Promise<AnnotationScore[]> {
    return this.#scores.listScores(input);
  }

  getScore(input: AnnotationScoreByIdInput): Promise<AnnotationScore> {
    return this.#scores.getScore(input);
  }

  toggleScore(input: ToggleAnnotationScoreInput): Promise<AnnotationScore> {
    return this.#scores.toggleScore(input);
  }

  deleteScore(input: AnnotationScoreByIdInput): Promise<AnnotationScore> {
    return this.#scores.deleteScore(input);
  }

  async configure(input: AnnotationQueueConfiguration): Promise<AnnotationQueueRecord> {
    const organizationId = await this.#projects.getOrganizationId(input.projectId);
    const userIds = [...new Set(input.userIds)];
    const scoreTypeIds = [...new Set(input.scoreTypeIds)];

    const [, count] = await Promise.all([
      this.#assertOrganizationMembers(organizationId, userIds, AnnotationQueueMemberInvalidError),
      this.#scores.countAnnotationScores({ projectId: input.projectId, scoreTypeIds }),
    ]);

    if (count !== scoreTypeIds.length) throw new AnnotationScoreInvalidError();

    return this.#queues.configure(input);
  }
  listQueues(
    input: AnnotationQueueScope & Readonly<{ reachableOnly?: boolean; userId?: string }>,
  ): Promise<AnnotationQueueListEntry[]> {
    return this.#queues.listQueues(input);
  }

  async getQueue(
    input: AnnotationQueueScope & Readonly<{ slug?: string; queueId?: string }>,
  ): Promise<AnnotationQueueDetail> {
    const { members, ...scope } = await this.#getOrganizationScope(input);
    const queue = await this.#queues.getQueue({ ...input, ...scope });

    return this.#withMemberSummaries(queue, members);
  }

  async listQueueItems(input: AnnotationQueueScope): Promise<readonly AnnotationQueueListedItem[]> {
    const { members, ...scope } = await this.#getOrganizationScope(input);
    const items = await this.#queues.listQueueItems({ ...input, ...scope });

    return items.map((item) => this.#withQueueItemMemberSummaries(item, members));
  }

  countPendingItems(input: AnnotationQueueCaller): Promise<number> {
    return this.#queues.countPendingItems(input);
  }

  countAssignedItems(input: AnnotationQueueCaller): Promise<number> {
    return this.#queues.countAssignedItems(input);
  }

  async listMemberQueuePendingCounts(
    input: AnnotationQueueCaller,
  ): Promise<AnnotationQueuePendingCount[]> {
    return [...(await this.#queues.listMemberQueuePendingCounts(input))];
  }

  async deleteQueueItems(
    input: AnnotationQueueCaller & Readonly<{ queueItemIds: readonly string[] }>,
  ): Promise<number> {
    const { members: _members, ...scope } = await this.#getOrganizationScope(input);

    return this.#queues.deleteQueueItems({ ...input, ...scope });
  }

  async markQueueItemDone(
    input: AnnotationQueueCaller & Readonly<{ queueItemId: string }>,
  ): Promise<AnnotationQueueItem> {
    const { members: _members, ...scope } = await this.#getOrganizationScope(input);

    return this.#queues.markQueueItemDone({ ...input, ...scope });
  }

  async #getOrganizationScope({ projectId }: { projectId: string }) {
    const organizationId = await this.#projects.getOrganizationId(projectId);
    const members = await this.#organizations.getAllMembers({ organizationId });

    return {
      organizationId,
      organizationMemberIds: members.map((member) => member.id),
      members: new Map(members.map((member) => [member.id, member])),
    };
  }

  #memberSummary(
    user: { id: string; name: string | null; image: string | null },
    members: ReadonlyMap<string, OrganizationMember>,
  ) {
    const member = members.get(user.id);

    return member === void 0 ? user : { id: member.id, name: member.name, image: member.image };
  }

  #withMemberSummaries<
    T extends { members: { user: { id: string; name: string | null; image: string | null } }[] },
  >(queue: T, members: ReadonlyMap<string, OrganizationMember>): T {
    return {
      ...queue,
      members: queue.members.map(({ user }) => ({ user: this.#memberSummary(user, members) })),
    };
  }

  #withQueueItemMemberSummaries<
    T extends {
      user: { id: string; name: string | null; image: string | null } | null;
      createdByUser: { id: string; name: string | null; image: string | null } | null;
    },
  >(item: T, members: ReadonlyMap<string, OrganizationMember>): T {
    return {
      ...item,
      user: item.user === null ? null : this.#memberSummary(item.user, members),
      createdByUser:
        item.createdByUser === null ? null : this.#memberSummary(item.createdByUser, members),
    };
  }

  async #assertOrganizationMembers(
    organizationId: string,
    userIds: string[],
    InvalidMemberError:
      | typeof AnnotationQueueMemberInvalidError
      | typeof AnnotationAnnotatorInvalidError,
  ): Promise<void> {
    try {
      await this.#organizations.getOrganizationMembers({ organizationId, userIds });
    } catch (error) {
      if (error instanceof UserNotInOrganizationError) {
        throw new InvalidMemberError();
      }

      throw error;
    }
  }

  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<AnnotationUsageCount> {
    return this.#count.countUsage(input);
  }

  async queueTraces(
    input: QueueAnnotationTracesInput,
  ): Promise<Readonly<{ created: number; skipped: number }>> {
    const annotators = input.annotators.map((reference) => {
      const result = annotatorReferenceSchema.safeParse(reference);

      if (!result.success) {
        throw new AnnotationAnnotatorReferenceInvalidError(reference);
      }

      return result.data;
    });

    const queueIds = annotators.filter((item) => item.type === "queue").map((item) => item.id);
    const userIds = annotators.filter((item) => item.type === "user").map((item) => item.id);
    const organizationId = await this.#projects.getOrganizationId(input.projectId);

    const [queueCount] = await Promise.all([
      this.#queues.countQueues({ projectId: input.projectId, queueIds: [...new Set(queueIds)] }),
      this.#assertOrganizationMembers(
        organizationId,
        [...new Set(userIds)],
        AnnotationAnnotatorInvalidError,
      ),
    ]);

    if (queueCount !== new Set(queueIds).size) throw new AnnotationAnnotatorInvalidError();

    const candidates = [...new Set(input.traceIds.map((id) => id.trim()).filter(Boolean))];

    const existing = new Set(
      await this.#traces.findExistingTraceIds({ projectId: input.projectId, traceIds: candidates }),
    );

    const traceIds = candidates.filter((id) => existing.has(id));

    await this.#queues.createQueueItems({
      projectId: input.projectId,
      traceIds,
      queueIds,
      userIds,
      createdByUserId: input.userId,
    });

    return { created: traceIds.length, skipped: input.traceIds.length - traceIds.length };
  }

  async listWithFullUsers(input: ListAnnotationsInput): Promise<AnnotationWithFullUser[]> {
    const annotations = await this.list(input);
    const profiles = await this.#profilesFor(annotations);

    return annotations.map((annotation) => ({
      ...annotation,
      user: annotation.userId ? (profiles.get(annotation.userId) ?? null) : null,
    }));
  }

  async listWithUserSummaries(input: ListAnnotationsInput): Promise<AnnotationWithUserSummary[]> {
    const annotations = await this.listWithFullUsers(input);

    return annotations.map(({ user, ...annotation }) =>
      withReadableAnnotationAnchor({
        ...annotation,
        user: user ? { id: user.id, name: user.name, image: user.image } : null,
      }),
    );
  }

  async #profilesFor(annotations: readonly Annotation[]): Promise<Map<string, UserFullProfile>> {
    const userIds = [
      ...new Set(
        annotations.flatMap((annotation) =>
          annotation.userId === null ? [] : [annotation.userId],
        ),
      ),
    ];

    const profiles = await this.#users.getProfiles({ userIds });

    return new Map(profiles.map((profile) => [profile.id, profile]));
  }

  async createReview(input: AnnotationReviewCreateInput): Promise<AnnotationReviewSaved> {
    const suggestionNotice = await this.#syncTraceSuggestion(input);

    const created = await this.create({
      userId: input.actorId,
      id: input.id ?? generate(ANNOTATION_KSUID_RESOURCE).toString(),
      projectId: input.projectId,
      traceId: input.traceId,
      comment: input.comment ?? "",
      isThumbsUp: input.isThumbsUp ?? null,
      scoreOptions: input.scoreOptions,
      expectedOutput: suggestionNotice ? null : (input.expectedOutput ?? null),
      anchorKind: input.anchorKind,
      anchorId: input.anchorId,
      anchorPath: input.anchorPath,
      correction: input.correction,
    });

    await this.#recordMarkerBestEffort(created);

    return suggestionNotice ? { ...created, suggestionNotice } : created;
  }

  async updateReview(input: AnnotationReviewUpdateInput): Promise<AnnotationReviewSaved> {
    const existing = await this.getById({
      id: input.id,
      projectId: input.projectId,
    });

    if (existing.traceId !== input.traceId) {
      throw new AnnotationNotFoundError(input.id);
    }

    const suggestionNotice = await this.#syncTraceSuggestion(
      {
        ...input,
        anchorKind: existing.anchorKind,
        anchorId: existing.anchorId,
        anchorPath: existing.anchorPath,
      },
      existing.expectedOutput,
    );

    const updated = await this.update({
      id: input.id,
      projectId: input.projectId,
      traceId: input.traceId,
      comment: input.comment ?? "",
      isThumbsUp: input.isThumbsUp,
      scoreOptions: input.scoreOptions,
      expectedOutput: suggestionNotice ? void 0 : input.expectedOutput,
      correction: input.correction,
    });

    return suggestionNotice ? { ...updated, suggestionNotice } : updated;
  }

  async deleteReview(input: AnnotationReviewDeleteInput): Promise<Annotation> {
    return this.delete({
      id: input.annotationId,
      projectId: input.projectId,
    });
  }

  /** Answers a notice when Trace left the suggestion out: the annotation then leaves it out too. */
  async #syncTraceSuggestion(
    input: AnnotationSuggestionSource & { actorId: string; projectId: string; traceId: string },
    previousExpectedOutput?: string | null,
  ): Promise<AnnotationSuggestionNotice | undefined> {
    if (input.expectedOutput === void 0) return void 0;

    const next = input.expectedOutput ?? "";
    const previous = previousExpectedOutput ?? "";
    if (next === previous) return void 0;

    const [target] = findAnnotationSuggestionTargets(input);
    if (!target) return void 0;

    const mayUpdate = await this.#permissions.hasProjectPermission({
      userId: input.actorId,
      projectId: input.projectId,
      permission: "annotations:update",
    });

    const suggestion = {
      projectId: input.projectId,
      traceId: input.traceId,
      target,
      text: next,
      userId: input.actorId,
    };
    // Trace never stores this suggestion, so its text is checked before the annotation keeps it.
    if (!mayUpdate) {
      return (await this.#traces.isSuggestionTextWithheld(suggestion))
        ? noticeOfSuggestionLeftOut({ field: target.field, reason: "placeholder" })
        : void 0;
    }

    const { outcome } = await this.#traces.writeSuggestion(suggestion);
    return outcome === "written"
      ? void 0
      : noticeOfSuggestionLeftOut({ field: target.field, reason: outcome });
  }

  async #recordMarkerBestEffort(annotation: Annotation): Promise<void> {
    try {
      await this.#traces.recordAnnotation({
        tenantId: annotation.projectId,
        traceId: annotation.traceId,
        annotationId: annotation.id,
        occurredAt: nowInstant().epochMilliseconds,
      });
    } catch (error) {
      logger.error(
        { error, traceId: annotation.traceId, projectId: annotation.projectId },
        "Failed to sync annotation to ClickHouse",
      );
    }
  }

  async #removeMarkerBestEffort(annotation: Annotation): Promise<void> {
    try {
      await this.#traces.removeAnnotation({
        tenantId: annotation.projectId,
        traceId: annotation.traceId,
        annotationId: annotation.id,
        occurredAt: nowInstant().epochMilliseconds,
      });
    } catch (error) {
      logger.error(
        { error, traceId: annotation.traceId, projectId: annotation.projectId },
        "Failed to sync annotation removal to ClickHouse",
      );
    }
  }

  async listReviewQueueItems(
    input: AnnotationQueueCaller,
  ): Promise<AnnotationQueueItemWithTrace[]> {
    const queueItems = await this.listQueueItems(input);
    const traceIds = [...new Set(queueItems.map((item) => item.traceId))];

    const traces = await this.#traces.loadTraces({
      projectId: input.projectId,
      userId: input.userId,
      traceIds,
    });

    const traceMap = new Map(traces.map((trace) => [trace.trace_id, trace]));

    return queueItems.map((item) => ({ ...item, trace: traceMap.get(item.traceId) ?? null }));
  }

  async listOptimizedQueues(
    input: AnnotationReviewOptimizedQueuesInput,
  ): Promise<AnnotationOptimizedQueues> {
    const { members, ...scope } = await this.#getOrganizationScope(input);

    // The tier-effective take: the paged read clamps to the plan's page size,
    // and the all-items read — unbounded before — takes at most the plan's
    // queue bound. The repository's unbounded branch is never asked for more
    // than the tier allows.
    const allQueueItems = input.allQueueItems === true;

    const [pageSizeMax, queueTakeMax] = await Promise.all([
      this.#entitlement.requestBound({
        key: "annotationPageSizeMax",
        organizationId: scope.organizationId,
      }),
      this.#entitlement.requestBound({
        key: "annotationQueueTakeMax",
        organizationId: scope.organizationId,
      }),
    ]);

    const page = await this.#queues.listQueueItemsPage({
      ...scope,
      projectId: input.projectId,
      userId: input.userId,
      status: input.selectedAnnotations,
      queueId: input.queueId,
      ...(input.queueIds && input.queueIds.length > 0 ? { pickedQueueIds: input.queueIds } : {}),
      includeMemberQueues: input.showQueueAndUser === true,
      startDate: input.startDate ? fromDate(input.startDate) : void 0,
      endDate: input.endDate ? fromDate(input.endDate) : void 0,
      pageSize: allQueueItems ? queueTakeMax : Math.min(input.pageSize, pageSizeMax),
      pageOffset: allQueueItems ? 0 : input.pageOffset,
      allQueueItems: false,
    });

    const queueIds = [
      ...new Set(
        page.items.flatMap((item) =>
          item.annotationQueueId === null ? [] : [item.annotationQueueId],
        ),
      ),
    ];

    const queues = await this.#queues.listQueuesWithItems({
      projectId: input.projectId,
      ...scope,
      queueIds,
    });

    const itemsWithMembers = page.items.map((item) => {
      const withUsers = this.#withQueueItemMemberSummaries(item, members);

      return withUsers.annotationQueue === null
        ? withUsers
        : {
            ...withUsers,
            annotationQueue: this.#withMemberSummaries(withUsers.annotationQueue, members),
          };
    });

    const enrichedQueueItems = await this.#enrichQueueItems(input, itemsWithMembers);
    const enrichedById = new Map(enrichedQueueItems.map((item) => [item.id, item] as const));

    const processedQueues = queues.map((queue) => {
      const queueWithMembers = this.#withMemberSummaries(queue, members);

      return {
        ...queueWithMembers,
        AnnotationQueueItems: queueWithMembers.AnnotationQueueItems.flatMap((item) => {
          const enriched = enrichedById.get(item.id);

          return enriched === void 0 ? [] : [enriched];
        }),
      };
    });

    return {
      assignedQueueItems: enrichedQueueItems,
      queues: processedQueues,
      totalCount: page.totalCount,
    };
  }

  async getQueueWalkStep(input: AnnotationQueueWalkStepInput): Promise<AnnotationQueueWalkStep> {
    const { members, ...scope } = await this.#getOrganizationScope(input);
    const walkScope = { ...scope, projectId: input.projectId, userId: input.userId };

    const step = await this.#queues.getQueueWalkPosition({
      ...walkScope,
      ...(input.queueItemId === void 0 ? {} : { queueItemId: input.queueItemId }),
    });

    if (step.item === void 0) {
      return {
        item: null,
        position: 0,
        total: step.total,
        previousItemId: null,
        nextItemId: null,
        queueFinished: true,
      };
    }

    const withUsers = this.#withQueueItemMemberSummaries(step.item, members);
    const [item] = await this.#enrichQueueItems(input, [
      withUsers.annotationQueue === null
        ? withUsers
        : {
            ...withUsers,
            annotationQueue: this.#withMemberSummaries(withUsers.annotationQueue, members),
          },
    ]);

    return {
      item: item ?? null,
      position: step.position,
      total: step.total,
      previousItemId: step.previousItemId,
      nextItemId: step.nextItemId,
      queueFinished: item?.trace ? false : await this.#noReadableWalkItemsLeft(step, walkScope),
    };
  }

  /** Only a queue that fits the lookahead window can be judged to hold nothing readable. */
  async #noReadableWalkItemsLeft(
    step: Readonly<{ withinLookahead: boolean }>,
    walkScope: AnnotationQueueWalkScope,
  ): Promise<boolean> {
    if (!step.withinLookahead) return false;

    const traceIds = await this.#queues.findQueueWalkLookaheadTraceIds(walkScope);
    if (traceIds.length === 0) return true;

    const existing = await this.#traces.findExistingTraceIds({
      projectId: walkScope.projectId,
      traceIds,
    });

    return existing.length === 0;
  }

  async #enrichQueueItems(
    input: AnnotationQueueCaller,
    queueItems: readonly AnnotationQueuePageItem[],
  ): Promise<AnnotationReviewQueueItem[]> {
    const traceIds = [...new Set(queueItems.map((item) => item.traceId))];

    const annotationsWithUsers = await this.listWithFullUsers({
      projectId: input.projectId,
      traceIds,
      anchor: "all",
      order: "desc",
    });

    const traces = await this.#traces.loadTraces({
      projectId: input.projectId,
      userId: input.userId,
      traceIds,
    });

    const traceMap = new Map(traces.map((trace) => [trace.trace_id, trace]));
    const annotationMap = new Map<string, typeof annotationsWithUsers>();

    for (const annotation of annotationsWithUsers) {
      const existing = annotationMap.get(annotation.traceId);

      if (existing) {
        existing.push(annotation);
      } else {
        annotationMap.set(annotation.traceId, [annotation]);
      }
    }

    return queueItems.map((item) => {
      const annotations = annotationMap.get(item.traceId) ?? [];

      return {
        ...item,
        trace: traceMap.get(item.traceId) ?? null,
        annotations,
        scoreOptions: annotations.flatMap((annotation) =>
          annotation.scoreOptions ? Object.keys(annotation.scoreOptions) : [],
        ),
      };
    });
  }
}
