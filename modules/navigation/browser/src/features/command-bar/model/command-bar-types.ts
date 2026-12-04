import type { ProjectNavigationSection } from "@langwatch/project-contract";
import type { LucideIcon } from "lucide-react";
import { z } from "zod";

/** Drawer name (address, not component); host resolves against its own registry */
export type CommandDrawerName = string;

export type CommandCategory = "navigation" | "actions" | "search" | "projects";

export interface Command {
  id: string;
  label: string;
  description?: string;
  /** The product the page belongs to, drawn as a muted tag and matched by search. */
  productLabel?: string;
  icon: LucideIcon;
  category: CommandCategory;
  keywords?: string[];
  shortcut?: string;
  /** Route path for navigation commands */
  path?: string;
  /** External URL (opens in new tab) */
  externalUrl?: string;
  /** Action function for action commands */
  action?: () => void;
  /**
   * The navigation section the command belongs to. Quick Search offers it only on a project whose
   * navigation shows that section (ADR-177); a command with none is offered on every project.
   */
  navigationSection?: ProjectNavigationSection;
}

export const RecentItemTypeSchema = z.enum([
  "page",
  "entity",
  "project",
  "trace",
  "span",
  "simulation-run",
]);

export const RecentItemSchema = z.object({
  id: z.string(),
  type: RecentItemTypeSchema,
  label: z.string(),
  description: z.string().optional(),
  path: z.string(),
  iconName: z.string(),
  accessedAt: z.number(),
  projectSlug: z.string().optional(),
});

export type RecentItemType = z.infer<typeof RecentItemTypeSchema>;
export type RecentItem = z.infer<typeof RecentItemSchema>;

export interface SearchResult {
  id: string;
  label: string;
  description?: string;
  icon: LucideIcon;
  path: string;
  type: "prompt" | "agent" | "dataset" | "workflow" | "evaluator" | "trace";
  /** If set, opens a drawer instead of navigating */
  drawerAction?: {
    drawer: CommandDrawerName;
    params: Record<string, string>;
  };
}
