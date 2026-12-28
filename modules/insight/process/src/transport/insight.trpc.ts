/**
 * The server half of `insights.*`. Every procedure takes `analytics:view`; each that starts Langy
 * work (a daily run, a card's action or comment) takes `langy:create` too. Each answers for the
 * caller, or the team's feed and reactions. Each write is refused on an aggregate (ADR-177, 8).
 */
import {
  defineMiddlewareContext,
  defineTrpcRouter,
  type TrpcHandlerActor,
  type TrpcRouterDeclaration,
} from "@langwatch/api/trpc";
import { InsightApi, type InsightClicker, insightTrpc } from "@langwatch/insight-contract";
import { z } from "zod";

/** The signed-in person, bound by the process under this name for every namespace. */
const sessionPersonContext = defineMiddlewareContext(
  "organizationSessionPerson",
  z.object({ name: z.string().nullable(), email: z.string().nullable() }).nullable(),
);

function clickerOf(
  actor: TrpcHandlerActor,
  person: z.infer<typeof sessionPersonContext.schema>,
): InsightClicker {
  return { userId: actor.id, name: person?.name ?? null, email: person?.email ?? null };
}

export const insightTrpcTransport: TrpcRouterDeclaration<InsightApi, typeof insightTrpc> =
  defineTrpcRouter(InsightApi, insightTrpc)
    .procedure("getAll")
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) =>
      app.findInsights({ projectId: input.projectId, userId: actor.id }),
    )

    .procedure("getTeam")
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) =>
      app.findTeamInsights({ projectId: input.projectId, userId: actor.id }),
    )

    .procedure("file")
    .refusedOnAggregate()
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.fileInsight({ ...input, userId: actor.id }))

    .procedure("markSeen")
    .refusedOnAggregate()
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.markInsightsSeen({ ...input, userId: actor.id }))

    .procedure("archive")
    .refusedOnAggregate()
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.archiveInsight({ ...input, userId: actor.id }))

    .procedure("keep")
    .refusedOnAggregate()
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.keepInsight({ ...input, userId: actor.id }))

    // A click posts the stored prompt to Langy as the clicker: a Langy turn, so langy:create.
    .procedure("runAction")
    .spends()
    .refusedOnAggregate()
    .withMiddlewareContext(sessionPersonContext)
    .withPermission(["analytics:view", "langy:create"])
    .handle(({ app, input, actor }, person) =>
      app.runInsightAction({ ...input, userId: actor.id, clicker: clickerOf(actor, person) }),
    )

    .procedure("comment")
    .spends()
    .refusedOnAggregate()
    .withMiddlewareContext(sessionPersonContext)
    .withPermission(["analytics:view", "langy:create"])
    .handle(({ app, input, actor }, person) =>
      app.commentOnInsight({ ...input, userId: actor.id, clicker: clickerOf(actor, person) }),
    )

    .procedure("postpone")
    .refusedOnAggregate()
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.postponeInsight({ ...input, userId: actor.id }))

    // The team's reactions, asked about the team rather than for the caller's own inbox.
    .procedure("getReactions")
    .withPermission("analytics:view")
    .handle(({ app, input }) => app.getReactions(input))

    .procedure("getBoardDailyRun")
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.getDailyRunSetting({ ...input, userId: actor.id }))

    .procedure("getDailyRuns")
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) =>
      app.findDailyRunSettings({ projectId: input.projectId, userId: actor.id }),
    )

    // Each run is a Langy turn paid for in LLM calls, so turning one on also asks langy:create.
    .procedure("configureBoardDailyRun")
    .spends()
    .refusedOnAggregate()
    .withPermission(["analytics:view", "langy:create"])
    .handle(({ app, input, actor }) => app.configureDailyRun({ ...input, userId: actor.id }))

    .procedure("turnOffBoardDailyRun")
    .refusedOnAggregate()
    .withPermission("analytics:view")
    .handle(({ app, input, actor }) => app.turnOffDailyRun({ ...input, userId: actor.id }))

    // The same run the schedule asks for, so it files into the same inbox; refused unless on.
    .procedure("runBoardDailyRunNow")
    .spends()
    .refusedOnAggregate()
    .withPermission(["analytics:view", "langy:create"])
    .handle(({ app, input, actor }) => app.runDailyRunNow({ ...input, userId: actor.id }))
    .build();
