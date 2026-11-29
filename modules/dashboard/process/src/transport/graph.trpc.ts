import { filterFieldsEnum } from "@langwatch/analytics-contract";
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
/**
 * The server half of `graphs.*`: a permission and a handler per procedure the
 * contract already named. The alert a card's bell renders arrives from the
 * application with its provider secrets already stripped.
 */
import type { Trigger } from "@langwatch/automation-contract";
import { DashboardApi, graphTrpc, type Graph } from "@langwatch/dashboard-contract";

import { readGraphAlert } from "../rules/graph-alert.rules.ts";

const alertOf = (trigger: Trigger | undefined) => {
  const reading = trigger === undefined ? undefined : readGraphAlert(trigger);
  return reading?.kind === "complete" ? reading.alert : undefined;
};
/** Compatibility shape: the old Prisma transport exposed the discriminator. */
const legacyGraph = <T extends Graph>(graph: T) => ({ ...graph, kind: "builder" as const });

export const graphTrpcTransport: TrpcRouterDeclaration<DashboardApi, typeof graphTrpc> =
  defineTrpcRouter(DashboardApi, graphTrpc)
    .procedure("create")
    .withPermission("analytics:create")
    .handle(async ({ app, input, actor }) =>
      legacyGraph(
        await app.createGraph({
          projectId: input.projectId,
          viewer: { userId: actor.id },
          name: input.name,
          graph: input.graph,
          filters: input.filterParams?.filters ?? {},
          ...(input.dashboardId === undefined ? {} : { dashboardId: input.dashboardId }),
          layout: {
            ...(input.gridColumn === undefined ? {} : { gridColumn: input.gridColumn }),
            ...(input.gridRow === undefined ? {} : { gridRow: input.gridRow }),
            ...(input.colSpan === undefined ? {} : { colSpan: input.colSpan }),
            ...(input.rowSpan === undefined ? {} : { rowSpan: input.rowSpan }),
          },
        }),
      ),
    )

    .procedure("getAll")
    .withPermission("analytics:view")
    .handle(async ({ app, input, actor }) => {
      const { projectId, dashboardId } = input;
      const graphs = await app.listGraphs({
        projectId,
        viewer: { userId: actor.id },
        ...(dashboardId === undefined ? {} : { dashboardId }),
      });

      const triggers = await app.getAlertsForGraphs({
        projectId,
        customGraphIds: graphs.map((graph) => graph.id),
      });
      const triggerByGraphId = new Map(
        triggers.flatMap((trigger) =>
          trigger.customGraphId === null ? [] : [[trigger.customGraphId, trigger] as const],
        ),
      );

      return graphs.map((graph) => ({
        ...legacyGraph(graph),
        trigger: triggerByGraphId.get(graph.id) ?? null,
      }));
    })

    .procedure("delete")
    .withPermission("analytics:delete")
    .handle(async ({ app, input, actor }) =>
      legacyGraph(
        await app.deleteGraph({
          projectId: input.projectId,
          graphId: input.id,
          viewer: { userId: actor.id },
        }),
      ),
    )

    .procedure("getById")
    .withPermission("analytics:view")
    .handle(async ({ app, input, actor }) => {
      const graph = await app.getGraph({
        projectId: input.projectId,
        graphId: input.id,
        viewer: { userId: actor.id },
      });

      const trigger = await app.findAlertForGraph({
        customGraphId: input.id,
        projectId: input.projectId,
      });

      const filters = knownFilters(graph.filters);

      return {
        ...legacyGraph(graph),
        filters: Object.keys(filters).length > 0 ? filters : undefined,
        alert: alertOf(trigger),
      };
    })

    .procedure("updateById")
    .withPermission("analytics:update")
    .handle(async ({ app, input, actor }) =>
      legacyGraph(
        await app.updateGraph({
          projectId: input.projectId,
          viewer: { userId: actor.id },
          graphId: input.graphId,
          name: input.name,
          graph: input.graph,
          filters: input.filterParams?.filters ?? {},
        }),
      ),
    )

    .procedure("updateLayout")
    .withPermission("analytics:update")
    .handle(async ({ app, input, actor }) =>
      legacyGraph(
        await app.updateGraphLayout({
          projectId: input.projectId,
          viewer: { userId: actor.id },
          graphId: input.graphId,
          layout: {
            gridColumn: input.gridColumn,
            gridRow: input.gridRow,
            colSpan: input.colSpan,
            rowSpan: input.rowSpan,
          },
        }),
      ),
    )

    .procedure("batchUpdateLayouts")
    .withPermission("analytics:update")
    .handle(async ({ app, input, actor }) =>
      app.batchUpdateGraphLayouts({
        projectId: input.projectId,
        viewer: { userId: actor.id },
        layouts: input.layouts.map((layout) => ({
          graphId: layout.graphId,
          layout: {
            gridColumn: layout.gridColumn,
            gridRow: layout.gridRow,
            colSpan: layout.colSpan,
            rowSpan: layout.rowSpan,
          },
        })),
      }),
    )
    .build();

/**
 * The filters a stored graph names that this deployment still offers: a graph
 * saved against a field the registry has since dropped is read back without
 * it.
 */
function knownFilters(
  filters: Graph["filters"],
): Record<string, string[] | Record<string, string[]>> {
  if (!filters || typeof filters !== "object") return {};

  const known: Record<string, string[] | Record<string, string[]>> = {};
  for (const [key, value] of Object.entries(filters)) {
    const usable = Array.isArray(value) || (typeof value === "object" && value !== null);
    if (filterFieldsEnum.validate(key) && usable) {
      known[key] = value as string[] | Record<string, string[]>;
    }
  }

  return known;
}
