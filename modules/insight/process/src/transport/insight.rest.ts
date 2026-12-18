/**
 * `/api/insights`: an outside agent reads its person's own insights with their API key. Insights
 * are per person, so a key that stands for nobody is refused; another person's insight answers
 * as one the project does not have.
 * @see modules/insight/specs/insight-feed-card-actions.feature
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
    description: "Get one of the key owner's own insights by its ID",
    errors: [
      ...REFUSALS,
      { status: 404, description: "No insight of the key owner's has this ID in the project" },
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
  .build();
