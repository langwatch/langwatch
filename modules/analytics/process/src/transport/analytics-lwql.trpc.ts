/**
 * The server half of `analytics.lwql.*`, what the Custom query page calls.
 * `analytics:view` is checked first and the rollout gate second, so a member who
 * may not touch the project never learns whether the experiment is on for it.
 * @see modules/analytics/specs/analytics-lwql-workbench.feature
 */
import {
  analyticsLwqlTrpc,
  LangWatchQLNotEnabledError,
  type LangWatchQLAvailability,
  type LangWatchQLCaller,
  type LangWatchQLExecuteInput,
  type LangWatchQLManagedPromptVersionFloor,
  type LangWatchQLProtections,
  type LangWatchQLReadableProject,
  type LangWatchQLQueryResult,
  type LangWatchQLSchema,
  type LangWatchQLSpanDataFloor,
  type LangWatchQLTimeWindow,
  type LangWatchQLValidationResult,
} from "@langwatch/analytics-contract";
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import type { Authorization } from "@langwatch/authorization";
import { moduleApi } from "@langwatch/module";

/**
 * What the workbench door reaches. The rollout gate and the caller resolution
 * are the process's: the flag store is a peer module, and the project's
 * LangWatchQL secret is read server-side and never leaves the handler.
 */
export interface AnalyticsLwqlApi {
  /** Whether this deployment has a LangWatchQL identity to run statements as. */
  isLangWatchQLAvailable(): boolean;
  /** The project's own rollout switch, read rather than enforced. */
  isWorkbenchEnabled(input: { projectId: string }): Promise<boolean>;
  /** Whether the Workbench is open to this project, and why not when it is not. */
  workbenchAvailability(input: { projectId: string }): Promise<LangWatchQLAvailability>;
  /** What this member may see of the project's content. */
  resolveProtections(input: {
    projectId: string;
    userId: string;
    authorization?: Authorization;
  }): Promise<LangWatchQLProtections>;
  /** The project identity a member's execution runs under, and its protections. */
  resolveRunCaller(input: {
    projectId: string;
    userId: string;
    authorization?: Authorization;
  }): Promise<Readonly<{ project: LangWatchQLCaller; protections: LangWatchQLProtections }>>;
  describeLangWatchQLSchema(input: {
    projectId: string;
    protections: LangWatchQLProtections;
  }): Promise<LangWatchQLSchema>;
  /** Where span_metrics' history starts: the span_analytics replay's recorded since. */
  spanDataFloor(): Promise<LangWatchQLSpanDataFloor>;
  /** Where LastUsedPromptVersionId is known from: the managed prompt version replay's state. */
  managedPromptVersionFloor(): Promise<LangWatchQLManagedPromptVersionFloor>;
  /** The organization's live projects this member holds `analytics:view` on. */
  listReadableProjects(input: {
    projectId: string;
    userId: string;
  }): Promise<LangWatchQLReadableProject[]>;
  /** The statement's refusals for this member with their positions; nothing is run. */
  diagnoseLangWatchQL(input: {
    projectId: string;
    userId: string;
    sql: string;
    parameters?: Readonly<Record<string, unknown>>;
    timeWindow?: LangWatchQLTimeWindow;
  }): Promise<LangWatchQLValidationResult>;
  /** Runs a statement for this door only: a failure is told by its text, then rethrown. */
  executeWorkbenchQuery(
    input: LangWatchQLExecuteInput & Readonly<{ authorization?: Authorization }>,
  ): Promise<LangWatchQLQueryResult>;
}

export const AnalyticsLwqlApi = moduleApi<AnalyticsLwqlApi>()("analytics");

/** The rollout gate, chained AFTER the permission check on every route but one. */
async function assertWorkbenchEnabled(app: AnalyticsLwqlApi, projectId: string): Promise<void> {
  if (await app.isWorkbenchEnabled({ projectId })) return;

  throw new LangWatchQLNotEnabledError();
}

export const analyticsLwqlTrpcTransport: TrpcRouterDeclaration<
  AnalyticsLwqlApi,
  typeof analyticsLwqlTrpc
> = defineTrpcRouter(AnalyticsLwqlApi, analyticsLwqlTrpc)
  .procedure("availability")
  .withPermission("analytics:view")
  .handle(({ app, input }) => app.workbenchAvailability({ projectId: input.projectId }))

  .procedure("schema")
  .withPermission("analytics:view")
  .handle(async ({ app, input, actor, authorization }) => {
    await assertWorkbenchEnabled(app, input.projectId);

    return app.describeLangWatchQLSchema({
      projectId: input.projectId,
      protections: await app.resolveProtections({
        projectId: input.projectId,
        userId: actor.id,
        authorization,
      }),
    });
  })

  .procedure("validate")
  .withPermission("analytics:view")
  .handle(async ({ app, input, actor }) => {
    await assertWorkbenchEnabled(app, input.projectId);

    return app.diagnoseLangWatchQL({
      projectId: input.projectId,
      userId: actor.id,
      sql: input.sql,
      ...(input.parameters ? { parameters: input.parameters } : {}),
      ...(input.timeWindow ? { timeWindow: input.timeWindow } : {}),
    });
  })

  // No rollout gate: dashboards read it, and the floor names no project data.
  .procedure("spanDataFloor")
  .withPermission("analytics:view")
  .handle(({ app }) => app.spanDataFloor())

  // No rollout gate, as for spanDataFloor: dashboards read it, and it names no project data.
  .procedure("managedPromptVersionFloor")
  .withPermission("analytics:view")
  .handle(({ app }) => app.managedPromptVersionFloor())

  .procedure("readableProjects")
  .withPermission("analytics:view")
  .handle(async ({ app, input, actor }) => ({
    projects: await app.listReadableProjects({ projectId: input.projectId, userId: actor.id }),
  }))

  .procedure("query")
  .withPermission("analytics:view")
  .handle(async ({ app, input, actor, authorization, signal }) => {
    await assertWorkbenchEnabled(app, input.projectId);

    const { project, protections } = await app.resolveRunCaller({
      projectId: input.projectId,
      userId: actor.id,
      authorization,
    });

    return app.executeWorkbenchQuery({
      project,
      protections,
      authorization,
      sql: input.sql,
      ...(input.parameters ? { parameters: input.parameters } : {}),
      ...(input.timeWindow ? { timeWindow: input.timeWindow } : {}),
      ...(input.granularitySeconds === undefined
        ? {}
        : { granularitySeconds: input.granularitySeconds }),
      ...(input.sources === undefined ? {} : { sources: input.sources }),
      ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
      ...(input.projects === undefined ? {} : { projects: input.projects, userId: actor.id }),
      ...(signal ? { signal } : {}),
      telemetry: input.telemetry
        ? { caller: "dashboard_widget", ...input.telemetry }
        : { caller: "workbench" },
    });
  })
  .build();
