/**
 * The server half of monitors.*: permissions and handlers per procedure.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { MonitorApi, monitorTrpc } from "@langwatch/monitor-contract";

import { monitorWriterOf } from "../rules/monitor-actor.rules.ts";

export const monitorTrpcTransport: TrpcRouterDeclaration<MonitorApi, typeof monitorTrpc> =
  defineTrpcRouter(MonitorApi, monitorTrpc)
    .procedure("getAllForProject")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.listForReaders({ projectId: input.projectId }))

    .procedure("getById")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.getForReaders(input))

    .procedure("isNameAvailable")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.isNameAvailable(input))

    .procedure("create")
    .spends()
    .runsCode()
    .withPermission("evaluations:create")
    .handle(({ app, input, actor }) => {
      const { settings: parameters, ...rest } = input;

      return app.create({ ...rest, parameters, ...monitorWriterOf(actor) });
    })

    .procedure("update")
    .spends()
    .runsCode()
    .withPermission("evaluations:update")
    .handle(({ app, input, actor }) => {
      const { settings: parameters, ...rest } = input;

      return app.update({ ...rest, parameters, ...monitorWriterOf(actor) });
    })

    .procedure("patch")
    .spends()
    .runsCode()
    .withPermission("evaluations:update")
    .handle(({ app, input, actor }) => app.patch({ ...input, ...monitorWriterOf(actor) }))

    .procedure("toggle")
    .spends()
    .runsCode()
    .withPermission("evaluations:update")
    .handle(({ app, input }) => app.toggle(input))

    .procedure("delete")
    .withPermission("evaluations:delete")
    .handle(({ app, input }) => app.delete(input))

    // The declared check covers the project being copied INTO; standing in the
    // project copied FROM is the application's second question.
    .procedure("copy")
    .spends()
    .runsCode()
    .withPermission("evaluations:manage")
    .handle(({ app, input, actor }) =>
      app.copy({
        monitorId: input.monitorId,
        sourceProjectId: input.sourceProjectId,
        targetProjectId: input.projectId,
        actor: { id: actor.id },
        ...monitorWriterOf(actor),
      }),
    )

    .procedure("describeQuery")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.describeQuery(input))

    .procedure("rewriteQuery")
    .spends()
    .withPermission("evaluations:manage")
    .handle(({ app, input }) => app.rewriteQuery(input))

    .procedure("applyTemplates")
    .spends()
    .runsCode()
    .withPermission("evaluations:create")
    .handle(({ app, input, actor }) => app.applyTemplates({ ...input, ...monitorWriterOf(actor) }))

    .procedure("templateSpanNames")
    .withPermission("evaluations:view")
    .handle(({ app, input }) => app.findTemplateSpanNames({ projectId: input.projectId }))

    // Written from what the project's traces say, so it takes the right to read them.
    .procedure("evaluatorSuggestions")
    .spends()
    .withPermission(["traces:view", "evaluations:manage"])
    .handle(({ app, input }) => app.findEvaluatorSuggestions({ projectId: input.projectId }))

    // Its amounts read null without `cost:view`.
    .procedure("getPiiCheckTerms")
    .withPermission("evaluations:view")
    .handle(({ app, input, actor }) =>
      app.getPiiCheckTerms({ projectId: input.projectId, viewer: { id: actor.id } }),
    )

    .procedure("acceptPiiChecksPrice")
    .withAudit({ target: "organization", via: "projectId" })
    .withPermission({ kind: "permission", permission: "organization:manage", via: "projectId" })
    .handle(async ({ app, input, actor }) => {
      await app.acceptPiiChecksPrice({ projectId: input.projectId, userId: actor.id });
      return { success: true };
    })
    .build();
