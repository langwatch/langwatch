/**
 * A new board filled and opened: from a template, a duplicate or a changed From LangWatch board.
 * Stored in the project in view, or at org level in the store project, Only me unless a copy
 * keeps its scope (ADR-002). A failure removes the half-made one, or says it is still there.
 */

import {
  type BoardTemplate,
  type BoardTemplateWidget,
  pickerWidgets,
  type WidgetQuestion,
} from "@langwatch/analytics-catalogue";
import type { DashboardWidgetSource } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { type UiAnalyticsEvent, useUiAnalytics } from "@langwatch/browser-host/analytics";
import {
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  type DashboardDataFrom,
  type DashboardProduct,
  type DashboardProject,
  type DashboardScope,
} from "@langwatch/dashboard-contract";
import { useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { type AnalyticsHostApi, useAnalyticsHost } from "../../../model/analytics-host.ts";
import { boardCopyWidgets, boardWidgetsOf, withNamedProject } from "../model/board-widgets.ts";
import {
  boardCopyName,
  curatedCopyName,
  dashboardsPath,
  organizationBoardPath,
  templateBoardName,
} from "../model/boards.ts";
import type { CuratedBoard } from "../model/curated-boards.ts";
import type { CuratedCopySource } from "../model/curated-edits.ts";
import { dashboardCreated } from "../model/dashboard-usage-events.ts";
import { catalogueSource } from "../model/widget-source.ts";
import {
  assertNamesReadable,
  type BoardsClient,
  type Copied,
  copyKeptIn,
  copyMaking,
  type KeepingProject,
  type Making,
  readCopied,
} from "./board-copy-source.ts";
import { abandonMaking } from "./board-making-failure.ts";
import { refreshBoardLists } from "./refresh-board-lists.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

/** What a new board is made of; `widgets` is read only once the board is about to be made. */
type BoardSource = {
  id: string;
  name: string;
  description: string | null;
  widgets: () => Promise<readonly BoardTemplateWidget[]>;
  /** Where each new widget says it came from: its catalogue widget, or the copied one's. */
  widgetSource: (widget: BoardTemplateWidget) => DashboardWidgetSource | undefined;
  /** Named on each query that names no project, for a board that has none of its own. */
  readsProjectId?: string | undefined;
  /** Read with `widgets`; unset, not a copy: homed in LLM Ops, or in no product at org level. */
  copied?: () => Promise<Copied>;
};

/** A template's widgets are catalogue widgets, keyed by their catalogue id. */
const fromCatalogue = (widget: BoardTemplateWidget) => catalogueSource(widget.key);

/** Where a new board opens and what the org-level notice says. */
type Opening = { keptIn: KeepingProject; dashboardId: string; title: string };

/** The address a new board opens at, given its own and its widgets' ids in the source's order. */
type Landing = (made: { path: string; widgetIds: readonly string[] }) => string;

const duplicatedAs = (name: string) => `Duplicated as "${name}"`;

/** The board just made and opened, for what follows it, such as a Langy draft. */
export type CreatedBoard = {
  id: string;
  name: string;
  widgets: readonly BoardTemplateWidget[];
};

/**
 * Made with its scope, home and Data from in one write, so a refused one leaves no board. Filling
 * it takes `analytics:update`: `createAtScope` asks that before the write, and `create` does not.
 */
function makeBoard({
  client,
  projectId,
  name,
  scope,
  homeProduct,
  dataFrom,
}: {
  client: BoardsClient;
  projectId: string;
  name: string;
  scope: DashboardScope;
  homeProduct: DashboardProduct | undefined;
  dataFrom: DashboardDataFrom | undefined;
}) {
  // LLM Ops is the server's own default home, so it is left unsaid.
  const home =
    homeProduct === void 0 || homeProduct === DEFAULT_DASHBOARD_HOME_PRODUCT ? {} : { homeProduct };
  const read = dataFrom ? { dataFrom } : {};
  return client.boards.createAtScope.mutate({ projectId, name, scope, ...home, ...read });
}

/**
 * Puts a template's widgets on an empty board at the template's own places: the creates run
 * together, the layout lands in one write after. Resolves the new widgets' ids in order; a
 * failure removes the widgets it made, so the board is left as it was.
 */
export async function placeTemplateWidgets({
  client,
  projectId,
  dashboardId,
  widgets,
  widgetSource = fromCatalogue,
}: {
  client: BoardsClient;
  projectId: string;
  dashboardId: string;
  widgets: readonly BoardTemplateWidget[];
  widgetSource?: BoardSource["widgetSource"];
}): Promise<string[]> {
  // Settled, not raced: a refused create still waits for the others, so none is left behind.
  const settled = await Promise.allSettled(
    widgets.map(async (widget) => {
      const { name, definition, layout } = widget;
      const created = await client.dashboardWidgets.create.mutate({
        projectId,
        dashboardId,
        name,
        code: definition.code,
        queries: definition.queries,
        description: definition.description,
        prompt: definition.prompt,
        source: widgetSource(widget),
      });
      return { graphId: created.id, ...layout };
    }),
  );
  const layouts = settled.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));
  try {
    const refused = settled.find((each) => each.status === "rejected");
    if (refused) throw refused.reason;
    await client.dashboardWidgets.batchUpdateLayouts.mutate({ projectId, layouts });
    return layouts.map(({ graphId }) => graphId);
  } catch (error) {
    await Promise.all(
      layouts.map(({ graphId }) =>
        client.dashboardWidgets.delete.mutate({ projectId, id: graphId }).catch(() => void 0),
      ),
    );
    throw error;
  }
}

/** A board made at the organization level stays in Dashboards, a Project one included. */
function openingPath({
  atOrganization,
  projectSlug,
  dashboardId,
}: {
  atOrganization: boolean;
  projectSlug: string;
  dashboardId: string;
}) {
  if (!atOrganization) return dashboardsPath({ projectSlug, dashboardId });
  return organizationBoardPath({ dashboardId });
}

/**
 * Reads a source, and says what the new board is made with. One that copies nothing starts at
 * Project; made at the top of Dashboards, at Only me and in no product (ADR-004).
 */
async function readSource({
  client,
  source,
  atOrganization,
  project: keptIn,
}: {
  client: BoardsClient;
  source: BoardSource;
  atOrganization: boolean;
  project: KeepingProject;
}): Promise<Making> {
  const [stored, copied] = await Promise.all([source.widgets(), source.copied?.()]);
  if (copied) {
    const making = copyMaking({ stored, copied });
    await assertNamesReadable({ client, making });
    return making;
  }
  const { readsProjectId: projectId } = source;
  const widgets = projectId ? withNamedProject({ widgets: stored, projectId }) : stored;
  if (atOrganization) return { scope: "PRIVATE", homeProduct: null, keptIn, widgets };
  return { scope: "PROJECT", keptIn, widgets };
}

/** Describes and fills the board just made; resolves its widgets' ids in the source's order. */
async function fillBoard({
  client,
  description,
  ...onto
}: Parameters<typeof placeTemplateWidgets>[0] & { description: string | null }) {
  const { projectId, dashboardId } = onto;
  await client.boards.update.mutate({ projectId, dashboardId, description });
  return placeTemplateWidgets({ client, ...onto });
}

/** The names of the boards a project keeps, as far as the organization's list is read. */
function namesKeptIn({
  utils,
  host,
  projectId,
}: {
  utils: ReturnType<typeof analyticsApi.useUtils>;
  host: AnalyticsHostApi;
  projectId: string;
}): string[] {
  const organizationId = host.organizationId() ?? "";
  const listed = utils.boards.listInOrganization.getData({ organizationId }) ?? [];
  return listed.filter((board) => board.project?.id === projectId).map(({ name }) => name);
}

/** `atOrganization`: made from an org-level page, stored in `storeProject`; none, nothing made. */
export function useBoardFromTemplate({
  atOrganization = false,
  storeProject,
}: { atOrganization?: boolean; storeProject?: DashboardProject } = {}) {
  const host = useAnalyticsHost();
  const analytics = useUiAnalytics();
  const project = atOrganization ? storeProject : host.project();
  const projectId = project?.id ?? "";
  const projectSlug = project?.slug ?? "";
  const utils = analyticsApi.useUtils();
  const { client } = utils;
  const [creatingId, setCreatingId] = useState<string | undefined>();
  // A From LangWatch board at organization level shows this project, so a copy of it reads it.
  const shownProjectId = atOrganization ? host.project()?.id : void 0;

  /**
   * Opens the new board where it lives; an org-level one says so first, as it opens elsewhere.
   * One made at the organization level stays at `/dashboards/<id>` (ADR-002, decision 4).
   */
  const open = ({ keptIn, dashboardId, title, at }: Opening & { at: (path: string) => string }) => {
    if (atOrganization) host.succeeded({ title });
    host.navigate(at(openingPath({ atOrganization, projectSlug: keptIn.slug, dashboardId })));
  };

  const createFrom = async ({
    source,
    existingNames,
    fallbackTitle,
    made,
    titled = (name) => `Created "${name}"`,
    landing = ({ path }) => path,
  }: {
    source: BoardSource;
    existingNames: readonly string[];
    fallbackTitle: string;
    /** The product event a board made this way sends, once every widget has landed. */
    made: UiAnalyticsEvent;
    /** What the org-level notice says once the board is made, given its name. */
    titled?: (name: string) => string;
    landing?: Landing;
  }): Promise<CreatedBoard | undefined> => {
    if (creatingId !== void 0 || !project) return void 0;
    setCreatingId(source.id);
    let keptIn: KeepingProject = project;
    let board: { id: string; name: string } | undefined;
    const refresh = () =>
      Promise.all([
        refreshBoardLists({ utils, projectId: keptIn.id }),
        utils.dashboardWidgets.list.invalidate({ projectId: keptIn.id }),
      ]);
    try {
      const making = await readSource({ client, source, atOrganization, project });
      keptIn = making.keptIn;
      const { widgets, dataFrom, homeProduct, scope } = making;
      // `existingNames` are the ones in `project`; a copy may be kept in another.
      const isKeptHere = keptIn.id === projectId;
      const names = isKeptHere ? existingNames : namesKeptIn({ utils, host, projectId: keptIn.id });
      const name = templateBoardName({ templateName: source.name, existingNames: names });
      const { id: storedIn } = keptIn;
      board = await makeBoard({ client, projectId: storedIn, name, scope, homeProduct, dataFrom });
      const widgetIds = await fillBoard({
        client,
        projectId: storedIn,
        description: source.description,
        widgets,
        widgetSource: source.widgetSource,
        dashboardId: board.id,
      });
      analytics.track(made);
      // Re-read first, so the new board is listed by the time its address opens.
      await refresh();
      open({
        keptIn,
        dashboardId: board.id,
        title: titled(board.name),
        at: (path) => landing({ path, widgetIds }),
      });
      return { id: board.id, name: board.name, widgets };
    } catch (error) {
      await abandonMaking({ client, host, error, fallbackTitle, projectId: keptIn.id, board });
      await refresh();
      return void 0;
    } finally {
      setCreatingId(void 0);
    }
  };

  const createFromTemplate = ({
    template,
    existingNames,
    readsProjectId = shownProjectId,
  }: {
    template: BoardTemplate;
    existingNames: readonly string[];
    /** The project the person picked for its widgets; unset, the one on screen. */
    readsProjectId?: string | undefined;
  }) =>
    createFrom({
      source: {
        ...template,
        readsProjectId,
        widgets: () => Promise.resolve(template.widgets),
        widgetSource: fromCatalogue,
      },
      existingNames,
      fallbackTitle: "Couldn't create the dashboard from the template",
      made: dashboardCreated({ createdFrom: "template", templateId: template.id }),
    });

  /**
   * Copies the board, its Data from and its widgets as "<name> copy" and opens it, a Coding agents
   * one in my personal project. `readFrom`: the project showing the source, where not the store.
   * `asMine`: a copy switched to that Data from.
   */
  const duplicateBoard = ({
    board,
    existingNames,
    readFrom = projectId,
    asMine,
  }: {
    board: Pick<SavedBoard, "id" | "name" | "description"> & {
      homeProduct?: DashboardProduct;
    };
    existingNames: readonly string[];
    readFrom?: string;
    asMine?: { dataFrom: DashboardDataFrom };
  }) =>
    createFrom({
      source: {
        id: board.id,
        name: boardCopyName(board.name),
        description: board.description,
        copied: async () => {
          const into = { client, host, project: { id: projectId, slug: projectSlug } };
          if (!asMine) {
            return readCopied({ ...into, dashboardId: board.id, readFrom, atOrganization });
          }
          const { homeProduct } = board;
          const keptIn = await copyKeptIn({ ...into, homeProduct });
          const mine = { isSwitched: true, dropsNamedProjects: true, scope: "PRIVATE" } as const;
          return { ...asMine, ...mine, homeProduct, keptIn };
        },
        widgetSource: ({ definition }) => definition.source,
        widgets: async () => {
          const stored = await utils.dashboardWidgets.list.fetch({
            projectId: readFrom,
            dashboardId: board.id,
          });
          return boardCopyWidgets(boardWidgetsOf({ widgets: stored, dashboardId: board.id }));
        },
      },
      existingNames,
      fallbackTitle: "Couldn't duplicate the dashboard",
      made: dashboardCreated({ createdFrom: "duplicate" }),
      titled: duplicatedAs,
    });

  /** "Duplicate to edit": the From LangWatch board's built widgets as "<name> (copy)". */
  const duplicateCurated = ({
    board,
    existingNames,
  }: {
    board: CuratedBoard;
    existingNames: readonly string[];
  }) =>
    createFrom({
      source: {
        id: board.templateId,
        name: curatedCopyName(board.name),
        readsProjectId: shownProjectId,
        description: board.job,
        widgets: () => Promise.resolve([...board.widgets]),
        widgetSource: fromCatalogue,
      },
      existingNames,
      fallbackTitle: "Couldn't duplicate the dashboard",
      made: dashboardCreated({ createdFrom: "duplicate_curated", templateId: board.templateId }),
      titled: duplicatedAs,
    });

  /**
   * A From LangWatch board the member chose to change: their own board under its name, with the
   * change already in `board`, opened where `landing` says so the change can go on there.
   */
  const modifyCurated = ({
    board,
    existingNames,
    landing,
  }: {
    board: CuratedCopySource;
    existingNames: readonly string[];
    landing: Landing;
  }) =>
    createFrom({
      source: {
        id: board.templateId,
        name: board.name,
        readsProjectId: shownProjectId,
        description: board.job,
        widgets: () => Promise.resolve([...board.widgets]),
        widgetSource: fromCatalogue,
      },
      existingNames,
      fallbackTitle: "Couldn't make your copy of the dashboard",
      made: dashboardCreated({ createdFrom: "duplicate_curated", templateId: board.templateId }),
      landing,
    });

  /** A From LangWatch board's picked widget as a board of its own, named after the widget. */
  const createWithWidget = async ({
    question,
    templateId,
    existingNames,
  }: {
    question: WidgetQuestion;
    /** The From LangWatch board the widget was picked on. */
    templateId: string;
    existingNames: readonly string[];
  }) => {
    const widgets = pickerWidgets(question.id);
    const [widget] = widgets;
    const created = await createFrom({
      source: {
        id: question.id,
        name: widget.name,
        readsProjectId: shownProjectId,
        description: null,
        widgets: () => Promise.resolve(widgets),
        widgetSource: fromCatalogue,
      },
      existingNames,
      fallbackTitle: "Couldn't create the dashboard from the widget",
      made: dashboardCreated({ createdFrom: "widget_curated", templateId }),
    });
    return created !== void 0;
  };

  return {
    creatingId,
    createFromTemplate,
    duplicateBoard,
    duplicateCurated,
    modifyCurated,
    createWithWidget,
  };
}
