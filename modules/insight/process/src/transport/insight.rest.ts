/**
 * `/api/insights`: an outside agent lists its person's own insights, and reads one of them or a
 * team insight by id, with their API key: one that stands for nobody is refused, and another
 * person's insight answers as unknown. Any key with `analytics:view` reads a team's reactions.
 * @see modules/insight/specs/insight-team-feed.feature
 */
import {
  defineRestRouter,
  MANAGEMENT_API_VERSION,
  projectRequestContext,
} from "@langwatch/api/rest";
import {
  InsightApi,
  insightEntrySchema,
  InsightPersonalKeyRequiredError,
  insightReactionsSchema,
  insightRestParamsSchema,
} from "@langwatch/insight-contract";

/** The person the key stands for: insights have no reader without one. */
function readerOf({ viewerUserId }: { viewerUserId: string | null }): string {
  if (viewerUserId === null) throw new InsightPersonalKeyRequiredError();
  return viewerUserId;
}

const REFUSALS = [
  { status: 403, description: "The key belongs to no person, or insight actions are off" },
];

export const insightRest = defineRestRouter(InsightApi)
  .withNamespace("insights")
  .withVersion(MANAGEMENT_API_VERSION)

  .get("/", "getApiInsights")
  .withPermission("analytics:view")
  // An insight carries trace-derived text: its title, body, action prompts and draft.
  .servesContent()
  .withOutput(insightEntrySchema.array())
  .withDocs({
    tags: ["Insights"],
    description: "List the key owner's own insights in the project, newest first",
    errors: REFUSALS,
  })
  .withMiddlewareContext(projectRequestContext)
  .handle(async ({ app, scope }, project) =>
    app.listInsightsForAgent({ projectId: scope.id, userId: readerOf(project) }),
  )

  .get("/:insightId", "getApiInsightsById")
  .withParams(insightRestParamsSchema)
  .withPermission("analytics:view")
  // An insight carries trace-derived text: its title, body, action prompts and draft.
  .servesContent()
  .withOutput(insightEntrySchema)
  .withDocs({
    tags: ["Insights"],
    description:
      "Get one of the key owner's insights, or one of the project's team insights, by its ID",
    errors: [
      ...REFUSALS,
      {
        status: 404,
        description: "The project has no team insight or insight of the key owner's with this ID",
      },
    ],
  })
  .withMiddlewareContext(projectRequestContext)
  .handle(async ({ app, input, scope }, project) =>
    app.getInsightForAgent({
      projectId: scope.id,
      insightId: input.insightId,
      userId: readerOf(project),
    }),
  )

  .get("/:insightId/reactions", "getApiInsightsByIdReactions")
  .withParams(insightRestParamsSchema)
  .withPermission("analytics:view")
  .withOutput(insightReactionsSchema)
  .withDocs({
    tags: ["Insights"],
    description: "Get each member's reactions to one of the project's team insights",
    errors: [
      { status: 403, description: "The key lacks analytics:view, or insights are off" },
      { status: 404, description: "The project has no team insight with this ID" },
    ],
  })
  // No reader: the key asks about the team, so one that stands for no person is answered too.
  .handle(async ({ app, input, scope }) =>
    app.getInsightReactions({ projectId: scope.id, insightId: input.insightId }),
  )
  .build();
