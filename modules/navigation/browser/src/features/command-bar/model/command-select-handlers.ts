import type { UiDrawerToken } from "@langwatch/browser-host/declarations";
import { AddOrEditDatasetRoutedDrawerToken } from "@langwatch/dataset-client";
import { InviteMemberDrawerToken } from "@langwatch/organization-client";
import { PromptEditorDrawerToken } from "@langwatch/prompt-client";

import type { Command, CommandDrawerName, RecentItem, SearchResult } from "./command-bar-types.ts";

/**
 * Navigation helper type for handling tab behavior.
 */
export interface NavigationContext {
  /** The host's navigation. A package never pushes a route itself. */
  go: (to: string) => void;
  newTab: boolean;
  close: () => void;
}

/**
 * Recent item tracking helper.
 */
export type AddRecentItem = (item: Omit<RecentItem, "accessedAt">) => void;

/**
 * Drawer opening helper.
 */
export type OpenDrawer = (drawer: CommandDrawerName, params?: Record<string, string>) => void;

/** Opens another module's drawer by its client token. */
export type OpenDrawerByToken = <Props>(
  drawer: UiDrawerToken<Props>,
  props?: Partial<Props>,
) => void;

/**
 * Create a navigation helper that handles tab behavior.
 */
export function createNavigate(ctx: NavigationContext) {
  return (path: string) => {
    if (ctx.newTab) {
      window.open(path, "_blank");
    } else {
      ctx.go(path);
    }
    ctx.close();
  };
}

/**
 * Handle selection of a command item.
 */
export function handleCommandSelect({
  cmd,
  projectSlug,
  ctx,
  addRecentItem,
  openDrawer,
  openDrawerByToken,
  hasEvaluatorPages = false,
}: {
  cmd: Command;
  projectSlug: string;
  ctx: NavigationContext;
  addRecentItem: AddRecentItem;
  openDrawer: OpenDrawer;
  openDrawerByToken: OpenDrawerByToken;
  /** A new evaluator is made on its own page here, not in a drawer. */
  hasEvaluatorPages?: boolean;
}) {
  const navigate = createNavigate(ctx);

  if (cmd.category === "navigation" && cmd.path) {
    // Extract parent context from description (e.g., "Settings → Teams" becomes "Settings")
    const parentContext = cmd.description?.includes("→")
      ? cmd.description.split("→")[0]?.trim()
      : undefined;
    addRecentItem({
      id: cmd.id,
      type: "page",
      label: cmd.label,
      description: parentContext,
      path: cmd.path.replace("[project]", projectSlug),
      iconName: cmd.id.replace("nav-", ""),
      projectSlug,
    });
  }

  if (cmd.path) {
    const path = cmd.path.replace("[project]", projectSlug);
    navigate(path);
    return;
  }

  // Generic action callback. Used by dynamically synthesized commands that
  // own their own behavior (e.g. dev-mode feature flag toggles). The bar
  // stays open so a user can fire several toggles in a row.
  if (cmd.action) {
    cmd.action();
    return;
  }

  switch (cmd.id) {
    case "action-new-agent":
      ctx.close();
      openDrawer("agentTypeSelector");
      break;
    case "action-new-evaluation":
      if (hasEvaluatorPages) {
        navigate(`/${projectSlug}/evaluators/new`);
        break;
      }
      ctx.close();
      openDrawer("evaluatorCategorySelector");
      break;
    case "action-new-prompt":
      ctx.close();
      openDrawerByToken(PromptEditorDrawerToken);
      break;
    case "action-new-dataset":
      ctx.close();
      openDrawerByToken(AddOrEditDatasetRoutedDrawerToken);
      break;
    case "action-new-automation":
      ctx.close();
      openDrawer("automation", {});
      break;
    case "action-new-scenario":
      navigate(`/${projectSlug}/simulations/scenarios`);
      break;
    case "action-send-trace":
      ctx.close();
      openDrawer("foundry");
      break;
    case "action-invite-member":
      ctx.close();
      openDrawerByToken(InviteMemberDrawerToken);
      break;
  }
}

/**
 * Handle selection of a search result item.
 */
export function handleSearchResultSelect({
  result,
  projectSlug,
  ctx,
  addRecentItem,
  openDrawer,
}: {
  result: SearchResult;
  projectSlug: string;
  ctx: NavigationContext;
  addRecentItem: AddRecentItem;
  openDrawer: OpenDrawer;
}) {
  const navigate = createNavigate(ctx);

  // Check if this should open a drawer instead of navigating
  if (result.drawerAction) {
    addRecentItem({
      id: result.id,
      type: result.type === "trace" ? "trace" : "entity",
      label: result.label,
      description: result.type.charAt(0).toUpperCase() + result.type.slice(1),
      path: result.path,
      iconName: result.type,
      projectSlug,
    });
    ctx.close();
    openDrawer(result.drawerAction.drawer, result.drawerAction.params);
  } else {
    addRecentItem({
      id: result.id,
      type: "entity",
      label: result.label,
      // A prompt's version moves on after it is opened, so Recent names only the kind.
      description: result.type === "prompt" ? "Prompt" : result.description,
      path: result.path,
      iconName: result.type,
      projectSlug,
    });
    navigate(result.path);
  }
}

/**
 * Handle selection of a recent item.
 */
export function handleRecentItemSelect({
  item,
  ctx,
  addRecentItem,
  openDrawer,
}: {
  item: RecentItem;
  ctx: NavigationContext;
  addRecentItem: AddRecentItem;
  openDrawer: OpenDrawer;
}) {
  const navigate = createNavigate(ctx);

  addRecentItem({
    id: item.id,
    type: item.type,
    label: item.label,
    description: item.description,
    path: item.path,
    iconName: item.iconName,
    projectSlug: item.projectSlug,
  });

  // Open traces in drawer, navigate for everything else
  if (item.type === "trace") {
    // Extract trace ID from path (e.g., "/project/traces/traceId?tab=details")
    const lastSegment = item.path.split("/").pop() ?? "";
    const traceId = lastSegment.split("?")[0]?.split("#")[0];
    if (traceId) {
      ctx.close();
      openDrawer("traceV2Details", { traceId });
    }
  } else {
    navigate(item.path);
  }
}

/**
 * Handle selection of a project item.
 */
export function handleProjectSelect(
  project: { slug: string; name: string },
  ctx: NavigationContext,
  addRecentItem: AddRecentItem,
) {
  const navigate = createNavigate(ctx);

  addRecentItem({
    id: `project-${project.slug}`,
    type: "project",
    label: project.name,
    path: `/${project.slug}`,
    iconName: "project",
    projectSlug: project.slug,
  });
  navigate(`/${project.slug}`);
}
