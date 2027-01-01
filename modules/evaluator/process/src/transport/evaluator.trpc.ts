/**
 * The server half of `evaluators.*`: a permission and a handler per procedure
 * the contract already named. Names, kinds and schemas are not repeated here.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import {
  evaluatorTrpc,
  type EvaluatorApi,
  type EvaluatorApiUpdateInput,
  type EvaluatorCaller,
  type EvaluatorUpdateInput,
} from "@langwatch/evaluator-contract";
import { moduleApi } from "@langwatch/module";

import { evaluatorCallerOf } from "../rules/evaluator-version-caller.rules.ts";

/** What the evaluator browser door reaches: the evaluator application, and the studio switch. */
export interface EvaluatorBrowserApi {
  /** This module's own application, as the process composed it. */
  evaluators(): EvaluatorApi;
  /** Publishes a workflow as an evaluator, creating or renaming the evaluator that wraps it. */
  toggleSaveAsEvaluator(input: {
    workflowId: string;
    projectId: string;
    isEvaluator: boolean;
  }): Promise<void>;
  /** Clears a workflow's evaluator flag; a deployed evaluator needs the caller's deploy right. */
  disableAsEvaluator(input: {
    workflowId: string;
    projectId: string;
    caller?: EvaluatorCaller;
  }): Promise<void>;
}

export const EvaluatorBrowserApi = moduleApi<EvaluatorBrowserApi>()("evaluator");

/** An update as the application takes it: only what the member sent. */
function updateOf({
  input,
  caller,
}: {
  input: EvaluatorApiUpdateInput;
  caller: EvaluatorCaller;
}): EvaluatorUpdateInput {
  const { id, projectId, commitMessage, failOn, decisionAsks, examples } = input;
  const { name, type, config, workflowId } = input;
  return {
    id,
    projectId,
    caller,
    ...(commitMessage !== void 0 && { commitMessage }),
    ...(failOn !== void 0 && { failOn }),
    ...(decisionAsks !== void 0 && { decisionAsks }),
    ...(examples !== void 0 && { examples }),
    data: {
      ...(name !== void 0 && { name }),
      ...(type !== void 0 && { type }),
      ...(config !== void 0 && { config }),
      ...(workflowId !== void 0 && { workflowId }),
    },
  };
}

export const evaluatorTrpcTransport: TrpcRouterDeclaration<
  EvaluatorBrowserApi,
  typeof evaluatorTrpc
> = defineTrpcRouter(EvaluatorBrowserApi, evaluatorTrpc)
  .procedure("getAll")
  .withPermission("evaluations:view")
  .handle(async ({ app, input }) =>
    app.evaluators().getAllWithFields({ projectId: input.projectId }),
  )

  // Both reads answer `null` on the wire, which is what the drawer opens on
  // when the project no longer has the evaluator the URL names.
  .procedure("getById")
  .withPermission("evaluations:view")
  .handle(
    async ({ app, input }) =>
      (await app.evaluators().findByIdWithFields({ id: input.id, projectId: input.projectId })) ??
      null,
  )

  .procedure("getBySlug")
  .withPermission("evaluations:view")
  .handle(
    async ({ app, input }) =>
      (await app.evaluators().findBySlug({ slug: input.slug, projectId: input.projectId })) ?? null,
  )

  .procedure("detectedPiiBeforePrice")
  .withPermission("evaluations:view")
  .handle(({ app, input }) =>
    app.evaluators().detectedPiiBeforePayer({ evaluatorId: input.id, projectId: input.projectId }),
  )

  .procedure("listTemplates")
  .withPermission("evaluations:view")
  .handle(({ app, input }) => app.evaluators().listTemplates({ projectId: input.projectId }))

  .procedure("proposeTemplate")
  .spends()
  .withPermission("evaluations:manage")
  .handle(({ app, input }) => app.evaluators().proposeTemplate(input))
  .procedure("getCreationAllowance")
  .withPermission("evaluations:create")
  .handle(({ app, input }) => app.evaluators().getCreationAllowance({ projectId: input.projectId }))

  .procedure("create")
  .spends()
  .runsCode()
  .withPermission("evaluations:create", { via: "projectId" })
  .withPermissionWhenPresent({ permission: "annotations:view", field: "examples.add" })
  .handle(async ({ app, input, actor }) =>
    app.evaluators().create({
      caller: evaluatorCallerOf({ actor }),
      id: input.id,
      projectId: input.projectId,
      name: input.name,
      type: input.type,
      config: input.config,
      ...(input.workflowId !== void 0 && { workflowId: input.workflowId }),
      ...(input.failOn !== void 0 && { failOn: input.failOn }),
      ...(input.decisionAsks !== void 0 && { decisionAsks: input.decisionAsks }),
      ...(input.examples !== void 0 && { examples: input.examples }),
      ...(input.template !== void 0 && { template: input.template }),
    }),
  )

  .procedure("update")
  .spends()
  .runsCode()
  .withPermission("evaluations:update", { via: "projectId" })
  // A save reads each added correction again and answers with it.
  .withPermissionWhenPresent({ permission: "annotations:view", field: "examples.add" })
  .handle(async ({ app, input, actor }) =>
    app.evaluators().update(updateOf({ input, caller: evaluatorCallerOf({ actor }) })),
  )

  .procedure("checkUpdate")
  .withPermission("evaluations:update", { via: "projectId" })
  .withPermissionWhenPresent({ permission: "annotations:view", field: "examples.add" })
  .handle(async ({ app, input, actor }) =>
    app.evaluators().checkUpdate(updateOf({ input, caller: evaluatorCallerOf({ actor }) })),
  )

  // Moving the pin is an edit, and an update that changes workflowId moves it too.
  .procedure("useWorkflowVersion")
  .withPermission("evaluations:update")
  .handle(async ({ app, input, actor }) =>
    app.evaluators().useWorkflowVersion({
      id: input.id,
      projectId: input.projectId,
      ...(input.workflowVersionId ? { workflowVersionId: input.workflowVersionId } : {}),
      caller: evaluatorCallerOf({ actor }),
    }),
  )

  .procedure("followLatestWorkflowVersion")
  .withPermission("evaluations:update")
  .handle(async ({ app, input, actor }) =>
    app.evaluators().followLatestWorkflowVersion({
      id: input.id,
      projectId: input.projectId,
      caller: evaluatorCallerOf({ actor }),
    }),
  )

  .procedure("getRelatedEntities")
  .withPermission("evaluations:view")
  .handle(async ({ app, input }) =>
    app.evaluators().getRelatedEntities({ id: input.id, projectId: input.projectId }),
  )

  // Asked at the workflow's grain: whoever may archive a workflow sees what goes with it.
  .procedure("listByWorkflow")
  .withPermission("workflows:view")
  .handle(async ({ app, input }) =>
    (
      await app
        .evaluators()
        .listByWorkflow({ workflowId: input.workflowId, projectId: input.projectId })
    ).map(({ id, name }) => ({ id, name })),
  )

  .procedure("cascadeArchive")
  .withPermission("evaluations:manage")
  .handle(async ({ app, input, actor }) =>
    app.evaluators().cascadeArchive({
      id: input.id,
      projectId: input.projectId,
      caller: evaluatorCallerOf({ actor }),
    }),
  )

  .procedure("delete")
  .withPermission("evaluations:delete")
  .handle(async ({ app, input, actor }) =>
    app.evaluators().archive({
      id: input.id,
      projectId: input.projectId,
      caller: evaluatorCallerOf({ actor }),
    }),
  )

  .procedure("getWorkflowFields")
  .withPermission("evaluations:view")
  .handle(async ({ app, input }) =>
    app.evaluators().getWorkflowFields({ id: input.id, projectId: input.projectId }),
  )

  .procedure("getCopies")
  .withPermission("evaluations:view")
  .handle(async ({ app, actor, input }) =>
    app.evaluators().getCopies({
      evaluatorId: input.evaluatorId,
      projectId: input.projectId,
      actorId: actor.id,
    }),
  )

  .procedure("copy")
  .spends()
  .runsCode()
  .withPermission("evaluations:manage")
  .handle(async ({ app, actor, input }) =>
    app.evaluators().copy({
      evaluatorId: input.evaluatorId,
      projectId: input.projectId,
      sourceProjectId: input.sourceProjectId,
      newEvaluatorId: input.newEvaluatorId,
      actorId: actor.id,
    }),
  )

  .procedure("pushToCopies")
  .withPermission("evaluations:manage")
  .handle(async ({ app, actor, input }) =>
    app.evaluators().pushToCopies({
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      ...(input.copyIds !== void 0 && { copyIds: input.copyIds }),
      actorId: actor.id,
    }),
  )

  .procedure("syncFromSource")
  .withPermission("evaluations:manage")
  .handle(async ({ app, actor, input }) =>
    app.evaluators().syncFromSource({
      projectId: input.projectId,
      evaluatorId: input.evaluatorId,
      actorId: actor.id,
    }),
  )

  .procedure("getHistory")
  .withPermission("evaluations:view")
  .handle(async ({ app, input }) =>
    app.evaluators().getHistory({ evaluatorId: input.evaluatorId, projectId: input.projectId }),
  )

  /** Moved from `optimization.*` with its input, answer and permission (round 26, CD-2). */
  .procedure("disableAsEvaluator")
  .withPermission("workflows:update")
  .handle(async ({ app, input, actor }) => {
    await app.disableAsEvaluator({ ...input, caller: evaluatorCallerOf({ actor }) });

    return { success: true };
  })

  /** A workflow is an evaluator or a component, never both; the switch sets both flags. */
  .procedure("toggleSaveAsEvaluator")
  .runsCode()
  .withPermission("workflows:update")
  .handle(async ({ app, input }) => {
    await app.toggleSaveAsEvaluator(input);

    return { success: true };
  })

  .procedure("listVersions")
  .withPermission("evaluations:view")
  .handle(async ({ app, input }) => app.evaluators().listVersions(input))

  .procedure("assignLabel")
  .withPermission("evaluators:deploy")
  .handle(async ({ app, input, actor }) =>
    app.evaluators().assignLabel({ ...input, caller: evaluatorCallerOf({ actor }) }),
  )

  .procedure("removeLabel")
  .withPermission("evaluators:deploy")
  .handle(async ({ app, input }) => app.evaluators().removeLabel(input))
  .build();
